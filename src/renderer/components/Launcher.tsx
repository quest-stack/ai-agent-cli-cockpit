import {
  Clock3,
  History,
  Plus,
  ArrowRight,
  Folder,
  FolderOpen,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  Search,
  TerminalSquare,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  getDefaultSessionTitle,
  getProjectNameFromPath,
  resolveInitialLauncherCwd,
} from "../../shared/session-labels";

import { cockpitApi } from "../bridge";
import { normalizeShellCommand } from "../../shared/platform";

import { t } from "../../shared/i18n";
import { providerConversationIdSchema } from "../../shared/provider-conversation";
import { createCliLaunchCommand, getCliKind, isGoogle } from "../../shared/cli-launch";
import type { CliLaunchMode } from "../../shared/cli-launch";

import type {
  AppSettings,
  CliCommand,
  GoogleCommand,
  ProjectCandidate,
  RecentSession,
  SessionState,
} from "../../shared/types";

export interface LaunchInput {
  conversation?: RecentSession["conversation"];
  command: string;
  cwd: string;
  projectName: string;
  stopBackgroundProcessesOnExit?: boolean;
  title: string;
}

interface LauncherProps {
  error?: string;
  onRescan: () => Promise<void>;
  onSelectCommand: (command: CliCommand) => void;
  onStart: (input: LaunchInput) => Promise<void>;
  onTogglePin: (path: string) => void;
  projects: ProjectCandidate[];
  recent: RecentSession[];
  sessions: SessionState[];
  settings: AppSettings;
}

export function Launcher({
  error,
  onRescan,
  onSelectCommand,
  onStart,
  onTogglePin,
  projects,
  recent: history,
  sessions,
  settings,
}: LauncherProps) {
  const recent = useMemo(() => {
    const seen = new Set<string>();
    return history.filter(item => {
      const cli = getCliKind(item.command);
      if (!settings.showGoogle && isGoogle(cli)) return false;
      const folder = cockpitApi.platform === "win32" ? item.cwd.replaceAll("\\","/").toLowerCase() : item.cwd;
      const key = JSON.stringify([folder,cli ?? item.command,item.title.trim()]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },[history,settings.showGoogle]);
  const [expanded, expand] = useState(false);
  const [query, search] = useState("");
  const visibleRecent = expanded ? history.filter(item => {
    const cli = getCliKind(item.command);
    return (settings.showGoogle || !isGoogle(cli)) &&
      [item.title, item.cwd, item.command].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }) : recent.slice(0, 4);
  const sharedFolder = visibleRecent.length > 1 && visibleRecent.every(item => item.cwd === visibleRecent[0].cwd);
  const [google, setGoogle] = useState<GoogleCommand>();
  useEffect(()=>{ if(!settings.showGoogle) setGoogle(undefined); },[settings.showGoogle]);
  const command = (settings.showGoogle ? google : undefined) ?? normalizeShellCommand(settings.defaultCommand, cockpitApi.platform);
  const commandGroupId = useId();
  const launchModeGroupId = useId();
  const [launchMode, setLaunchMode] = useState<CliLaunchMode>("new");
  const [resumeId,setResumeId]=useState("");
  const needsId=isGoogle(command) && launchMode==="resume";
  const invalidId=needsId && !providerConversationIdSchema.safeParse(resumeId.trim()).success;
  const commands: { value: CliCommand | GoogleCommand; label: string }[] = [
    { value: "claude", label: "Claude Code" },
    { value: "codex", label: "Codex" },
    ...(settings.showGoogle ? [
      { value: "agy" as const, label: "Antigravity" },
      { value: "gemini" as const, label: "Gemini CLI" },
    ] : []),
    cockpitApi.platform === "darwin"
      ? { value: "shell", label: "Shell" }
      : { value: "powershell", label: "PowerShell" },
  ];
  const [browseError, setBrowseError] = useState<string>();
  const [browsing, setBrowsing] = useState(false);
  const [cwd, setCwd] = useState(() =>
    resolveInitialLauncherCwd(recent, projects),
  );
  const cwdEditedByUser = useRef(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [sessionName, setSessionName] = useState("");
  const [stopBackgroundProcessesOnExit, setStopBackgroundProcessesOnExit] = useState(false);
  const [starting, setStarting] = useState(false);
  const canManageBackgroundProcesses = cockpitApi.platform === "win32" && command === "powershell";

  useEffect(() => {
    if (cwd || cwdEditedByUser.current) {
      return;
    }
    // 起動直後は projects / recent がまだ空のことがある。空欄のままに
    // ならないよう、届いた時点で同じ規則で埋め直す。
    // 利用者が編集した後の空欄は維持し、履歴を再入力しない。
    const initial = resolveInitialLauncherCwd(recent, projects);
    if (initial) {
      setCwd(initial);
    }
  }, [cwd, projects, recent]);

  const filteredProjects = useMemo(() => {
    const query = cwd.trim().toLocaleLowerCase("ja");
    if (!query) {
      return projects.slice(0, 12);
    }

    return projects
      .filter(
        (project) =>
          project.name.toLocaleLowerCase("ja").includes(query) ||
          project.path.toLocaleLowerCase("ja").includes(query),
      )
      .slice(0, 12);
  }, [cwd, projects]);

  const exactProject = projects.find(
    (project) =>
      project.path.toLocaleLowerCase("en-US") ===
      cwd.trim().toLocaleLowerCase("en-US"),
  );
  const pinned = settings.pinned.some(
    (path) =>
      path.toLocaleLowerCase("en-US") ===
      cwd.trim().toLocaleLowerCase("en-US"),
  );

  const chooseCommand = (value:CliCommand | GoogleCommand) => {
    if (value!==command && (isGoogle(value)||isGoogle(command))) {setLaunchMode("new");setResumeId("");}
    if (value==="agy" || value==="gemini") setGoogle(value);
    else { setGoogle(undefined); onSelectCommand(value); }
  };

  const start = async (input?: LaunchInput): Promise<void> => {
    const selectedCwd = input?.cwd ?? cwd.trim();
    if (!selectedCwd || starting || (!input && invalidId)) {
      return;
    }

    setStarting(true);
    try {
      const recentCommand = commands.find((item) => item.value === getCliKind(input?.command));
      if (recentCommand) chooseCommand(recentCommand.value);
      await onStart(
        input ?? {
          command: createCliLaunchCommand(command, launchMode)+(needsId ? " "+resumeId.trim() : ""),
          cwd: selectedCwd,
          projectName: exactProject?.name ?? getProjectNameFromPath(selectedCwd),
          stopBackgroundProcessesOnExit: canManageBackgroundProcesses && stopBackgroundProcessesOnExit ? true : undefined,
          title: sessionName.trim(),
        },
      );
    } finally {
      setStarting(false);
    }
  };

  const browse = async (): Promise<void> => {
    if (browsing) {
      return;
    }

    setBrowseError(undefined);
    setBrowsing(true);
    try {
      const selectedPath = await cockpitApi.pickProjectDirectory();
      if (selectedPath) {
        cwdEditedByUser.current = true;
        setCwd(selectedPath);
        setDropdownOpen(false);
      }
    } catch {
      setBrowseError(t("フォルダ選択ダイアログを開けませんでした。"));
    } finally {
      setBrowsing(false);
    }
  };

  return (
    <div className="launcher-shell" data-testid="launcher">
      <form
        className="launcher-card"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <div className="launcher-kicker">
          <TerminalSquare aria-hidden="true" size={16} />
          <span>NEW SESSION</span>
        </div>
        <div className="launcher-heading">
          <div>
            <h1>{t("作業コンソールを起動")}</h1>
            <p>{t("案件フォルダとCLIごとに独立して起動します。判断や承認には介入しません。")}</p>
          </div>
          <button
            aria-label={t("プロジェクト候補を再スキャン")}
            className="icon-button"
            onClick={() => void onRescan()}
            title={t("再スキャン")}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={16} />
          </button>
        </div>

        <label className="field-label" htmlFor="project-path">{t("プロジェクト")}</label>
        <div className="project-field-row">
          <div className="project-combobox">
            <Folder aria-hidden="true" className="field-icon" size={16} />
            <input
              aria-autocomplete="list"
              aria-controls="project-options"
              onKeyDown={event=>{
                if (event.key==="Escape" && dropdownOpen && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  setDropdownOpen(false);
                }
              }}
              aria-expanded={dropdownOpen}
              autoComplete="off"
              id="project-path"
              onBlur={() => {
                window.setTimeout(() => setDropdownOpen(false), 120);
              }}
              onChange={(event) => {
                cwdEditedByUser.current = true;
                setCwd(event.target.value);
                setDropdownOpen(true);
              }}
              onFocus={() => setDropdownOpen(true)}
              placeholder={t("案件名で検索、または C:/... を直接入力")}
              role="combobox"
              spellCheck={false}
              value={cwd}
            />
            <button
              aria-label={pinned ? t("ピン留めを解除") : t("ピン留め")}
              className={`pin-button ${pinned ? "is-pinned" : ""}`}
              disabled={!cwd.trim()}
              onClick={() => onTogglePin(cwd.trim())}
              title={pinned ? t("ピン留めを解除") : t("最上部にピン留め")}
              type="button"
            >
              {pinned ? (
                <PinOff aria-hidden="true" size={15} />
              ) : (
                <Pin aria-hidden="true" size={15} />
              )}
            </button>

            {dropdownOpen && (
              <div
                className="project-options"
                id="project-options"
                role="listbox"
              >
                <div className="project-options-header">
                  <Search aria-hidden="true" size={13} />
                  <span>
                    {filteredProjects.length > 0
                      ? t("{value0}件の候補", { value0: filteredProjects.length })
                      : t("候補外のパスを直接使用")}
                  </span>
                </div>
                {filteredProjects.map((project) => (
                  <button
                    aria-selected={project.path === cwd}
                    className="project-option"
                    key={project.path}
                    onClick={() => {
                      cwdEditedByUser.current = true;
                      setCwd(project.path);
                      setDropdownOpen(false);
                    }}
                    role="option"
                    type="button"
                  >
                    <span className="project-option-main">
                      <span>{project.name}</span>
                      <small>{project.path}</small>
                    </span>
                    <span className={`source-tag source-${project.source}`}>
                      {project.source === "pinned"
                        ? "PIN"
                        : project.source === "recent"
                          ? "RECENT"
                          : project.hasGit || project.hasPackageJson
                            ? "PROJECT"
                            : "FOLDER"}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            aria-label={t("プロジェクトフォルダを参照")}
            className="browse-button"
            disabled={browsing}
            onClick={() => void browse()}
            type="button"
          >
            <FolderOpen aria-hidden="true" size={15} />
            {browsing ? "Opening…" : "Browse…"}
          </button>
        </div>

        <fieldset className="cli-picker">
          <legend className="field-label">CLI</legend>
          <div className="cli-options">
            {commands.map((item) => (
              <label className="cli-option" key={item.value}>
                <input
                  checked={command === item.value}
                  data-testid={`cli-option-${item.value}`}
                  name={commandGroupId}
                  onChange={() => chooseCommand(item.value)}
                  type="radio"
                  value={item.value}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
          <p className="cli-picker-note">{google ? t("導入済みのGoogle CLIを今回だけ起動します。履歴は起動後に /resume で選べます。") : t("前回の選択を次回も使います")}</p>
        </fieldset>
        {(command === "claude" || command === "codex" || isGoogle(command)) && <fieldset className="cli-picker" data-testid="launch-mode-picker">
          <legend className="field-label">{t("セッションの開始方法")}</legend>
          <div className="cli-options launch-mode-options">
            {([
              { value: "new", label: t("新規セッションを開始"), description: t("選択したフォルダで、新しくCLIを起動します") },
              { value: "resume", label: isGoogle(command)?t("IDで再開"):t("履歴から選んで再開"), description: isGoogle(command)?t("会話IDを指定します。一覧は新規起動後に /resume"):t("起動後、CLIの履歴からセッションを選びます") },
              { value: "continue", label: t("直近のセッションを再開"), description: t("選択したフォルダの直近の履歴を、そのまま再開します") },
            ] as const).map((item) => <label className="cli-option launch-mode-option" key={item.value}>
              <input aria-describedby={`${launchModeGroupId}-${item.value}`} aria-label={item.label}
                checked={launchMode === item.value} data-testid={`launch-mode-${item.value}`} name={launchModeGroupId}
                onChange={() => setLaunchMode(item.value)} type="radio" value={item.value} />
              <span><strong>{item.value==="new"?<Plus size={14} aria-hidden="true"/>:item.value==="resume"?<History size={14} aria-hidden="true"/>:<Clock3 size={14} aria-hidden="true"/>}{item.label}</strong><small id={`${launchModeGroupId}-${item.value}`}>{item.description}</small></span>
            </label>)}
          </div>
          {needsId && <div className="launcher-fields-row"><label><span className="field-label">{t("会話ID（UUID）")}</span>
            <input data-testid="google-resume-id" aria-invalid={!!resumeId && invalidId} value={resumeId} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              onChange={event=>setResumeId(event.target.value)} />
          </label></div>}
        </fieldset>}
        <div className="launcher-fields-row">
          <label>
            <span className="field-label">{t("セッション名")}</span>
            <input
              aria-label={t("セッション名")}
              maxLength={160}
              onChange={(event) => setSessionName(event.target.value)}
              placeholder={launchMode === "resume" && !needsId ? t("Cockpitでの表示名（履歴の検索には使いません）") : t("未入力ならCLI名")}
              value={sessionName}
            />
          </label>
        </div>

        {canManageBackgroundProcesses && (
          <label className="launcher-background-processes" title={t("この設定で起動したPowerShellはプロファイルを読み込みません。")}>
            <input
              checked={stopBackgroundProcessesOnExit}
              onChange={(event) => setStopBackgroundProcessesOnExit(event.target.checked)}
              type="checkbox"
            />
            <span>{t("セッション終了時に、ここから起動したアプリや処理も終了する")}</span>
          </label>
        )}

        {(error || browseError) && (
          <p className="launcher-error" role="alert">
            {error || browseError}
          </p>
        )}

        <button
          className="start-button"
          disabled={!cwd.trim() || starting || invalidId}
          type="submit"
        >
          <Play aria-hidden="true" fill="currentColor" size={16} />
          {starting ? "Starting…" : (command==="codex" || command==="claude") && launchMode!=="new"
            ? t(launchMode==="resume"?"{value0}の履歴を開く":"{value0}の直近の会話を再開",{value0:command==="codex"?"Codex":"Claude Code"})
            : "Start Session"}
          <kbd>Enter</kbd>
        </button>

        {recent.length > 0 && (
          <div className="recent-launches">
            <div className="recent-heading">
              <Clock3 aria-hidden="true" size={14} />{t("最近の作業")}
              {sharedFolder && <small title={visibleRecent[0].cwd}>{visibleRecent[0].projectName}</small>}
              <button type="button" aria-expanded={expanded} onClick={()=>{expand(!expanded);search("");}}>
                {expanded?t("折りたたむ"):t("履歴を検索")}</button>
            </div>
            {expanded && <input type="search" className="recent-filter" aria-label={t("起動履歴を検索")}
              placeholder={t("作業名・AI・フォルダを検索")} value={query} onChange={e=>search(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing)e.preventDefault();}}/>}
            {expanded && !visibleRecent.length && <p>{t("一致する作業はありません")}</p>}
            <div className={"recent-list"+(expanded?" expanded":"")}>
              {visibleRecent.map((item,index) => {
                const cli=getCliKind(item.command);
                const canResume=cli==="codex" || cli==="claude";
                const name=item.title.trim() || getDefaultSessionTitle(item.command);
                const label=commands.find(entry=>entry.value===cli)?.label ?? cli ?? t("同じ設定で起動");
                const conversation=canResume && item.conversation?.cli===cli ? item.conversation : undefined;
                const open=conversation && sessions.some(s=>s.status!=="error" && s.status!=="exited"
                  && s.conversation?.cli===cli && s.conversation?.id===conversation.id);
                const base={cwd:item.cwd,projectName:item.projectName,title:item.title};
                return <div className="recent-entry" role="group" aria-label={name} key={JSON.stringify([item.cwd,item.command,item.title,item.sessionId,index])}>
                  <div className="recent-caption" title={name+" · "+item.cwd}>
                    <span>{name}</span>
                    <div><b data-cli={cli}>{label}</b>{expanded && <small>{new Date(item.lastUsedAt).toLocaleString()}</small>}{!sharedFolder && <small>{item.projectName}</small>}</div>
                  </div>
                  <div className="recent-actions">
                    <button type="button" className="recent-item" disabled={starting}
                      title={cli?t("同じフォルダで新規起動"):t("同じ設定で起動")}
                      onClick={()=>void start({...base,command:cli??item.command})}>
                      <Plus size={13} aria-hidden="true"/>{cli?t("新規"):t("同じ設定で起動")}
                    </button>
                    {canResume && <button className="recent-resume" type="button" data-testid={`recent-resume-${index}`}
                      title={item.cwd+" · "+t("このフォルダの会話を選ぶ")} disabled={starting}
                      onClick={()=>void start({...base,command:createCliLaunchCommand(cli,"resume")})}>
                      <History size={14} aria-hidden="true"/>{t("履歴を開く")}
                    </button>}
                    {conversation && <button className="recent-direct" type="button" data-testid={`recent-direct-${index}`}
                      disabled={starting} onClick={()=>void start({...base,command:conversation.cli,conversation})}>
                      {open?t("作業に戻る"):t("この会話を再開")}<ArrowRight size={14} aria-hidden="true"/>
                    </button>}
                  </div>
                </div>;
              })}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

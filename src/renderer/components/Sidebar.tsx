import {
  ChevronLeft,
  ChevronRight,
  Layers3,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import { terminalRegistry } from "../terminal-registry";
import { palette } from "../../shared/worksets";
import { SessionActions, type Actions } from "./SessionActions";
import { label } from "./SessionFlash";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
} from "../../shared/types";

import { LogoMark } from "./LogoMark";
import { StatusDot } from "./StatusDot";

import { t } from "../../shared/i18n";

import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import type {
  ProjectCandidate,
  SessionState,
} from "../../shared/types";

interface SidebarProps extends Actions {
  reopen:()=>void;
  recentTitle?:string;
  unread:Set<string>;
  since:Map<string,number>;
  compact:boolean;
  grouped:boolean;
  menu?:{id:string;x:number;y:number};
  setMenu:(menu?:{id:string;x:number;y:number})=>void;
  activeSessionId: string | null;
  collapsed: boolean;
  onCloseSession: (session: SessionState) => void;
  onLaunchPinned: () => Promise<void>;
  onNewSession: () => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onRestartSession: (session: SessionState) => Promise<void>;
  onResize: (width: number) => void;
  onSelectSession: (sessionId: string) => void;
  onToggleCollapsed: () => void;
  pinnedProjects: ProjectCandidate[];
  sessions: SessionState[];
  tabBySession?: Map<string, string>;
  onMoveTab: (from: string, to: string) => void;
  width: number;
}

interface SessionTitleEditorProps {
  initialTitle: string;
  label: string;
  onCancel: () => void;
  onCommit: (title: string) => void;
}

function SessionTitleEditor({
  initialTitle,
  label,
  onCancel,
  onCommit,
}: SessionTitleEditorProps) {
  const [draft, setDraft] = useState(initialTitle);
  const cancelledRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <input
      aria-label={label}
      className="session-title-input"
      onBlur={() => {
        if (!cancelledRef.current) {
          onCommit(draft);
        }
      }}
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelledRef.current = true;
          onCancel();
        }
      }}
      ref={inputRef}
      value={draft}
    />
  );
}

export function Sidebar({
  activeSessionId,
  collapsed,
  onCloseSession,
  onLaunchPinned,
  onNewSession,
  reopen,recentTitle,menu,setMenu,identify,newChat,openDesk,unread,since,compact,grouped,
  onRenameSession,
  onRestartSession,
  onResize,
  onSelectSession,
  onToggleCollapsed,
  pinnedProjects,
  sessions,
  tabBySession,
  onMoveTab,
  width,
}: SidebarProps) {
  const [editingSessionId, setEditingSessionId] = useState<string | null>(
    null,
  );
  const [folded,setFolded]=useState(new Set<string>());
  const [filter, setFilter] = useState("");
  const query = collapsed || !tabBySession ? "" : filter.trim().toLowerCase();
  const running = !!tabBySession && !collapsed && sessions.some(item => item.status === "busy");
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    tick(Date.now());
    const timer = window.setInterval(() => { if (!document.hidden) tick(Date.now()); }, 30000);
    return () => window.clearInterval(timer);
  }, [running]);
  const group=grouped && !!tabBySession && !collapsed;
  const groups=useMemo(()=>{
    const matches = query ? sessions.filter(item =>
      [item.title, item.cwd, item.projectName, label(item), item.identity?.note].join(" ").toLowerCase().includes(query)) : sessions;
    if (!group || query) return new Map([["",matches]]);
    const result=new Map<string,SessionState[]>([["",[]]]);
    for (const item of sessions) {
      const key=item.identity?.pinned?"":item.cwd;
      if (!result.has(key)) result.set(key,[]);
      result.get(key)!.push(item);
    }
    return result;
  },[sessions,group,query]);
  const listRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!tabBySession) return;
    const refresh=()=>{
      for(const el of listRef.current?.querySelectorAll<HTMLElement>("[data-pending-id]")??[]){
        el.hidden=!terminalRegistry.inputPending(el.dataset.pendingId!);
      }
    };
    refresh();
    window.addEventListener("cockpit-input-change",refresh);
    return ()=>window.removeEventListener("cockpit-input-change",refresh);
  },[tabBySession,folded,groups,collapsed]);
  const target=menu && sessions.find(s=>s.id===menu.id);
  useEffect(()=>{if(menu && !target) setMenu(undefined);},[menu,target,setMenu]);
  const activeItem=group?sessions.find(s=>s.id===activeSessionId):undefined;
  const activeGroup=activeItem?.identity?.pinned?"":activeItem?.cwd;
  useEffect(()=>{
    if (activeGroup===undefined) return;
    setFolded(old=>{
      if (!old.has(activeGroup)) return old;
      const next=new Set(old);
      next.delete(activeGroup);
      return next;
    });
  },[activeSessionId,activeGroup]);
  const dragging = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const finishDrag = () => {
    dragging.current = null;
    setDropTarget(null);
  };
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const status={busy:t("作業中"),idle:t("待機中"),waiting:t("入力待ち"),error:t("異常終了"),exited:t("停止中")};
  const sidebarStyle = {
    "--sidebar-width": `${width}px`,
  } as CSSProperties;

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (collapsed) {
      return;
    }

    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startWidth = width;
    handle.setPointerCapture(pointerId);
    document.body.classList.add("is-resizing-sidebar");

    const move = (moveEvent: PointerEvent): void => {
      onResize(startWidth + moveEvent.clientX - startX);
    };
    const stop = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.classList.remove("is-resizing-sidebar");
      if (handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
  };

  const resizeWithKeyboard = (
    event: ReactKeyboardEvent<HTMLDivElement>,
  ): void => {
    const step = event.shiftKey ? 24 : 8;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onResize(width - step);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onResize(width + step);
    } else if (event.key === "Home") {
      event.preventDefault();
      onResize(MIN_SIDEBAR_WIDTH);
    } else if (event.key === "End") {
      event.preventDefault();
      onResize(MAX_SIDEBAR_WIDTH);
    }
  };

  return (
    <aside
      className={`sidebar ${collapsed ? "is-collapsed" : ""}`}
      style={sidebarStyle}
    >
      <div className="sidebar-brand">
        <LogoMark />
        {!collapsed && (
          <div>
            <strong>CLI Cockpit</strong>
            <span>LOCAL TERMINAL ARRAY</span>
          </div>
        )}
        <button
          aria-label={collapsed ? t("サイドバーを展開") : t("サイドバーを折りたたむ")}
          className="sidebar-collapse"
          onClick={onToggleCollapsed}
          title={collapsed ? t("展開") : t("折りたたむ")}
          type="button"
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" size={15} />
          ) : (
            <PanelLeftClose aria-hidden="true" size={15} />
          )}
        </button>
      </div>

      <div
        aria-label={t("独立セッション一覧")}
        className="sidebar-section-heading"
      >
        {!collapsed && <span>INDEPENDENT SESSIONS</span>}
        {!collapsed && <small>{sessions.length}</small>}
      </div>

      {tabBySession && !collapsed && <input className="session-filter" type="search"
        aria-label={t("作業名・AI・フォルダを検索")} placeholder={t("作業名・AI・フォルダを検索")}
        value={filter} onChange={event=>setFilter(event.target.value)}
        onKeyDown={event=>{
          if(event.nativeEvent.isComposing) return;
          if(event.key==="Escape"){event.stopPropagation();setFilter("");}
          if(event.key==="Enter" && query && groups.get("")?.length===1){
            event.preventDefault();onSelectSession(groups.get("")![0].id);setFilter("");
          }
        }}/>}
      <div
        className={"session-list"+(compact && tabBySession?" compact-list":"")}
        ref={listRef}
        data-testid="session-list"
        data-tour-target="session-list"
      >
        {query && !groups.get("")?.length && <p className="session-empty">{t("一致する作業はありません")}</p>}
        {sessions.length === 0 && !collapsed && (
          <p className="session-empty">{t("起動中のCLIはありません。")}</p>
        )}
        {Array.from(groups,([key,items])=>items.length>0 && <Fragment key={key}>
          {group && !query && <button className="session-group" title={key} aria-expanded={!folded.has(key)}
            onClick={()=>setFolded(old=>{const next=new Set(old);if(!next.delete(key)) next.add(key);return next;})}>
            {folded.has(key)?"▸ ":"▾ "}{key?items[0].projectName:t("固定した作業")} ({items.length})
          </button>}
          {(!group || query || !folded.has(key)) && items.map((session) => {
          const tabId = tabBySession?.get(session.id);
          const movable = Boolean(tabId && !editingSessionId && !group && !query);
          const color=palette[session.identity?.color??-1];
          const started = since.get(session.id) ?? now;
          const busy = !!tabBySession && session.status === "busy";
          const quiet = busy && now - Math.max(started,terminalRegistry.lastOutput(session.id) ?? 0) >= 300000;
          const minutes = Math.max(0, Math.floor((now - started)/60000));
          const subtitle=tabBySession ? label(session)+" · "+(quiet ? t("出力なし") : status[session.status])
            + (busy && minutes ? " "+minutes+t("分") : "") : session.projectName;
          const details=(el:HTMLElement)=>{
            if (!tabBySession) return;
            const elapsed=Math.max(0,Math.floor((Date.now()-(since.get(session.id)??Date.now()))/60000));
            el.title=[session.title+" · "+session.projectName,subtitle+" · "+(elapsed||"<1")+" "+t("分"),session.cwd,
              t("右クリックで操作")+(movable?" · "+t("ドラッグでタブごと並べ替え"):"")].join("\n");
          };
          const exited =
            session.status === "exited" || session.status === "error";
          return (
            <div
              aria-label={`${session.title} ${session.projectName}`}
              className={`session-row ${
                activeSessionId === session.id ? "is-active" : ""
              }`}
              data-testid={`session-row-${session.id}`}
              style={tabBySession && color?{boxShadow:"inset 3px 0 "+color}:undefined}
              onMouseEnter={e=>details(e.currentTarget)}
              onFocus={e=>details(e.currentTarget)}
              onContextMenu={e=>{
                if (!tabBySession || editingSessionId) return;
                e.preventDefault();
                const rect=e.currentTarget.getBoundingClientRect();
                setMenu({id:session.id,x:e.clientX||rect.left+12,y:e.clientY||rect.bottom});
              }}
              draggable={movable}
              data-drop-target={tabId && tabId === dropTarget ? "true" : undefined}
              onDragStart={event => {
                if (!tabId || !movable || (event.target as HTMLElement).closest("input,button")) {
                  event.preventDefault();
                  return;
                }
                dragging.current = tabId;
                event.dataTransfer.setData("application/x-cockpit-tab", tabId);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={event => {
                if (!dragging.current || !tabId || tabId === dragging.current) return;
                event.preventDefault();
                if (dropTarget !== tabId) setDropTarget(tabId);
              }}
              onDragLeave={event => {
                if (!(event.relatedTarget instanceof window.Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
              }}
              onDragEnd={finishDrag}
              onDrop={event => {
                const from = dragging.current;
                finishDrag();
                if (!from || !tabId) return;
                event.preventDefault();
                onMoveTab(from, tabId);
              }}
              key={session.id}
              onClick={() => onSelectSession(session.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectSession(session.id);
                }
              }}
              role="button"
              tabIndex={0}
              title={`${session.title} · ${session.projectName}${movable ? " · "+t("ドラッグでタブごと並べ替え") : ""}`}
            >
              <StatusDot status={session.status} />
              {tabBySession && !exited && <span className="row-pending" hidden data-pending-id={session.id}
                title={t("端末に未送信の入力があります")} aria-label={t("端末に未送信の入力があります")}>✎</span>}
              {tabBySession && unread.has(session.id) && <span className="session-unread" aria-label={t("未読")}/>}
              {!collapsed && (
                <span
                  className="session-copy"
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    setEditingSessionId(session.id);
                  }}
                >
                  {editingSessionId === session.id ? (
                    <SessionTitleEditor
                      initialTitle={session.title}
                      label={t("{value0} のセッション名", { value0: session.projectName })}
                      onCancel={() => setEditingSessionId(null)}
                      onCommit={(title) => {
                        onRenameSession(session.id, title);
                        setEditingSessionId(null);
                      }}
                    />
                  ) : (
                    <strong title={tabBySession?undefined:t("ダブルクリックで名前を編集")}>
                      {tabBySession && session.identity?.pinned?"🔒 ":""}
                      {session.title}
                    </strong>
                  )}
                  <small className={quiet?"quiet-session":undefined} title={quiet?t("5分以上出力がありません。処理中の可能性もあります。"):undefined}>{subtitle}</small>
                </span>
              )}
              {!collapsed && (
                <span className="session-actions">
                  {exited && (
                    <button
                      aria-label={t("同じ設定で再起動")}
                      className="row-action"
                      onClick={(event) => {
                        event.stopPropagation();
                        void onRestartSession(session);
                      }}
                      type="button"
                    >
                      <RotateCcw aria-hidden="true" size={14} />
                    </button>
                  )}
                  <button
                    aria-label={exited ? t("一覧から除去") : t("セッションを終了")}
                    className="row-action row-close"
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseSession(session);
                    }}
                    type="button"
                  >
                    <X aria-hidden="true" size={14} />
                  </button>
                </span>
              )}
            </div>
          );
        })}
        </Fragment>)}
      </div>
      {menu && target && <SessionActions {...menu} session={target} identify={identify} openDesk={openDesk} newChat={newChat}
        close={()=>setMenu(undefined)} rename={()=>{if(collapsed) onToggleCollapsed();setEditingSessionId(target.id);}}
        restart={()=>void onRestartSession(target)} end={()=>onCloseSession(target)}/>}
      {tabBySession && recentTitle && !collapsed && <button type="button" data-testid="undo-closed" className="sidebar-undo"
        title={recentTitle+" · Ctrl+Alt+Shift+T"} onClick={()=>reopen()}>↩ {t("閉じたタブを戻す")} · {recentTitle}</button>}
      <div className="sidebar-footer">
        <button
          className="sidebar-primary-action"
          data-tour-target="new-session"
          onClick={onNewSession}
          title={t("新規セッション")}
          type="button"
        >
          <Plus aria-hidden="true" size={16} />
          {!collapsed && <span>New Session</span>}
        </button>
        <button
          aria-expanded={presetsOpen}
          className="sidebar-secondary-action"
          onClick={() => setPresetsOpen((value) => !value)}
          title={t("プリセット")}
          type="button"
        >
          <Layers3 aria-hidden="true" size={16} />
          {!collapsed && <span>{t("プリセット")}</span>}
          {!collapsed &&
            (presetsOpen ? (
              <ChevronLeft aria-hidden="true" size={14} />
            ) : (
              <ChevronRight aria-hidden="true" size={14} />
            ))}
        </button>
        {presetsOpen && !collapsed && (
          <div className="preset-popover">
            <span className="preset-eyebrow">DYNAMIC PRESET</span>
            <strong>{t("全案件")}</strong>
            <p>{t("現在のピン留め {value0} 件を個別タブで起動", { value0: pinnedProjects.length })}</p>
            <button
              disabled={launching || pinnedProjects.length === 0}
              onClick={async () => {
                setLaunching(true);
                try {
                  await onLaunchPinned();
                  setPresetsOpen(false);
                } finally {
                  setLaunching(false);
                }
              }}
              type="button"
            >
              <Play aria-hidden="true" fill="currentColor" size={13} />
              {launching ? t("起動中…") : t("全案件を開く")}
            </button>
          </div>
        )}
      </div>

      {!collapsed && (
        <div
          aria-label={t("サイドバー幅を変更")}
          aria-orientation="vertical"
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuenow={width}
          className="sidebar-resize-handle"
          onDoubleClick={() => onResize(DEFAULT_SIDEBAR_WIDTH)}
          onKeyDown={resizeWithKeyboard}
          onPointerDown={startResize}
          role="separator"
          tabIndex={0}
          title={t("ドラッグで幅を変更・ダブルクリックで初期幅")}
        />
      )}
    </aside>
  );
}

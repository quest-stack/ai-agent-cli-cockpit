import { Maximize2, Minimize2, PanelRight, PanelRightClose } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { t } from "../../shared/i18n";
import { PreviewPanel } from "../preview/PreviewPanel";
import { SharedSurface,type LibraryProps } from "../preview/Artifacts";
import { NativePreviewPanel } from "../preview/NativePreviewPanel";
import { terminalRegistry } from "../terminal-registry";
import { cockpitApi } from "../bridge";
import { previewPrototypeEnabled, readPreviewTrialState, savePreviewTrialState } from "../preview/prototype-state";
import "../preview/preview.css";

import type { CSSProperties, ReactNode } from "react";
import type { PreviewTrialState } from "../preview/prototype-state";

interface PreviewWorkspaceProps extends LibraryProps {
  active: boolean;
  focusMode?: boolean;
  children: (cliVisible: boolean) => ReactNode;
  tabId: string;
  suspended?: boolean;
  currentSession?:string;
  sessionIds?: string[];
  onOpen?: () => void;
}

export function PreviewWorkspace(props: PreviewWorkspaceProps) {
  return previewPrototypeEnabled ? <PreviewWorkspaceLayout {...props} />
    : cockpitApi.preview ? <PreviewWorkspaceLayout {...props} native /> : props.children(true);
}

function PreviewWorkspaceLayout({ focusMode,tabName,pinned,pin,active, children, tabId, suspended = false, sessionIds = [], currentSession, native = false, onOpen }: PreviewWorkspaceProps & { native?: boolean }) {
  const storageId = native ? `native-${tabId}` : tabId;
  const [state, setState] = useState(() => readPreviewTrialState(storageId));
  const [narrow, setNarrow] = useState(false);
  const [view, setView] = useState<"cli" | "preview">("preview");
  const [count,setCount]=useState(0);
  const [browse,setBrowse]=useState(0);
  const [expanded, setExpanded] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const draggingRef = useRef<{ id: number; startX: number; startRatio: number } | null>(null);

  useEffect(() => savePreviewTrialState(storageId, state), [state, storageId]);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setNarrow(entry.contentRect.width < 840);
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);

  const shared=active && pinned && pinned.tabId!==tabId ? pinned : undefined;
  const opened=state.open || !!shared;
  const [tools, setTools] = useState(false);
  const reading = opened && (focusMode || expanded) && (!narrow || view === "preview");
  if (tools && (!reading || !active)) setTools(false);
  const cliVisible = !opened || (narrow ? view === "cli" : !expanded);
  const previewVisible = active && !suspended && opened && (!narrow || view === "preview");
  const updateState = (updater: (current: PreviewTrialState) => PreviewTrialState): void => setState(updater);
  const openDocuments=(explicit:boolean)=>{
    if(!native || !currentSession || shared || pinned && !explicit) return;
    const documents=terminalRegistry.visibleDocuments(currentSession);
    if(documents.length || explicit) window.dispatchEvent(new window.CustomEvent("cockpit-preview-file",
      {detail:{sessionId:currentSession,documents,explicit}}));
  };
  const close = (): void => {
    setExpanded(false);
    if (pinned) pin?.(undefined);
    if (shared) return;
    setState((current) => ({ ...current, open: false, dismissed: true }));
    closeRef.current?.focus();
  };

  return (
    <div className={`preview-workspace ${narrow ? "is-narrow" : ""}`} ref={shellRef}
      data-reading={reading && !tools || undefined} data-maximized={expanded && opened || undefined}>
      <div className="preview-workspace-toolbar">
        {native && currentSession && !shared ? <>
          <button className="preview-toggle screen-documents" data-tour-target="screen-documents" type="button"
            onClick={()=>openDocuments(true)}>{t("画面の資料を開く")}</button>
          <span className="preview-trial-label">{t("資料名をダブルクリックしても開けます")}</span>
        </> : <span className="preview-trial-label">{native ? t("成果物を会話の隣で確認") : t("プレビューのUI試作 · サンプル表示")}</span>}
        {native && pin && !shared && <button type="button" className="preview-toggle" data-testid="artifacts-open"
          onClick={()=>{onOpen?.();setView("preview");setState(old=>({...old,open:true}));setBrowse(n=>-Math.abs(n)-1);}}>
          {t("成果物一覧")}
        </button>}
        {native && !shared && count>0 && <button type="button" data-testid="preview-candidates"
          className="preview-toggle" title={t("CLIから見つかった資料を開く")}
          onClick={()=>{onOpen?.();setView("preview");setState(old=>({...old,open:true}));setBrowse(n=>Math.abs(n)+1);}}>
          {t("候補 {value0} 件",{value0:count})}
        </button>}
        {opened && narrow && (
          <div aria-label={t("表示の切り替え")} className="preview-view-switch">
            <button aria-pressed={view === "cli"} onClick={() => setView("cli")} type="button">AI</button>
            <button aria-pressed={view === "preview"} onClick={() => setView("preview")} type="button">{t("プレビュー")}</button>
          </div>
        )}
        <button
          aria-controls={`preview-${tabId}`} aria-expanded={opened}
          className={`preview-toggle ${opened ? "is-open" : ""}`}
          data-testid="preview-toggle" ref={closeRef}
          onClick={() => {
            if (opened) close();
            else { openDocuments(false); onOpen?.(); setView("preview"); setState((current) => ({ ...current, open: true })); }
          }} type="button"
        >
          <PanelRight aria-hidden="true" size={14} />{t("プレビュー")}
        </button>
      </div>
      <div className="preview-workspace-body" data-expanded={expanded || undefined} ref={bodyRef}
        style={{ "--preview-ratio": `${state.ratio * 100}%` } as CSSProperties}>
        <div className="preview-cli" hidden={!cliVisible}>{children(cliVisible)}</div>
        {opened && !narrow && !expanded && (
          <div aria-label={t("プレビューの幅を変更")} aria-orientation="vertical"
            aria-valuemin={30} aria-valuemax={65} aria-valuenow={Math.round(state.ratio * 100)}
            className="preview-resize" role="separator" tabIndex={0}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              setState((current) => ({ ...current, ratio: event.key === "Home" ? 0.3 : event.key === "End" ? 0.65
                : Math.max(0.3, Math.min(0.65, current.ratio + (event.key === "ArrowLeft" ? 0.02 : -0.02))) }));
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              draggingRef.current = { id: event.pointerId, startX: event.clientX, startRatio: state.ratio };
            }}
            onPointerMove={(event) => {
              const drag = draggingRef.current;
              const width = bodyRef.current?.clientWidth;
              if (!drag || drag.id !== event.pointerId || !width) return;
              const ratio = Math.max(0.3, Math.min(0.65, drag.startRatio - (event.clientX - drag.startX) / width));
              setState((current) => ({ ...current, ratio }));
            }}
            onPointerUp={() => { draggingRef.current = null; }}
            onLostPointerCapture={() => { draggingRef.current = null; }}
          />
        )}
        <section aria-label={t("プレビュー")} className="preview-region" hidden={!opened || (narrow && view !== "preview")}
          id={`preview-${tabId}`} style={{ flexBasis: narrow || expanded ? "100%" : "var(--preview-ratio)" }}>
          <header className="preview-region-header">
            <strong><PanelRight aria-hidden="true" size={14} />{shared?t("別のタブの資料")+" · "+shared.target.name:t("プレビュー")}</strong>
            <div>
              {reading && <button type="button" className="preview-tools-toggle" aria-expanded={tools}
                onClick={() => setTools(value => !value)}>{tools ? t("操作欄を隠す") : t("操作欄を表示")}</button>}
              {(!narrow || expanded) && <button aria-label={expanded ? t("並べて表示に戻す") : t("プレビューを拡大")}
                title={expanded ? t("並べて表示に戻す") : t("プレビューを拡大")}
                onClick={() => { setTools(false); setExpanded((current) => !current); }} type="button">
                {expanded ? <Minimize2 aria-hidden="true" size={14} /> : <Maximize2 aria-hidden="true" size={14} />}
              </button>}
              <button aria-label={t("プレビューを閉じる")} onClick={close} type="button"><PanelRightClose aria-hidden="true" size={15} /></button>
            </div>
          </header>
          {shared && <SharedSurface file={shared} visible={previewVisible}/>}
          {native ? <NativePreviewPanel tabName={tabName} pinned={pinned} pin={pin} shared={!!shared} currentSession={currentSession} browse={browse} onCount={setCount} autoOpen={active && !suspended && !state.dismissed && !shared}
            onAutoOpen={() => {
              onOpen?.(); setView("preview");
              setState((current) => current.dismissed ? current : { ...current, open: true });
            }} onRequestedOpen={() => {
              if (!active || suspended) return;
              if(shared) pin?.(undefined);
              onOpen?.(); setView("preview"); setState((current) => ({ ...current, open: true, dismissed: false }));
            }} sessionIds={sessionIds} tabId={tabId} visible={previewVisible && !shared} />
            : <PreviewPanel onChange={updateState} state={state} tabId={tabId} visible={previewVisible} />}
        </section>
      </div>
    </div>
  );
}

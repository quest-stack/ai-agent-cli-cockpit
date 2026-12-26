import { palette } from "../../shared/worksets";
import { useEffect, useRef, useState } from "react";
import { getCliKind } from "../../shared/cli-launch";
import { t } from "../../shared/i18n";
import { badge } from "../../shared/desk";
import type { SessionState } from "../../shared/types";

export const label = (s: SessionState) => getCliKind(s.command) === "codex" ? "Codex" :
  getCliKind(s.command) === "claude" ? "Claude" : getCliKind(s.command)==="agy" ? "Antigravity" : getCliKind(s.command)==="gemini" ? "Gemini CLI" : "Terminal";

export function useReturnSession(id?:string) {
  const left = useRef<string | undefined>(undefined);
  const [back,setBack] = useState<string>();
  useEffect(() => {
    const blur = () => { left.current = id; setBack(undefined); };
    const focus = () => {
      if (!document.querySelector("dialog[open]")) setBack(left.current);
      left.current = undefined;
    };
    window.addEventListener("blur",blur);
    window.addEventListener("focus",focus);
    return () => {
      window.removeEventListener("blur",blur);
      window.removeEventListener("focus",focus);
    };
  },[id]);
  useEffect(() => {
    if (!back) return;
    // A click can activate the window just before it selects a different pane.
    const timeout = window.setTimeout(()=>setBack(undefined),back===id ? 350 : 5500);
    return () => window.clearTimeout(timeout);
  },[back,id]);
  return { previousId:back === id ? undefined : back, dismiss:()=>setBack(undefined) };
}

export function SessionFlash({ session, previous, onReturn }: {
  session:SessionState; previous?:SessionState; onReturn:(id:string)=>void;
}) {
  const [activation, show] = useState(1);
  useEffect(() => {
    const focus = () => { if (!document.querySelector("dialog[open]")) show(value => value+1); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus",focus);
  }, []);
  // A change of destination on return is visible longer. The label never takes focus.
  return <div style={{borderColor:palette[session.identity?.color ?? -1]}} key={activation} className={"session-flash" + (previous ? " different" : "")} data-testid="session-flash">
    <span>{t("現在")} · {label(session)} · {badge(session.id)}</span>
    <strong>{session.identity?.mark}{session.title}</strong>
    <small>{session.projectName}</small>
    {previous && <button type="button" tabIndex={-1} onMouseDown={e=>e.preventDefault()} onClick={()=>onReturn(previous.id)}>
      ↩ {t("直前のセッションに戻る")} {previous.title} · {label(previous)} · {badge(previous.id)}
    </button>}
  </div>;
}

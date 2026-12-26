import { terminalRegistry } from "../terminal-registry";
import { useLayoutEffect, useRef, useState } from "react";
import { ai, live } from "../../shared/desk";
import { getCliKind } from "../../shared/cli-launch";
import { t } from "../../shared/i18n";
import { palette, type Identity } from "../../shared/worksets";
import type { SessionState } from "../../shared/types";
import { label } from "./SessionFlash";

export type DeskIntent = { session: SessionState; action: "pause" | "draft" };
export interface Actions {
  identify:(id:string, identity:Identity)=>void;
  openDesk:(intent:DeskIntent)=>void;
  newChat:(session:SessionState, provider?:"claude"|"codex")=>void;
}

export function SessionActions({session:s,x,y,close,rename,restart,end,identify,openDesk,newChat}:Actions & {
  session:SessionState; x:number; y:number;
  close:()=>void; rename:()=>void; restart:()=>void; end:()=>void;
}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [size,setSize]=useState(()=>live(s)?terminalRegistry.ensure(s.id).fontSize:13);
  const resize=(next:number)=>{terminalRegistry.ensure(s.id).setFontSize(next);setSize(next);};
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    dialog.style.left=Math.max(6,Math.min(x,window.innerWidth-dialog.offsetWidth-6))+"px";
    dialog.style.top=Math.max(6,Math.min(y,window.innerHeight-dialog.offsetHeight-6))+"px";
    return ()=>dialog.close();
  },[x,y]);
  const pinned=!!s.identity?.pinned;
  const cli=getCliKind(s.command);
  const run=(action:()=>void)=>()=>{ close(); action(); };
  const change=(identity:Identity)=>run(()=>identify(s.id,{...s.identity,...identity}));
  return <dialog ref={ref} className="session-menu" data-testid="session-menu" aria-label={s.title}
    onCancel={e=>{e.preventDefault();close();}}
    onClick={e=>{if(e.target===e.currentTarget) close();}}
    onContextMenu={e=>e.preventDefault()}>
    <strong>{label(s)} · {s.title}</strong>
    <button onClick={run(rename)}>{t("名前を編集")}</button>
    <div className="session-colors">
      {palette.map((color,i)=><button key={color} style={{background:color}} aria-label={t("色 {value0}",{value0:i+1})}
        aria-pressed={s.identity?.color===i} onClick={change({color:i})}/>)}
      <button aria-label={t("色を外す")} onClick={change({color:undefined})}>×</button>
    </div>
    {live(s) && <div className="font-controls" role="group" aria-label={t("この端末の文字サイズ")}>
      <button disabled={size<=10} onClick={()=>resize(size-1)}>A−</button>
      <button title={t("標準サイズに戻す")} onClick={()=>resize(terminalRegistry.defaultFontSize)}>{size}px</button>
      <button disabled={size>=24} onClick={()=>resize(size+1)}>A+</button>
    </div>}
    <button onClick={change({pinned:!pinned})}>{pinned?t("固定を外す"):t("閉じないように固定")}</button>
    {cli && cli!=="powershell" && cli!=="shell" && <button onClick={run(()=>newChat(s))}>{t("同じフォルダで新しい会話")}</button>}
    {(cli==="claude" || cli==="codex") && <button onClick={run(()=>newChat(s,cli==="codex"?"claude":"codex"))}>
      {t("同じフォルダで{value0}を起動",{value0:cli==="codex"?"Claude Code":"Codex"})}</button>}
    {live(s) && ai(s) && <button onClick={run(()=>openDesk({session:s,action:"draft"}))}>{t("下書き")}</button>}
    {live(s) && ai(s) && <button disabled={pinned || !s.conversation || s.status!=="idle"}
      onClick={run(()=>openDesk({session:s,action:"pause"}))}>{t("休止")}</button>}
    {!live(s) && <button onClick={run(restart)}>{t("同じ設定で再起動")}</button>}
    <button disabled={pinned} onClick={run(end)}>{live(s)?t("セッションを終了"):t("一覧から除去")}</button>
  </dialog>;
}

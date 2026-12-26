import { getSessionIdsInTab } from "../../shared/tab-lifecycle";
import { collections } from "../preview/Artifacts";
import { DeskTourButton } from "./DeskTour";
import { PanelsTopLeft, X } from "lucide-react";
import { useImperativeHandle, useCallback, useEffect, useRef, useState } from "react";
import { intersectEdits, supportSummary, ai, badge, destination, live, sameFolder, shortTitle } from "../../shared/desk";
import { getDefaultSessionTitle } from "../../shared/session-labels";
import { cockpitApi } from "../bridge";
import { terminalRegistry } from "../terminal-registry";
import { t } from "../../shared/i18n";
import { IdentityEditor, Sets, Templates } from "./DeskTools";
import { palette,type Workset,type Identity } from "../../shared/worksets";
import type { TabState } from "../../shared/types";
import { getCliKind, isGoogle } from "../../shared/cli-launch";
import { label } from "./SessionFlash";
import type { DeskReport } from "../../shared/desk";
import type { SessionState } from "../../shared/types";

import type { DeskIntent } from "./SessionActions";

export type DraftAppender = (id:string, text:string)=>boolean;
interface Props {
  appendRef?: import("react").Ref<DraftAppender>;
  intent?:DeskIntent;
  version?:string;
  tabs:TabState[];
  activeTab:string;
  identify:(id:string,identity:Identity)=>void;
  restoreSet:(set:Workset)=>string;
  edits:Map<string,string[]>;
  sessions:SessionState[];
  active:SessionState|null;
  showTrigger:boolean;
  open:boolean;
  setOpen:(open:boolean)=>void;
  closedTitles:string[];
  reopen:(index?:number)=>void;
  notify:(message:string)=>void;
  select:(id:string)=>void;
  restart:(s:SessionState)=>Promise<void>;
  rename:(id:string,name:string)=>void;
}
const key = (id:string) => "desk.meta."+id;
const draftKey = (id:string) => "desk.draft."+id;
const read = (id:string) => { try { return window.localStorage.getItem(id) ?? ""; } catch {return "";} };
const stateName = (s:SessionState) => ({
  busy:t("作業中"),waiting:t("入力待ち"),idle:t("待機中"),
  error:t("異常終了"),exited:t("停止中")
})[s.status];
const stamp = (s:SessionState) => label(s)+" · "+badge(s.id);
const format = (s:SessionState) => s.title+" · "+stamp(s);
const failed = () => t("保存できません。下書きをコピーして保管してください。");
const noPaste = () => t("入力欄を確認できません。下書きは残っています。");

interface Booking {target:string; text:string; until:number}
export function Desk({appendRef,intent,version,showTrigger,tabs,activeTab,identify,restoreSet,edits,sessions,active,open,setOpen,closedTitles,reopen,notify,select,restart,rename}:Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [selected, choose] = useState("");
  const [filter, setFilter] = useState("");
  const [scope,setScope] = useState("all");
  const [handoff,setHandoff] = useState("");
  const [attachment,attach] = useState("");
  const [links,link] = useState<Record<string,string>>({});
  const awaiting = useRef(new Map<string,{from:string; recipient:string; started:boolean}>());
  const [signals,setSignals]=useState<string[]>([]);
  const source = selected || active?.id || sessions[0]?.id || "";
  const origin = sessions.find(item=>item.id===links[source]);
  const collection = open ? collections.get(tabs.find(tab=>getSessionIdsInTab(tab).includes(source))?.id??"") : undefined;
  const files = collection ? [...new Set([...collection.targets,...collection.files].map(file=>file.source)
    .filter(path=>!/^https?:/iu.test(path)))].slice(0,30) : [];
  const [drafts,setDrafts] = useState<Record<string,string>>({});
  const [keep,setKeep] = useState(()=>read("desk.keep")==="yes");
  const [auto,setAuto] = useState(()=>read("desk.autoTitle")==="yes");
  const [groups,setGroups] = useState<Record<string,string>>({});
  const [queued,queue] = useState<Record<string,Booking>>({});
  const [report,setReport] = useState<DeskReport>();
  const [changes,setChanges] = useState<{id:string; data:DeskReport}>();
  const [feedback,tell] = useState("");
  const [pause,setPause] = useState("");
  const [now,tick] = useState(Date.now);
  const completed = useRef(new Set<string>());
  const last = useRef(new Map<string,string>());
  const [finished,setFinished] = useState<string[]>([]);
  const [tools,setTools]=useState<DeskReport["tools"]>();
  const [checking,setChecking]=useState(false);
  const [monitor,setMonitor]=useState(false);
  const [monitorError,fail] = useState(false);
  const [reading,setReading] = useState(false);
  const request = useRef(0);
  const s = selected ? sessions.find(item=>item.id===selected) : active ?? sessions[0];
  const name = (item:SessionState)=>groups[item.id] ?? read(key(item.id));
  const draft = (id:string)=>drafts[id] ?? (keep ? read(draftKey(id)) : "");
  const save = useCallback((id:string,value:string) => {
    try { if (value) window.localStorage.setItem(id,value); else window.localStorage.removeItem(id); }
    catch { tell(failed()); }
  },[]);
  const write = useCallback((id:string,value:string)=>{
    setDrafts(current=>({...current,[id]:value}));
    if (keep) save(draftKey(id),value);
  },[keep,save]);
  useImperativeHandle(appendRef,()=> (id:string,addition:string)=>{
    const value=[draft(id),addition].filter(Boolean).join("\n\n");
    if(queued[id] || value.length>4000 || !sessions.some(item=>item.id===id && ai(item))) return false;
    write(id,value);
    return true;
  });
  const focus = (id:string)=>{
    choose(id); attach(""); setSignals([]); setPause(""); setHandoff(""); tell(""); setChanges(undefined); request.current++; setReading(false);
  };
  useEffect(()=>{
    if (!intent || !open) return;
    tick(Date.now());setMonitor(false);setFilter("");setScope("all");
    focus(intent.session.id);
    if (intent.action==="pause") setPause(destination(intent.session));
  },[intent,open]);
  const cancel = (id:string)=>queue(current=>{const next={...current};delete next[id];return next;});
  const attention = sessions.filter(item=>item.status==="waiting"||item.status==="error"||finished.includes(item.id));
  useEffect(()=>{
    const changed = completed.current;
    for (const item of sessions) {
      if (item.status==="idle" && last.current.get(item.id)==="busy" && item.id!==active?.id) changed.add(item.id);
      const job=awaiting.current.get(item.id);
      if(job){
        if(!live(item) || job.recipient!==destination(item)) awaiting.current.delete(item.id);
        else if(item.status==="busy") job.started=true;
        else if(job.started && item.status==="idle"){
          awaiting.current.delete(item.id);
          const from=sessions.find(source=>source.id===job.from);
          if(from && active?.id!==item.id) notify(t("引き継ぎ先が待機に戻りました。")+" "+from.title+" → "+item.title);
        }
      }
      if (item.status!=="idle" || item.id===active?.id) changed.delete(item.id);
    }
    for (const id of last.current.keys()) if (!sessions.some(item=>item.id===id)) {changed.delete(id);awaiting.current.delete(id);}
    if(Object.keys(links).some(id=>!sessions.some(item=>item.id===id) || !sessions.some(item=>item.id===links[id]))) {
      link(Object.fromEntries(Object.entries(links).filter(([id,from])=>sessions.some(item=>item.id===id) && sessions.some(item=>item.id===from))));
    }
    last.current=new Map(sessions.map(item=>[item.id,item.status]));
    setFinished(before=>before.length===changed.size && before.every(id=>changed.has(id)) ? before : [...changed]);
  },[sessions,active?.id,links,notify]);
  useEffect(()=>{
    if (!open) return;
    const dialog = modal.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return ()=>{dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  },[open]);
  useEffect(()=>{
    if (!open || !intent || selected!==intent.session.id) return;
    if (intent.action==="draft") modal.current?.querySelector<HTMLElement>(".session-draft")?.focus();
    else modal.current?.querySelector(".pause-confirm")?.scrollIntoView({block:"nearest"});
  },[intent,open,selected,pause]);
  useEffect(()=>{
    if (!open || !monitor) return;
    let disposed=false;
    let loading=false;
    const refresh = async () => {
      if (loading || document.hidden || !cockpitApi.inspectDesk) return;
      loading=true;
      try {
        const data=await cockpitApi.inspectDesk("processes","");
        if (!disposed) {setReport(data);fail(false);}
      } catch { if (!disposed) fail(true); }
      finally { loading=false; }
    };
    void refresh();
    const timer=window.setInterval(()=>{tick(Date.now());void refresh();},12000);
    return ()=>{disposed=true;window.clearInterval(timer);};
  },[open,monitor]);

  const next = Object.keys(queued).length;
  useEffect(()=>{
    if (!next) return;
    const timer=window.setInterval(()=>{
      for (const [id,job] of Object.entries(queued)) {
        const item=sessions.find(entry=>entry.id===id);
        if (!item || !live(item) || destination(item)!==job.target || Date.now()>job.until ||
          item.status==="waiting" || terminalRegistry.ensure(id).hasDraft) {
          cancel(id); notify(t("予約を解除しました。下書きは保持しています。")); continue;
        }
        if (item.status!=="idle" || open || document.querySelector("dialog[open]")) continue;
        const terminal=terminalRegistry.ensure(id);
        if (!terminal.readyForDraft()) continue;
        cancel(id);
        if (!terminal.pasteDraft(job.text)) {notify(noPaste());continue;}
        if(links[id]) awaiting.current.set(id,{from:links[id],recipient:destination(item),started:false});
        write(id,"");
        notify(t("予約した指示を入力しました。端末で送信してください。")+" "+format(item));
      }
    },1200);
    return ()=>window.clearInterval(timer);
  },[next,sessions,queued,open,notify,write,links]);

  const inspect = async (diff:boolean)=>{
    if (!s || !cockpitApi.inspectDesk) return;
    const token=++request.current;
    setReading(true);tell("");setChanges(undefined);
    try {
      const data=await cockpitApi.inspectDesk(diff?"diff":"changes",s.id);
      if (token===request.current) setChanges({id:s.id,data});
    } catch {if(token===request.current)tell(t("Gitの差分を取得できません。リポジトリと出力サイズを確認してください。"));}
    finally {if (token===request.current) setReading(false);}
  };
  const pauseSession = async (item:SessionState)=>{
    if(terminalRegistry.inputPending(item.id)){tell(t("端末に未送信の入力があります"));return;}
    if (item.identity?.pinned || item.status!=="idle" || !item.conversation || pause!==destination(item) || queued[item.id]) return;
    setPause("");
    try { await cockpitApi.killSession(item.id,item.conversation.id);tell(t("会話を残して端末を停止しました。")); }
    catch {tell(t("休止できませんでした。"));}
  };
  const visit=(id:string)=>{setOpen(false);select(id);};
  const peers=open && s ? sessions.filter(other=>other.id!==s.id && live(other) && sameFolder(other.cwd,s.cwd,cockpitApi.platform==="win32")):[];
  const overlaps=s && live(s) && edits.has(s.id) ? peers.flatMap(peer=>{
    const paths=intersectEdits(edits.get(s.id)??[],edits.get(peer.id)??[],cockpitApi.platform==="win32");
    return paths.length?[{peer,paths}]:[];
  }):[];
  const stats=report?.processes?.find(p=>p.id===s?.id);
  const data=changes?.id===s?.id?changes?.data:undefined;
  const grouped = new Map<string,SessionState[]>();
  if (open) for(const item of sessions) {
    const group=name(item) || item.projectName;
    if (scope==="attention" && !attention.includes(item)) continue;
    if (scope==="stop" && live(item)) continue;
    if (![format(item),item.cwd,group].join(" ").toLowerCase().includes(filter.trim().toLowerCase())) continue;
    grouped.set(group,[...(grouped.get(group)??[]),item]);
  }
  const status=(item:SessionState)=>{
    const output=terminalRegistry.lastOutput(item.id) ?? item.startedAt;
    if (item.status==="busy" && now-output>300000) return t("5分以上出力なし");
    return finished.includes(item.id)?t("作業後の待機"):stateName(item);
  };
  const target=sessions.find(item=>item.id===handoff && item.id!==s?.id && ai(item));
  const text=open && s ? draft(s.id) : "";
  const insert=(item:SessionState)=>{
    const terminal=terminalRegistry.ensure(item.id);
    if (!terminal.readyForDraft() || !terminal.pasteDraft(text)) {tell(noPaste());return;}
    const title=auto && item.title===getDefaultSessionTitle(item.command) ? shortTitle(text) : item.title;
    if (title!==item.title) rename(item.id,title);
    if(links[item.id]) awaiting.current.set(item.id,{from:links[item.id],recipient:destination({...item,title}),started:false});
    write(item.id,"");visit(item.id);
  };
  return <>
    {showTrigger && <button type="button" className="desk-trigger" data-tour-target="desk" data-testid="desk-open" onClick={()=>{tick(Date.now());setMonitor(false);focus(active?.id??"");setOpen(true);}}>
      <PanelsTopLeft size={15}/> {t("作業一覧")}{sessions.some(item=>item.status==="busy") && <small>{t("作業中 {value0} 件",{value0:sessions.filter(item=>item.status==="busy").length})}</small>}{attention.length>0 && <b>{attention.length}</b>}
    </button>}
    {open && <dialog ref={modal} className={intent?.action==="draft"?"desk expanded-draft":"desk"} data-testid="desk" aria-label={t("作業一覧")} onCancel={e=>{e.preventDefault();setOpen(false);}}>
      <header><strong>{t("作業一覧")} {sessions.length}</strong>
        <small>{t("作業中")} {sessions.filter(item=>item.status==="busy").length} · {t("要確認")} {attention.length}</small>
        <button title={t("別のタブで作業後に待機に戻ったものを、古い順に1件ずつ開きます。")} disabled={!finished.length} onClick={()=>visit(finished[0])}>{t("完了順に確認")} ({finished.length})</button>
        <button onClick={()=>reopen()} disabled={!closedTitles.length} title={closedTitles[0]}>{t("閉じたタブを戻す")} · Ctrl+Alt+Shift+T</button>
        <button aria-label={t("閉じる")} onClick={()=>setOpen(false)}><X size={14}/></button>
      </header>
      <div className="grid">
        <nav>
          <input type="search" aria-label={t("作業を検索")} value={filter} placeholder={t("作業名・案件・AIで検索")} onChange={e=>setFilter(e.target.value)}/>
          <select aria-label={t("状態")} value={scope} onChange={e=>setScope(e.target.value)}>
            <option value="all">{t("すべて")}</option><option value="attention">{t("要確認")} ({attention.length})</option><option value="stop">{t("停止中")}</option>
          </select>
          {!!closedTitles.length && <details><summary>{t("最近閉じた作業")} ({closedTitles.length})</summary>
            {closedTitles.map((name,i)=><button type="button" key={i} onClick={()=>reopen(i)}>↩ {name}</button>)}
          </details>}
          <DeskTourButton/>
          <p className="desk-intro">{t("左で作業を選ぶと、ここで次の指示を準備できます。")}</p>
          <details className="desk-guide">
            <summary>{t("作業一覧の使い方")}</summary>
            <p>{t("左で作業を選び、右の「この作業へ」で端末に移動します。")}</p>
            <p><b>{t("完了順に確認")}</b><br/>{t("別のタブで作業後に待機に戻ったものを、古い順に1件ずつ開きます。")}</p>
            <p><b>{t("要確認")}</b><br/>{t("作業後の待機に加え、入力待ちやエラーも含みます。")}</p>
            <p>{t("下書きは「端末に貼り付ける」で入力欄に移せます。送信は自分で行います。")}</p>
            <p>{t("「休止」は端末を終了します。未送信の入力は残りません。")}</p>
          </details>
          {!grouped.size && <p>{t("該当する作業はありません")}</p>}
          {[...grouped].map(([group,items])=><div key={group}><h3>{group}</h3>{items.map(item=>
            <button key={item.id} onClick={()=>focus(item.id)} aria-current={s?.id===item.id}>
              <strong style={{color:palette[item.identity?.color??-1]}}>{item.identity?.pinned?"🔒 ":""}{item.identity?.mark}{item.title}</strong><small>{stamp(item)} · {status(item)} {queued[item.id]?"◷":""}</small>
            </button>)}</div>)}
        </nav>
        <article>
          <Sets reserved={id=>!!queued[id]} tabs={tabs} sessions={sessions} activeTab={activeTab} restore={restoreSet}/>
          <div className="tools desk-stats">
            <button onClick={()=>{setReport(undefined);setMonitor(!monitor);}}>{monitor?t("計測を止める"):t("使用量・Chrome診断")}</button>
            <button disabled={checking || !cockpitApi.inspectDesk} onClick={async()=>{
              if(tools){setTools(undefined);return;}
              setChecking(true);
              try{setTools((await cockpitApi.inspectDesk!("cli","")).tools);}
              catch{tell(t("プロセス情報を取得できません。"));}
              finally{setChecking(false);}
            }}>{checking?t("確認中…"):t("CLIの検出")}</button>
            <small>{t("直前の作業")} · Ctrl+Shift+J</small>
          </div>
          {tools && <div className="cli-found">
            <small>{t("実行ファイルの場所だけを確認します。ログイン状態や利用枠は確認しません。")}</small>
            <div className="tools">{tools.map(item=><span key={item.name}>{item.name} · {item.found?t("見つかりました"):t("未検出")}</span>)}</div>
          </div>}
          {feedback && <p role="status" className="warning">{feedback}</p>}
          {s && <div key={s.id}>
            <div className="tag">{stamp(s)} · {status(s)}{active?.id===s.id?" · "+t("表示中"):""}</div>
            {origin && <button onClick={()=>focus(origin.id)}>{t("引き継ぎ元")} · {format(origin)}</button>}
            {sessions.filter(item=>links[item.id]===s.id).map(item=><button key={item.id} onClick={()=>focus(item.id)}>
              {t("引き継ぎ先")} · {format(item)} · {status(item)}</button>)}
            <h2>{s.identity?.mark}{s.title}</h2><small>{s.cwd}</small>
            {overlaps.length>0 && <div className="warning edit-overlaps">
              <b>{t("編集が重なるファイル")}</b>
              {overlaps.map(({peer,paths})=><details key={peer.id}>
                <summary>{format(peer)} · {paths[0]} ({paths.length})</summary>
                <pre>{paths.join("\n")}</pre><button onClick={()=>focus(peer.id)}>{peer.title}</button>
              </details>)}
              <small>{t("CLIの表示から推定しています。実際の変更はGit差分で確認してください。")}</small>
            </div>}
            <IdentityEditor session={s} change={identity=>identify(s.id,identity)}/>
            {isGoogle(getCliKind(s.command)) && <p>{t("導入済みのGoogle CLIを今回だけ起動します。履歴は起動後に /resume で選べます。")}</p>}
            <p>{live(s) && <>{t("起動から {value0} 分",{value0:Math.max(0,Math.floor((now-s.startedAt)/60000))})} </>}
              {stats && live(s) && <>{stats.count} {t("プロセス")} {stats.mb} MiB CPU {stats.cpu===undefined?"…":stats.cpu+"%"}</>}</p>
            {ai(s) && <p className={s.conversation?"":"warning"}>{s.conversation?t("会話IDを記録済み"):t("会話ID未取得。再開時は履歴から選んでください。")}</p>}
            <div className="tools">
              <button className="primary" onClick={()=>visit(s.id)}>{t("この作業へ")}</button>
              {!live(s) && <button onClick={()=>{setOpen(false);void restart(s);}}>{t("再開")}</button>}
              {live(s) && ai(s) && <button disabled={!s.conversation || s.status!=="idle" || !!queued[s.id] || s.identity?.pinned} onClick={()=>setPause(destination(s))}>{t("休止")}</button>}
              <input aria-label={t("グループ名")} placeholder={t("グループ名")} maxLength={48} value={name(s)}
                onChange={e=>{const v=e.target.value;setGroups(old=>({...old,[s.id]:v}));save(key(s.id),v);}}/>
            </div>
            {pause===destination(s) && <div className="warning pause-confirm">
              <p>{t("この端末を終了します。未送信の入力と実行中の処理は失われることがあります。")}</p>
              {terminalRegistry.inputPending(s.id) && <p>{t("端末に未送信の入力があります")}</p>}
              <button onClick={()=>setPause("")}>{t("戻る")}</button> <button disabled={s.status!=="idle" || !!queued[s.id] || terminalRegistry.inputPending(s.id)} onClick={()=>void pauseSession(s)}>{t("会話を残して休止")}</button>
            </div>}
            {ai(s) && <section className="draft-panel">
              <h3>{t("次の指示を下書き")} <span>· {format(s)}</span></h3>
              <p id="draft-help">{t("端末で内容を確認してから送信します。ここでは送信されません。")}</p>
              {!queued[s.id] && <Templates text={text} write={value=>write(s.id,value)}/>}
              <textarea className="session-draft" aria-describedby="draft-help" aria-label={t("下書き")} maxLength={4000} value={text} disabled={!!queued[s.id]} onChange={e=>write(s.id,e.target.value)} placeholder={t("依頼内容や引き継ぎメモを入力")}/>
              {(queued[s.id] || s.status!=="idle") && <p className="draft-status" role="status">
                {queued[s.id]?t("貼り付けを予約中です。作業一覧を閉じてください。予約は最長1時間で、自動送信はしません。"):
                  s.status==="busy"?s.conversation?t("作業中です。予約すると、1時間以内に作業が終わり、入力欄が空いたときに貼り付けます。"):
                    t("会話を識別できないため、貼り付けは予約できません。作業終了後に貼り付けてください。"):
                  s.status==="waiting"?t("端末で回答を求められています。先に「この作業へ」で内容を確認してください。"):
                    t("端末が停止しています。再開後に貼り付けられます。")}
              </p>}
              <div className="tools">
                {queued[s.id]?<button onClick={()=>cancel(s.id)}>{t("予約を解除")}</button>:
                  s.status==="idle"?<button key="paste" className="draft-action" disabled={!text.trim()} onClick={()=>insert(s)}>{t("端末に貼り付ける")}</button>:
                  s.status==="busy" && s.conversation && <button key="queue" className="draft-action" disabled={!text.trim()}
                    onClick={()=>{tell("");queue(old=>({...old,[s.id]:{target:destination(s),text,until:Date.now()+3600000}}));}}>{t("作業後の貼り付けを予約")}</button>}
                <button disabled={!text.trim()} onClick={()=>void cockpitApi.writeClipboardText(text).then(()=>tell(t("コピーしました")),()=>tell(failed()))}>{t("コピー")}</button>
              </div>
              {!!edits.get(s.id)?.length && !queued[s.id] && <button className="review-draft" onClick={()=>{
                const body=[text,t("変更内容を確認し、問題点と確認方法を教えてください。"),t("編集表示から抽出したファイル"),...(edits.get(s.id)??[]).map(path=>"- "+path)].filter(Boolean).join("\n");
                if(body.length>4000){tell(t("下書きの文字数が上限を超えます。"));return;}
                write(s.id,body);
              }}>{t("編集ファイルを下書きに追加")}</button>}
              <details><summary>{t("下書きの保存と作業名の設定")}</summary>
              <small>{keep?t("下書きの全文をこのPCに平文保存します。秘密情報を含めないでください。"):t("保存しない場合、Cockpitを終了すると下書きは消えます。")}</small>
              <p><label><input type="checkbox" checked={keep} onChange={e=>{
                const enabled=e.target.checked;
                if (!enabled) {
                  const ids=Object.keys(window.localStorage).filter(id=>id.startsWith("desk.draft."));
                  setDrafts(old=>({...Object.fromEntries(ids.map(id=>[id.slice(11),read(id)])),...old}));
                  for (const id of ids) save(id,"");
                } else for (const [id,value] of Object.entries(drafts)) save(draftKey(id),value);
                setKeep(enabled);save("desk.keep",enabled?"yes":"");
              }}/>{t("下書きをこのPCに平文保存する")}</label><br/>
                <label><input type="checkbox" checked={auto} onChange={e=>{setAuto(e.target.checked);save("desk.autoTitle",e.target.checked?"yes":"");}}/>{t("下書き・受付依頼の先頭を既定の作業名に使う")}</label></p>
              </details>
              <details onToggle={event=>{if(event.currentTarget.open) event.currentTarget.scrollIntoView({block:"nearest"});}}><summary><span>{t("別の作業に下書きをコピー")}</span> · {t("レビュー依頼を下書き")}</summary>
              <p>{t("元の下書きを残し、選んだ作業の下書きに追記します。会話履歴はコピーしません。")}</p>
              {files.length>0 && <label>{t("資料のパスを添える")}
                <select value={attachment} onChange={e=>attach(e.target.value)}>
                  <option value="">{t("資料なし")}</option>
                  {files.map(path=><option key={path} value={path}>{path}</option>)}
                </select>
              </label>}
              <div className="tools"><select aria-label={t("引き継ぎ先")} value={handoff} onChange={e=>setHandoff(e.target.value)}>
                <option value="">{t("引き継ぎ先を選ぶ")}</option>
                {sessions.filter(x=>x.id!==s.id && ai(x)).map(x=><option value={x.id} key={x.id}>{format(x)}</option>)}
              </select>
              {[false,true].map(review=><button key={String(review)} disabled={!target || (!text.trim() && !attachment) || !!queued[target.id]} onClick={()=>{
                if (!target || attachment && !files.includes(attachment)) return;
                const value=[draft(target.id),t("引き継ぎ元")+" "+format(s),
                  review?t("レビュー依頼：変更は加えず、問題点と改善案を報告してください。"):"",
                  attachment,text].filter(Boolean).join("\n");
                if (value.length>4000) {tell(t("引き継ぎ先の下書きが4,000字を超えます。"));return;}
                link(old=>({...old,[target.id]:s.id}));write(target.id,value);focus(target.id);tell(t("下書きに追記しました。未送信です。"));
              }}>{review?t("レビュー依頼を下書き"):t("選んだ下書きに追記")}</button>)}</div></details>
            </section>}
            <section><h3>{t("ファイルの変更を確認")}</h3>
              {!!edits.get(s.id)?.length && <details>
                <summary>{t("この端末で確認した編集表示")} ({edits.get(s.id)?.length})</summary>
                <small>{t("CLIの表示から推定しています。実際の変更はGit差分で確認してください。")}</small>
                <pre>{edits.get(s.id)?.join("\n")}</pre>
              </details>}
              {peers.length>0 && live(s) && <details><summary>{t("同じフォルダを使うほかの作業")} ({peers.length})</summary><p>{t("同じフォルダを使用中。変更が重なる可能性があります。")}</p>{peers.map(item=><p key={item.id}>{format(item)}</p>)}</details>}
              <div className="tools"><button disabled={reading || !live(s)} onClick={()=>void inspect(false)}>{t("変更ファイル")}</button>
                <button disabled={reading || !live(s)} onClick={()=>void inspect(true)}>{t("Git差分を表示")}</button></div>
              {reading && <p>{t("確認中…")}</p>}
              {data && <><p>{data.root}</p><small>{t("全員の未コミット変更です。個々のAIには帰属しません。最大200件、差分は追跡ファイルの先頭8万字まで。")}</small>
              <pre>{data.changes?.slice(0,200).join("\n")||t("変更なし")}</pre>
              {data.diff && <pre>{data.diff}</pre>}</>}
            </section>
          </div>}
          {monitor && <section><h3>{t("Chromeの接続診断")}</h3>
            {s && live(s) && <><button type="button" onClick={()=>{
              const warnings=terminalRegistry.diagnose(s.id);
              setSignals(warnings.length?warnings:[t("画面内に既知の接続エラーはありません。接続の成否は未確認です。")]);
            }}>{t("この端末の通信・MCP警告を確認")}</button>
            {signals.map(message=><p key={message}>{message}</p>)}</>}
            <button type="button" disabled={!report || monitorError} onClick={()=>{
              if (report) void cockpitApi.writeClipboardText(supportSummary(report,version??"unknown",cockpitApi.platform))
                .then(()=>tell(t("コピーしました")),()=>tell(t("診断をコピーできませんでした。")));
            }}>{t("診断の概要をコピー")}</button>
            <small>{t("バージョン、OS、起動状態と使用量の合計のみ。作業名やパス、会話は含みません。")}</small>
            <p>{monitorError ? t("プロセス情報を取得できません。") : report?.chrome===undefined ?
              t("Windowsで起動状態を確認します。") :
              !report.chrome ? t("Chromeが見つかりません。対象プロファイルを開いてください。") :
              report.host ? t("Chromeと拡張の接続ホストが起動中です。操作の可否は対象のCodexで確認してください。") :
              t("接続ホストが見つかりません。対象プロファイルで拡張が有効か確認してください。")}</p>
            <small>{t("使用量は端末と子プロセスの概算。共有サーバーは別管理です。")}</small>
          </section>}
        </article>
      </div>
    </dialog>}
  </>;
}

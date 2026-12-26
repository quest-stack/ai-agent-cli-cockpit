import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { t } from "../../shared/i18n";
import { captureSet, marks, palette, worksetSchema } from "../../shared/worksets";
import type { Workset,Identity } from "../../shared/worksets";
import { ai,badge,destination,sameFolder } from "../../shared/desk";
import { terminalRegistry } from "../terminal-registry";
import { cockpitApi } from "../bridge";
import type { SessionState,TabState } from "../../shared/types";

const templates=z.array(z.object({name:z.string().min(1).max(48),body:z.string().min(1).max(4000)})).max(12);
const sets=z.array(worksetSchema).max(8);
function load<T>(key:string, schema:z.ZodType<T>,fallback:T) {
  try {return schema.parse(JSON.parse(window.localStorage.getItem(key)??"[]"));} catch {return fallback;}
}
function store(key:string, value:unknown) {
  try {window.localStorage.setItem(key,JSON.stringify(value));return true;} catch {return false;}
}
const storeError=()=>t("保存できません。下書きをコピーして保管してください。");

export function Sets({tabs,sessions,activeTab,restore,reserved}:{
  reserved:(id:string)=>boolean;
  tabs:TabState[]; sessions:SessionState[]; activeTab:string; restore:(set:Workset)=>string;
}) {
  const [review,choose]=useState<Workset>();
  const [checked,check]=useState(new Set<string>());
  const [working,setWorking]=useState(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const latest=useRef({sessions,reserved});
  latest.current={sessions,reserved};
  const eligible=(set:Workset)=>latest.current.sessions.filter(s=>
    s.status==="idle" && ai(s) && s.conversation && !s.identity?.pinned && !latest.current.reserved(s.id) &&
    !terminalRegistry.inputPending(s.id) && set.sessions.some(item=>item.id===s.id &&
      item.conversation?.id===s.conversation?.id && item.conversation?.cli===s.conversation?.cli &&
      sameFolder(item.cwd,s.cwd,cockpitApi.platform==="win32")));
  const available=review?eligible(review):[];
  const [saved,update]=useState(()=>load("desk.sets",sets,[]));
  const [name,change]=useState("");
  const [message,notify]=useState("");
  async function pauseSelected(set:Workset){
    if(working || !checked.size) return;
    setWorking(true);
    let count=0;
    try{
      for(const key of checked){
        const item=eligible(set).find(s=>destination(s)===key);
        if(!mounted.current || !item?.conversation) throw new Error("Changed session");
        await cockpitApi.killSession(item.id,item.conversation.id);
        count++;
      }
      notify(t("休止した端末 {value0} 件",{value0:count}));
    }catch{
      notify(t("休止した端末 {value0} 件",{value0:count})+" · "+t("状態が変わったため中断しました。"));
    }finally{choose(undefined);check(new Set());setWorking(false);}
  }
  function commit(next:Workset[]) {
    choose(undefined);check(new Set());
    if (!store("desk.sets",next)) {notify(storeError());return;}
    update(next);change("");notify("");
  }
  return <details className="desk-sets">
    <summary>{t("作業セット")} ({saved.length}/8)</summary>
    <p>{t("現在の配置をこのPCに保存。復元時は開いているタブを残し、追加した端末は停止状態で開きます。")}</p>
    <div className="tools">
      <input maxLength={48} value={name} placeholder={t("セット名")} aria-label={t("セット名")} onChange={e=>change(e.target.value)}/>
      <button disabled={working || !name.trim() || !sessions.length || saved.length>=8 || saved.some(v=>v.name===name.trim())}
        onClick={()=>{
          const result=captureSet(name,tabs,sessions,activeTab);
          if (!result.success) notify(t("標準CLIを選択し、作業名と配置を確認してください。"));
          else commit([result.data,...saved]);
        }}>{t("配置を保存")}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {saved.map((item,index)=><div className="tools saved-row" key={item.name}>
      <strong title={item.sessions.map(s=>s.title).join(" / ")}>{item.name} · {item.tabs.length}</strong>
      <button disabled={working} onClick={()=>{choose(item);check(new Set());notify("");}}>{t("作業セットを休止")}</button>
      <button disabled={working} onClick={()=>notify(restore(item))}>{t("配置を復元")}</button>
      <button disabled={working} onClick={()=>commit(saved.filter((_,i)=>i!==index))}>{t("登録を外す")}</button>
    </div>)}
    {review && <div className="pause-set">
      <h3>{t("対象を確認")} · {review.name}</h3>
      <p>{t("待機中で会話を再開できる端末だけを選べます。固定中、入力中、予約中の端末は除外します。")}</p>
      {available.map(item=>{
        const key=destination(item);
        return <label key={key}><input type="checkbox" disabled={working} checked={checked.has(key)} onChange={()=>{
          const next=new Set(checked);if(!next.delete(key)) next.add(key);check(next);
        }}/>{item.title} · {badge(item.id)}</label>;
      })}
      <p className="warning">{t("端末を終了します。バックグラウンド処理も停止することがあります。")}</p>
      <button disabled={working} onClick={()=>choose(undefined)}>{t("戻る")}</button>
      <button disabled={working || !checked.size || available.filter(item=>checked.has(destination(item))).length!==checked.size}
        onClick={()=>void pauseSelected(review)}>{t("選んだ端末を休止")} ({checked.size})</button>
    </div>}
  </details>;
}

export function IdentityEditor({session,change}:{session:SessionState;change:(value:Identity)=>void}) {
  const current=session.identity??{};
  return <details className="identity-editor">
    <summary>{t("色・目印・固定・作業メモ")}</summary>
    <div className="tools">
      {palette.map((color,index)=><button type="button" key={color} className="tone"
        aria-label={t("色 {value0}",{value0:index+1})} aria-pressed={current.color===index}
        style={{backgroundColor:color}} onClick={()=>change({...current,color:current.color===index?undefined:index})}>
        {current.color===index?"✓":""}</button>)}
      <select aria-label={t("目印")} value={current.mark??""} onChange={e=>change({...current,mark:marks[e.target.selectedIndex]})}>
        {marks.map(m=><option key={m} value={m}>{m||t("目印なし")}</option>)}
      </select>
      <label><input type="checkbox" checked={!!current.pinned} onChange={e=>change({...current,pinned:e.target.checked})}/>{t("閉じないように固定")}</label>
    </div>
    <textarea aria-label={t("作業メモ")} maxLength={600} value={current.note??""}
      placeholder={t("自分用のメモ。このPCに保存され、AIには送られません。")}
      onChange={e=>change({...current,note:e.target.value})}/>
  </details>;
}

export function Templates({text,write}:{text:string;write:(value:string)=>void}) {
  const [list,update]=useState(()=>load("desk.templates",templates,[]));
  const [name,change]=useState("");
  const [message,notify]=useState("");
  function commit(next:typeof list) {
    if (!store("desk.templates",next)) {notify(storeError());return;}
    update(next);change("");notify("");
  }
  return <details className="desk-templates">
    <summary>{t("指示テンプレート")} ({list.length}/12)</summary>
    <p>{t("下書きの全文をこのPCに平文保存します。秘密情報を含めないでください。")}</p>
    <div className="tools">
      <input value={name} onChange={e=>change(e.target.value)} aria-label={t("テンプレート名")} placeholder={t("テンプレート名")} maxLength={48}/>
      <button disabled={!name.trim() || !text.trim() || list.length>=12 || list.some(item=>item.name===name.trim())}
        onClick={()=>commit([{name:name.trim(),body:text},...list])}>{t("下書きを登録")}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {list.map((item,index)=>{
      const combined=[text,item.body].filter(Boolean).join("\n");
      return <div className="tools saved-row" key={item.name}>
        <strong>{item.name}</strong>
        <button disabled={combined.length>4000} onClick={()=>write(combined)}>{t("下書きに追加")}</button>
        <button onClick={()=>commit(list.filter((_,i)=>i!==index))}>{t("登録を外す")}</button>
      </div>;
    })}
  </details>;
}

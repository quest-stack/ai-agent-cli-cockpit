import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { visits,enableHistory } from "./file-history";
import { cockpitApi } from "../bridge";
import type { PreviewFileCandidate, PreviewTarget } from "../../shared/preview";

export interface PinnedFile {tabId:string; target:PreviewTarget}
export interface LibraryProps {
  tabName?:string;
  pinned?:PinnedFile;
  pin?:(value?:PinnedFile)=>void;
}

interface Collection {
  title:string;
  targets:PreviewTarget[];
  files:PreviewFileCandidate[];
  recent:PreviewTarget[];
}

// Live references stay in memory. File history is separate and opt-in.
export const collections=new Map<string,Collection>();

function collect(){
  const items=[];
  for (const [tabId,group] of collections) {
    const seen=new Set<string>();
    for(const file of [...group.targets,...group.files,...group.recent]){
      if(seen.has(file.source)) continue;
      seen.add(file.source);
      const name="name" in file?file.name:file.label;
      items.push({tabId,title:group.title,file,name});
    }
  }
  return items;
}

export function Artifacts({open,busy}:{open:(source:string,root?:string)=>void;busy:boolean}){
  const [query,search]=useState("");
  const [items]=useState(collect);
  const [history,showHistory]=useState(visits);
  const [failed,fail]=useState(false);
  const toggle=(enabled:boolean)=>{
    try {enableHistory(enabled);showHistory(visits());fail(false);} catch{fail(true);}
  };
  const term=query.trim().toLowerCase();
  const list=items.filter(({title,file,name})=>[title,file.source,file.kind,name].some(value=>value.toLowerCase().includes(term)));
  return <div className="artifact-list">
    <strong>{t("開いているタブの資料を検索")}</strong>
    <input type="search" autoFocus aria-label={t("資料名・パス・作業名")} placeholder={t("資料名・パス・作業名")}
      value={query} onChange={e=>search(e.target.value)}/>
    <small>{t("このタブで開きます。AIには送信されません。")}</small>
    <label><input type="checkbox" checked={!!history} onChange={e=>toggle(e.target.checked)}/>{t("開いた資料の履歴をこのPCに残す")}</label>
    {failed && <p role="alert">{t("履歴の設定を保存できませんでした。")}</p>}
    {history && <details open={!!term || undefined}>
      <summary>{t("資料の履歴")} ({history.length}/60)</summary>
      <p>{t("作業名とファイルの場所を保存します。オフにすると履歴を消去します。")}</p>
      {history.filter(item=>[item.source,item.title,item.kind].some(s=>s.toLowerCase().includes(term))).map(item=>
        <button type="button" key={JSON.stringify([item.source,item.title])} disabled={busy} title={item.source}
          onClick={()=>open(item.source,item.siteRoot)}>
          <b>{item.source.split(/[\\/]/u).at(-1)}</b><small>{item.title} · {new Date(item.at).toLocaleString()}</small>
          <small>{item.source}</small>
        </button>)}
    </details>}
    {!list.length && <p>{t("資料が見つかりません")}</p>}
    {list.map(({tabId,title,file,name})=><button type="button" key={tabId+":"+file.source} title={file.source} disabled={busy}
      onClick={()=>open(file.source,file.siteRoot)}>
      <b>{name}</b><small>{title} · {file.kind.toUpperCase()}</small><small>{file.source}</small>
    </button>)}
  </div>;
}

// Reuse the original target and its grant. No copy in the receiving tab.
export function SharedSurface({file,visible}:{file:PinnedFile;visible:boolean}){
  const surface=useRef<HTMLDivElement>(null);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const node=surface.current;
    if(!visible || !node || !cockpitApi.preview) return;
    const api=cockpitApi.preview;
    const {tabId,target}=file;
    let disposed=false;
    let frame=0;
    const update=()=>{
      window.cancelAnimationFrame(frame);
      frame=window.requestAnimationFrame(()=>{
        const box=node.getBoundingClientRect();
        if(disposed || box.width<2 || box.height<2) return;
        const bounds={x:Math.round(box.x),y:Math.round(box.y),width:Math.floor(box.width),height:Math.floor(box.height)};
        void api.request({action:"present",tabId,targetId:target.id,bounds}).then(r=>{if(!disposed) fail(!r.ok);},()=>{if(!disposed) fail(true);});
      });
    };
    const observer=new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener("resize",update);
    update();
    return ()=>{
      disposed=true;
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize",update);
      void api.request({action:"hide",tabId});
    };
  },[visible,file]);
  return <div ref={surface} className="preview-native-surface" data-testid="shared-surface">{failed?t("固定した資料を表示できません。"):null}</div>;
}

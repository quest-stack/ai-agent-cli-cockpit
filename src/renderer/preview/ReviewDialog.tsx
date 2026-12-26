import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, MapPin, Pencil, Square, Undo2, X } from "lucide-react";
import { ai, badge, destination, live } from "../../shared/desk";
import { t } from "../../shared/i18n";
import { cockpitApi } from "../bridge";
import { label } from "../components/SessionFlash";
import type { SessionState } from "../../shared/types";
import type { ReviewSource } from "./review-context";
import "./review-dialog.css";
type Canvas = globalThis.HTMLCanvasElement;
type Picture = globalThis.HTMLImageElement;

const tools = [
  ["box",Square,t("赤枠")], ["arrow",ArrowUpRight,t("矢印")],
  ["pen",Pencil,t("ペン")], ["pin",MapPin,t("番号")]
] as const;
type Point = {x:number;y:number};
type Mark = {tool: typeof tools[number][0];points: Point[];note:string};

function paint(canvas:Canvas, image:Picture, marks:Mark[]){
  const ctx=canvas.getContext("2d");
  if(!ctx || !image.naturalWidth) return;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const unit=Math.max(0.85,Math.min(2,canvas.width/850));
  ctx.lineCap="round";ctx.lineJoin="round";
  ctx.font="bold "+Math.round(13*unit)+"px system-ui";
  ctx.textAlign="center"; ctx.textBaseline="middle";
  marks.forEach(({tool,points},i)=>{
    const a=points[0], b=points[points.length-1];
    ctx.beginPath();
    if(tool==="box") ctx.rect(a.x,a.y,b.x-a.x,b.y-a.y);
    if(tool==="pen" || tool==="arrow"){
      ctx.moveTo(a.x,a.y);
      for(const p of points) ctx.lineTo(p.x,p.y);
      if(tool==="arrow"){
        const angle=Math.atan2(b.y-a.y,b.x-a.x);
        for(const turn of [-0.5,0.5]){
          ctx.moveTo(b.x,b.y);
          ctx.lineTo(b.x-15*unit*Math.cos(angle+turn),b.y-15*unit*Math.sin(angle+turn));
        }
      }
    }
    ctx.strokeStyle="white";ctx.lineWidth=5*unit;ctx.stroke();
    ctx.strokeStyle="#dc2438";ctx.lineWidth=3*unit;ctx.stroke();
    const r=12*unit;
    const x=Math.max(r+2,Math.min(canvas.width-r-2,a.x)), y=Math.max(r+2,Math.min(canvas.height-r-2,a.y));
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fillStyle="#cb1732";ctx.fill();ctx.strokeStyle="white";ctx.lineWidth=2*unit;ctx.stroke();
    ctx.fillStyle="white";ctx.fillText(String(i+1),x,y);
  });
}
type Props={review:ReviewSource; sessions:SessionState[];close:()=>void;deliver:(session:SessionState,text:string,direct:boolean)=>boolean};
export default function ReviewDialog({review,sessions,close,deliver}:Props){
  const {capture,target}=review;
  const dialog=useRef<HTMLDialogElement>(null);
  const canvas=useRef<Canvas>(null);
  const image=useRef<Picture>(null);
  const pending=useRef<{id:number;mark:Mark}|undefined>(undefined);
  const [marks,setMarks]=useState<Mark[]>([]);
  const [tool,choose]=useState<Mark["tool"]>("box");
  const [message,write]=useState("");
  const [error,fail]=useState("");
  const [discard,confirmDiscard]=useState(false);
  const [working,workingNow]=useState(false);
  const [ready,loaded]=useState(false);
  const saved=useRef<{marks:Mark[];path:string}|undefined>(undefined);
  const [recipient,pick]=useState(()=>sessions.find(s=>ai(s)&&s.id===review.sessionId));
  const available=sessions.filter(ai);
  const current=available.find(s=>recipient && destination(s)===destination(recipient));
  const latest=useRef(current);
  useLayoutEffect(()=>{latest.current=current;},[current]);
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const draw=(extra?:Mark)=>{
    if(canvas.current && image.current) paint(canvas.current,image.current,extra?[...marks,extra]:marks);
  };
  const point=(ev:PointerEvent<Canvas>)=>{
    const b=ev.currentTarget.getBoundingClientRect();
    return {x:Math.max(0,Math.min(1,(ev.clientX-b.left)/b.width))*capture.width,
      y:Math.max(0,Math.min(1,(ev.clientY-b.top)/b.height))*capture.height};
  };
  const trace=(ev:PointerEvent<Canvas>,finish=false)=>{
    const active=pending.current;
    if(!active || active.id!==ev.pointerId) return;
    const mark=active.mark;
    if(mark.tool==="pen"){
      if(mark.points.length<2048) mark.points.push(point(ev));
    }else if(mark.tool!=="pin") mark.points[1]=point(ev);
    draw(mark);
    if(finish){
      pending.current=undefined;
      setMarks([...marks,mark]);fail("");
    }
  };
  const undo=()=>{
    pending.current=undefined;
    const next=marks.slice(0,-1);
    setMarks(next);
    if(canvas.current&&image.current) paint(canvas.current,image.current,next);
  };
  const leave=()=>{if(!working){if(marks.length||message) confirmDiscard(true);else close();}};
  const submit=async(direct:boolean)=>{
    if(!current || !ready || !canvas.current || working || pending.current) return;
    workingNow(true);fail("");
    try {
      let path=saved.current?.marks===marks?saved.current.path:undefined;
      if(!path){
        const result=await cockpitApi.preview!.request({action:"markup",tabId:review.tabId,targetId:target.id,
          revision:target.revision,image:canvas.current.toDataURL("image/png")});
        if(!result.ok || !result.markupPath){
          fail(!result.ok&&result.error==="too-large"?t("画像の一時保存容量がいっぱいです。"):t("資料が更新されたか、画像を保存できませんでした。資料を開き直してください。"));return;
        }
        path=result.markupPath;saved.current={marks,path};
      }
      if(!dialog.current?.open || !latest.current || destination(latest.current)!==destination(current)){
        fail(t("送り先が変わりました。もう一度選んでください。"));return;
      }
      const text=[
        t("修正対象")+" "+target.source,
        target.sheet?t("シート")+" "+target.sheet+(target.range?" · "+target.range:""):"",
        capture.pdf?.page?t("表示ページ")+" "+capture.pdf.page:"",
        t("確認用画像")+" "+JSON.stringify(path.replaceAll("\\","/")),
        message.trim() || t("画像の番号に沿って修正してください。"),
        ...marks.map((mark,index)=>mark.note.trim()?String(index+1)+". "+mark.note.trim():"")
      ].filter(Boolean).join("\n");
      if(text.length>4000 || /[\p{Cc}]/u.test(text.replace(/\n/gu,""))){fail(t("指示を短くするか、制御文字を取り除いてください。"));return;}
      if(deliver(latest.current,text,direct)){
        review.remember(path,[message.trim(),...marks.map((m,i)=>m.note.trim()?String(i+1)+". "+m.note.trim():"")].filter(Boolean));
      } else fail(direct?t("入力欄を確認できません。下書きに残せます。"):t("予約中か、下書きの上限を超えています。"));
    }catch{fail(t("画像を準備できませんでした。"));}
    finally{workingNow(false);}
  };
  const ok=!!current && ready && !working && !discard && (!!message.trim() || marks.some(m=>m.note.trim()));
  return <dialog ref={dialog} className="review-editor" aria-label={t("赤入れ・修正依頼")}
    onCancel={e=>{e.preventDefault();if(discard)confirmDiscard(false);else leave();}}>
    <header><strong>{t("赤入れ・修正依頼")}</strong><span title={target.source}>{target.name}</span>
      {capture.pdf?.page && <b>p. {capture.pdf.page}</b>}
      <button disabled={working} type="button" aria-label={t("閉じる")} onClick={leave}><X size={17}/></button></header>
    <div className="review-panes">
      <div className="review-stage">
        <div className="review-tools">
          {tools.map(([name,Icon,title])=><button type="button" key={name} disabled={working} aria-pressed={tool===name} onClick={()=>choose(name)}><Icon size={15}/>{title}</button>)}
          <button type="button" disabled={!marks.length||working} onClick={undo}><Undo2 size={15}/>{t("元に戻す")}</button>
        </div>
        <div className="review-sheet">
          <img ref={image} hidden src={capture.image} alt="" onLoad={()=>{draw();loaded(true);}} onError={()=>fail(t("画像を準備できませんでした。"))}/>
          <canvas ref={canvas} width={capture.width} height={capture.height} aria-label={t("赤入れする範囲")}
            onPointerDown={ev=>{
              if(working||discard||!ready||ev.button!==0||pending.current||marks.length>=20) return;
              ev.currentTarget.setPointerCapture(ev.pointerId);
              pending.current={id:ev.pointerId,mark:{tool,points:[point(ev)],note:""}};
            }} onPointerMove={ev=>trace(ev)} onPointerUp={ev=>trace(ev,true)}
            onLostPointerCapture={()=>{if(pending.current){pending.current=undefined;draw();}}}/>
        </div>
        <small>{marks.length}/20 · {t("表示範囲の画像に書き込みます。原本は変わりません。")}</small>
      </div>
      <section className="review-side">
        <label>{t("依頼先のセッション")}
          <select value={current?.id??""} disabled={working} onChange={ev=>{pick(available.find(s=>s.id===ev.target.value));fail("");}}>
            <option value="">{t("送り先を選ぶ")}</option>
            {available.map(s=><option key={s.id} value={s.id}>{s.title===label(s)?s.title:s.title+" · "+label(s)} · {badge(s.id)}</option>)}
          </select>
        </label>
        {!available.length && <small>{t("Claude CodeかCodexの作業を開いてください。")}</small>}
        <div className="review-comments">
          {marks.map((m,i)=><label key={i}><b>{i+1}</b><input aria-label={t("指摘")+" "+(i+1)} maxLength={300} disabled={working}
            placeholder={t("ここをどう直しますか？")} value={m.note} onChange={ev=>setMarks(marks.map((v,n)=>n===i?{...v,note:ev.target.value}:v))}/></label>)}
        </div>
        <label>{t("全体への指示")}<textarea value={message} maxLength={2500} disabled={working}
          placeholder={t("例：見出しはそのまま、表の余白を広げてください。")} onChange={ev=>write(ev.target.value)}/></label>
        <small>{t("画像の保存場所と指示を渡します。送信は自分で行います。画像はCockpit終了時に削除されます。")}</small>
        {error && <p role="alert">{error}</p>}
        {discard?<><p>{t("赤入れと指示を破棄しますか？")}</p>
          <button type="button" onClick={()=>confirmDiscard(false)}>{t("編集に戻る")}</button>
          <button type="button" onClick={close}>{t("破棄して閉じる")}</button></>:<>
          <button type="button" className="review-submit" disabled={!ok || !current || !live(current) || current.status!=="idle"} onClick={()=>void submit(true)}>{t("端末に貼り付ける")}</button>
          <button type="button" disabled={!ok} onClick={()=>void submit(false)}>{t("下書きに追記")}</button></>}
      </section>
    </div>
  </dialog>;
}

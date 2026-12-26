import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { t } from "../../shared/i18n";
import "./desk-tour.css";

const samples = [
  {name:t("見積書の確認"), state:t("待機中"), text:t("金額と納期を表にしてください。")},
  {name:t("売上の分析"), state:t("作業中"), text:t("先月と比べて伸びた商品を教えてください。")},
];
const titles = [t("どの作業に指示を出しますか？"), t("送る前に下書きする"), t("端末への貼り付けを試す"), t("別の作業にも依頼する")];

export function DeskTourButton() {
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" className="desk-tour-start" onClick={()=>setOpen(true)}>{t("作業一覧を試す")}</button>
    {open && createPortal(<DeskTour close={()=>setOpen(false)}/>,document.body)}
  </>;
}

// Only local examples. No access to the workspace, terminal, clipboard or queue.
function DeskTour({close}:{close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useRef<globalThis.HTMLHeadingElement>(null);
  const [step,setStep]=useState(0);
  const [index,select]=useState(0);
  const [drafts,write]=useState<string[]>(()=>samples.map(item=>item.text));
  const [tried,mark]=useState(false);
  const current=samples[index];
  const other=samples[1-index];
  const draft=drafts[index];
  const busy=index===1;
  function go(next:number){ mark(false);setStep(next); }

  useLayoutEffect(()=>{
    const node=dialog.current;
    const origin=document.activeElement;
    node?.showModal();
    return ()=>{
      node?.close();
      if(origin instanceof HTMLElement && origin.isConnected) origin.focus();
    };
  },[]);
  useLayoutEffect(()=>{ heading.current?.focus(); },[step]);

  return <dialog ref={dialog} aria-labelledby="desk-tour-title" className="desk-tour" data-testid="desk-tour"
    onCancel={event=>{event.preventDefault();close();}}>
    <header><strong id="desk-tour-title">{t("作業一覧の使い方")}</strong>
      <span>{step+1} / 4</span>
      <button type="button" aria-label={t("閉じる")} onClick={close}><X size={16}/></button>
    </header>
    <progress value={step+1} max={4} aria-label={t("作業一覧の使い方")}/>
    <div className="practice-body" key={step}>
      <small>{t("練習用の作業です。実際の会話には送信も保存もしません。")}</small>
      <h2 tabIndex={-1} ref={heading}>{titles[step]}</h2>
      {step===0 && <>
        <p>{t("左の一覧で作業名を選びます。練習では、下の2件から選んでください。")}</p>
        <div className="practice-list">{samples.map((item,i)=>
          <button type="button" key={item.name} aria-pressed={index===i} onClick={()=>select(i)}>
            <strong>{item.name}</strong><span>{item.state}</span>
          </button>)}</div>
        <p>{t("要確認には、作業後の待機、入力待ち、エラーが集まります。")}</p>
      </>}
      {step===1 && <>
        <p>{t("作業名を確認して、見本の文章を編集してみましょう。ここで改行しても送信されません。")}</p>
        <label>{t("下書き")} · {current.name}
          <textarea aria-label={t("下書き")} value={draft} maxLength={4000}
            onChange={event=>write(drafts.map((value,i)=>i===index?event.target.value:value))}/>
        </label>
      </>}
      {step===2 && <>
        <p>{busy?t("作業中なら、終了後の貼り付けを予約できます。自動送信はしません。"):t("待機中なら、端末に貼り付けて確認できます。送信は自分で行います。")}</p>
        <strong>{current.name} · {current.state}</strong>
        <div className="practice-preview" role="status">
          {tried?<><small>{busy?t("予約中（練習）"):t("端末の入力欄（未送信）")}</small>{draft}</>:draft}
        </div>
        {(!tried || busy) && <button type="button" className="practice-action" onClick={()=>mark(!tried)}>
          {tried?t("予約を解除"):busy?t("作業後の貼り付けを予約"):t("端末に貼り付ける")}
        </button>}
        {busy && <p>{t("実際の予約は作業一覧を閉じた後、1時間以内に同じ会話が待機に戻り、入力欄が空いたときに貼り付けます。")}</p>}
      </>}
      {step===3 && <>
        <p>{t("「別の作業に下書きをコピー」で相手を選ぶと、元の下書きを残して、相手の下書きに追記できます。会話履歴は渡りません。")}</p>
        <strong>{current.name} → {other.name}</strong>
        <div className="practice-preview" role="status"><small>{t("コピー先の下書き（練習）")}</small>
          {drafts[1-index]}{tried && <b>{"\n"+draft}</b>}
        </div>
        <button type="button" className="practice-action" disabled={tried} onClick={()=>mark(true)}>{t("選んだ下書きに追記")}</button>
        <p>{t("作業一覧は「設定」→「画面表示」→「新版」で使えます。")}</p>
      </>}
    </div>
    <footer>
      <button type="button" disabled={!step} onClick={()=>go(step-1)}>{t("戻る")}</button>
      <button type="button" className="practice-primary" disabled={step===1 && !draft.trim()}
        onClick={()=>step===3?close():go(step+1)}>{step===3?t("ツアーを終了"):t("次へ")}</button>
    </footer>
  </dialog>;
}

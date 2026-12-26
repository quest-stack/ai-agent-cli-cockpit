import { DeskTourButton } from "./DeskTour";
import { ArrowRight, FileText, FolderOpen, GripVertical, MousePointer2, Pencil, Settings } from "lucide-react";
import { t } from "../../shared/i18n";

// Change this identifier when publishing new notes. Repackaging the same
// notes or switching layouts should not bring back a dismissed badge.
const edition = "0.3.0-office-reader";
const storageKey = "cockpit.readReleaseNotes";

export function unreadNotes() {
  try { return window.localStorage.getItem(storageKey) !== edition; }
  catch { return false; }
}

export function markNotesRead() {
  try { window.localStorage.setItem(storageKey, edition); }
  catch { /* The current window still hides the badge. */ }
}

export function ReleaseNotes({openSettings}: {openSettings: (tab: "display" | "startup") => void}) {
  return <div className="release-notes">
    <div className="notes-features">
      <section>
        <div className="notes-demo notes-document" aria-hidden="true">
          <span><FileText size={15}/>{t("提案書.pdf")}<MousePointer2 size={22}/></span>
          <ArrowRight size={16}/>
          <i><b/><b/><b/></i>
        </div>
        <h3>{t("会話から資料を開く")}</h3>
        <p>{t("「赤入れ・修正依頼」（α版）で気になる箇所を囲み、画像の場所と指示を下書きに残せます。")}</p>
        <p>{t("Windows版OfficeでExcelのセル、Wordの本文や表、PowerPointのスライド下の文字をダブルクリックで直し、コピーを保存できます。")}</p>
        <p>{t("資料の右上から別ウィンドウに移せます。同じタブでPDFを開き直すと、最後に見たページに戻ります。")}</p>
        <p>{t("画像はCtrl（Macは⌘）を押しながらホイールで拡大・縮小できます。")}</p>
        <p>{t("折り返されたパスやClaude Codeの[image]の画像名もダブルクリックできます。")}</p>
        <p>{t("返答にあるファイル名をダブルクリック。見つけにくいときは「画面の資料を開く」を押すと、今見えている資料から選べます。")}</p>
      </section>
      <section>
        <div className="notes-demo notes-size" aria-hidden="true">
          <span>Aa<small>13px</small></span><ArrowRight size={16}/><strong>Aa<small>18px</small></strong>
        </div>
        <h3>{t("文字を読みやすくする")}</h3>
        <p>{t("見本を見ながら、端末の文字を10〜24pxで調整できます。")}</p>
        <button type="button" onClick={() => openSettings("display")}><Settings size={14}/>{t("文字サイズを設定")}<ArrowRight size={14}/></button>
      </section>
    </div>
    <div className="notes-layout">
      <strong>{t("新版で使える機能")}</strong>
      <button type="button" onClick={() => openSettings("display")} aria-label={t("画面表示を開く")}>
        <Settings size={14}/>{t("右上の歯車")} › {t("画面表示")} › {t("新版")}<ArrowRight size={14}/>
      </button>
    </div>
    <section className="note-row">
      <GripVertical size={18}/><h3>{t("左の一覧で並べ替え")}</h3>
      <div><p>{t("作業名をドラッグすると、タブも同じ順番に並びます。")}</p>
      <p>{t("左の検索欄で作業を絞り込み、右クリックで同じフォルダに別のAIを起動できます。")}</p></div>
    </section>
    <section className="note-row">
      <Pencil size={17}/><h3>{t("次の指示を下書き")}</h3>
      <div><p>{t("資料のパスを添え、別のAIにレビューを頼めます。送信前に依頼先の下書きを確認してください。")}</p><div className="notes-practice"><p>{t("左の一覧で作業名を右クリック")} › <b>{t("下書き")}</b></p><DeskTourButton/></div></div>
    </section>
    <section className="note-row">
      <FolderOpen size={18}/><h3>{t("資料を探す")}</h3>
      <p><b>{t("成果物一覧")}</b> {t("ほかのタブの資料や、最近閉じたファイルを探せます。")}</p>
    </section>
    <section className="note-google">
      <div><h3>{t("GoogleのAIを選ぶ")}</h3><p>{t("導入済みのGemini CLIやAntigravity CLIを起動画面に表示できます。")}</p></div>
      <button type="button" onClick={() => openSettings("startup")} aria-label={t("AIと起動を開く")}><Settings size={14}/>{t("AIと起動")}<ArrowRight size={14}/></button>
    </section>
    <p className="help-footer">{t("設定やヘルプからいつでも読み返せます。")}</p>
  </div>;
}

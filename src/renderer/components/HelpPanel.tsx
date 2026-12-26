import { ReleaseNotes } from "./ReleaseNotes";
import { X } from "lucide-react";

import { t } from "../../shared/i18n";
import { isMac, shortcutLabel } from "../platform";

interface HelpPanelProps {
  notes: boolean;
  openSettings: (target: "display" | "startup") => void;
  onSwitch: () => void;
  onClose: () => void;
  version?: string;
}

interface ShortcutEntry {
  keys: string;
  note?: string;
  what: string;
}

/**
 * ショートカットと、困ったときの対処をアプリ内で読めるようにする。
 *
 * README は配布物を開かないと読めないため、Cockpit 固有の操作
 * （素の端末では効かない Shift+Enter や、表示が崩れたときの
 * Ctrl+Shift+R）に気づけない。ツアーは一度見たら終わりなので、
 * いつでも開ける常設のリファレンスとして分けている。
 */
const SHORTCUTS: ShortcutEntry[] = [
  {
    keys: "Shift + Enter",
    note: t("Cockpit が変換しています。素の端末では効きません"),
    what: t("送信せずに改行する（複数行の指示を書く）"),
  },
  {
    keys: "Ctrl + V",
    note: t("スクリーンショットを撮ってそのまま貼れます"),
    what: t("画像・文字列を貼り付ける"),
  },
  { keys: "Ctrl + Shift + T", what: t("新しいタブ") },
  { keys: "Ctrl + Shift + W", what: t("今のタブを閉じる") },
  { keys: "Ctrl + Shift + D", what: t("ペインを左右に分割") },
  { keys: "Ctrl + Shift + E", what: t("ペインを上下に分割") },
  { keys: "Ctrl + Shift + Enter", what: t("選択中のペインを最大化／元の分割表示に戻す") },
  { keys: "Ctrl + Shift + F", what: t("全ペインを横断検索") },
  { keys: "Ctrl + Tab", what: t("次のタブへ（Shift 併用で前へ）") },
  { keys: "Alt + ← → ↑ ↓", what: t("隣のペインへ移動") },
  {
    keys: "Ctrl + C",
    note: t("設定の「キー操作」で切り替えます。コピー時は未選択でも中断せず、設定は次回起動時も保持します"),
    what: t("CLIを中断／選択範囲をコピー"),
  },
  {
    keys: "Ctrl + Shift + C",
    note: t("Ctrl+Cのモードにかかわらずコピーできます"),
    what: t("選択範囲をコピー"),
  },
  {
    keys: "Ctrl + Shift + X",
    note: t("コピー設定のまま使えます。ペイン上部の「入力取消」も同じ操作です。処理中は中断します。"),
    what: t("入力を取り消す（Ctrl+CをCLIへ送る）"),
  },
];

export function HelpPanel({ onClose, version, notes, openSettings, onSwitch }: HelpPanelProps) {
  const title = notes ? t("リリースノート") : t("使い方とショートカット");
  return (
    <div className="help-overlay" role="dialog" aria-label={title}>
      <div className={notes ? "help-panel notes-panel" : "help-panel"} key={title}>
        <header className="help-header">
          <div className="help-heading">
            <h2>{title}</h2>
            <p className="help-version">{t("現在のバージョン")}<strong>{version ? `v${version}` : t("確認中…")}</strong>
            </p>
          </div>
          <button type="button" className="notes-switch" onClick={onSwitch}>
            {notes ? t("使い方とショートカット") : t("リリースノート")}
          </button>
          <button autoFocus aria-label={t("閉じる")} onClick={onClose} type="button">
            <X aria-hidden="true" size={16} />
          </button>
        </header>
        {notes ? <ReleaseNotes openSettings={openSettings} /> : <>

        {/*
          表示崩れは頻繁に起きるため、ショートカット一覧に埋もれさせず
          最初に置く。利用者が自力で回復できることが分かれば、
          「壊れた」と誤解して閉じてしまうのを防げる。
        */}
        <section className="help-callout">
          <h3>{t("表示が崩れたとき")}</h3>
          <p>
            {t("画面が真っ黒になる、文字が欠ける、枠と中身がずれる。これらは")}
            <strong>{t("アプリが自動で直します")}</strong>
            {t("。何もしなくても数分以内に戻ります。すぐ直したいときは")}
            <strong>{shortcutLabel("Ctrl + Shift + R")}</strong>{t("を押してください。")}
          </p>
          <p className="help-note">{t("自動でも手動でも CLI には何も送りません。画面を描き直すだけなので、 作業中でも安全です。崩れているのは表示だけで、CLI 側は 動いています。")}</p>
        </section>

        <section>
          <h3>{t("ショートカット")}</h3>
          <dl className="help-shortcuts">
            {[...(isMac ? [{ keys: "⌘ + C", what: t("選択範囲をコピー") }] : []), ...SHORTCUTS].map((entry: ShortcutEntry) => (
              <div className="help-shortcut" key={entry.keys}>
                <dt>
                  <kbd>{shortcutLabel(entry.keys)}</kbd>
                </dt>
                <dd>
                  {entry.what}
                  {entry.note ? (
                    <span className="help-note">{entry.note}</span>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section>
          <h3>{t("外出先からセッションを立ち上げる")}</h3>
          <p>{t("設定（歯車）で「受け取った依頼でセッションを起動する」をオンにすると、受付フォルダの JSON から Claude Code または Codex を起動します。cli は claude / codex のどちらかで、省略時は Claude Code です。フォルダの場所は同じ設定画面に出ます。")}</p>
          <pre className="help-code">
{JSON.stringify({
  cli: "codex",
  cwd: isMac ? "/Users/you/project" : "C:\\Users\\you\\project",
  title: t("見出し"),
  prompt: t("最初に伝えたいこと"),
}, null, 2)}
          </pre>
          <p className="help-note">{t("ファイル名は何でも構いません（拡張子は .json）。 起動すると読み取ったファイルは消えます。 Cockpit は受付用のネットワークポートを開きません。外から届ける経路は、 この PC で動いている別のセッションに書かせるなど、 利用者ご自身で用意していただく必要があります。")}</p>
        </section>

        <p className="help-footer">{t("設定（歯車）から使い方ツアーを見直せます。")}</p>
        </>}
      </div>
    </div>
  );
}

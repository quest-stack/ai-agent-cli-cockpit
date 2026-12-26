import { X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import type { AppSettings } from "../../shared/types";
import { cockpitApi } from "../bridge";
import "./settings.css";

interface Props {
  initialTab: "display" | "startup";
  settings: AppSettings;
  version?: string;
  inbox?: string;
  onChange: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
  onNotes: () => void;
  onTour: () => void;
}

const tabs = [
  ["display", t("画面表示")],
  ["notifications", t("通知")],
  ["keys", t("キー操作")],
  ["startup", t("AIと起動")],
  ["history", t("履歴と終了")],
] as const;

type ToggleKey = "compactSidebar" | "groupSidebar" | "notificationsEnabled" |
  "notifyIdle" | "showGoogle" | "remoteLaunchEnabled" | "shortHistory" | "ctrlCCopies" | "enterInsertsNewline";

export function SettingsDialog({settings, initialTab, version, inbox, onChange, onClose, onNotes, onTour}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState(() => tabs.findIndex(([id]) => id === initialTab));
  const size = settings.terminalFontSize ?? 13;
  const [copyResult, setCopyResult] = useState("");
  const section = tabs[active][0];

  useLayoutEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement;
    node?.showModal();
    node?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    return () => {
      node?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  function toggle(key: ToggleKey, title: string, testId?: string, hint?: string, disabled = false) {
    return <div className="setting-option">
      <label>
        <input type="checkbox" checked={!!settings[key]} disabled={disabled} data-testid={testId}
          aria-describedby={hint ? "hint-" + key : undefined}
          onChange={event => onChange({[key]: event.currentTarget.checked})} />
        {title}
      </label>
      {hint && <p id={"hint-" + key}>{hint}</p>}
    </div>;
  }

  return <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
    }}>
    <header>
      <h2 id="settings-title">{t("設定")}</h2>
      <span>{t("日本語版")} {version && " · v" + version}</span>
      <button type="button" aria-label={t("閉じる")} onClick={onClose}><X size={17}/></button>
    </header>
    <div role="tablist" aria-label={t("設定")} onKeyDown={event => {
      const index = ["ArrowLeft", "ArrowRight", "Home", "End"].indexOf(event.key);
      if (index < 0) return;
      event.preventDefault();
      const next = [(active + tabs.length - 1) % tabs.length, (active + 1) % tabs.length, 0, tabs.length - 1][index];
      setActive(next);
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next].focus();
    }}>
      {tabs.map(([id, label], index) => <button key={id} role="tab" type="button"
        id={"settings-" + id} data-testid={"settings-" + id} aria-controls="settings-content"
        aria-selected={index === active} tabIndex={index === active ? 0 : -1}
        onClick={() => setActive(index)}>{label}</button>)}
    </div>
    <div key={section} role="tabpanel" id="settings-content" aria-labelledby={"settings-" + section} tabIndex={0}>
      {section === "display" && <>
        <div className="ui-mode" role="group" aria-label={t("画面表示")}>
          {[false,true].map(value => <button type="button" key={String(value)}
            data-testid={value ? "ui-modern" : "ui-classic"} aria-pressed={!!settings.modernUI === value}
            onClick={() => onChange({modernUI: value})}>{value ? t("新版") : t("旧版")}</button>)}
        </div>
        <p>{settings.modernUI ? t("作業一覧とタブの目印を表示します。端末の下には入力先のセッション名が常に表示されます。") : t("従来の画面を使います。新版に切り替えても作業は続きます。")}</p>
        <div className="default-font" role="group" aria-label={t("端末の標準文字サイズ")}>
          <div>
            <strong>{t("端末の標準文字サイズ")}</strong>
            <button type="button" aria-label={t("文字を小さくする")} disabled={size <= 10}
              onClick={() => onChange({terminalFontSize:size-1})}>A−</button>
            <output>{size}px</output>
            <button type="button" aria-label={t("文字を大きくする")} disabled={size >= 24}
              onClick={() => onChange({terminalFontSize:size+1})}>A+</button>
            <button type="button" disabled={size === 13} onClick={() => onChange({terminalFontSize:13})}>{t("13pxに戻す")}</button>
          </div>
          <div className="font-sample" style={{fontSize:size}}>{t("文字の見本")} Aa 123</div>
          <p>{t("個別にサイズを変えた端末は、そのままです。")}</p>
        </div>
        <h3>{t("左の一覧")}</h3>
        {settings.modernUI ? <>
          {toggle("compactSidebar", t("左の一覧をコンパクトに表示"), "compact-sidebar")}
          {toggle("groupSidebar", t("固定した作業を先頭にし、残りをフォルダ別に表示"), "group-sidebar",
            settings.groupSidebar ? t("フォルダ別のときは上のタブで並べ替えます。") : undefined)}
        </> : <p>{t("新版に切り替えると、左の一覧の表示を変更できます。")}</p>}
      </>}
      {section === "notifications" && <>
        {toggle("notificationsEnabled", t("入力待ち通知"), "notify-master", t("上部のベルと同じ設定です。AIが入力を待っているときに通知します。"))}
        {toggle("notifyIdle", t("ほかの作業が待機に戻ったときも通知"), "notify-idle",
          t("ベルがオンのときだけ通知します。待機は完了の目安です。"), !settings.notificationsEnabled)}
      </>}
      {section === "keys" && <>
        {toggle("enterInsertsNewline", t("Enter で改行する"), "enter-newline",
          t("送信は Shift+Enter になります。チャット欄と同じ感覚で書けます。 この設定は Cockpit の中だけで効き、CLI の設定ファイルは 変更しません。"))}
        {toggle("ctrlCCopies", t("Ctrl+C で選択範囲をコピーする"), "ctrl-c-toggle",
          t("オフでは CLI を中断します。オンでは選択範囲だけをコピーし、未選択時は何もしません。"))}
      </>}
      {section === "startup" && <>
        {toggle("showGoogle", t("GoogleのCLIを表示"), "show-google",
          t("起動画面にAntigravityとGemini CLIを追加します。別途インストールが必要です。"))}
        {toggle("remoteLaunchEnabled", t("受け取った依頼でセッションを起動する"), "remote-launch",
          t("inbox フォルダに置かれた依頼から Claude Code または Codex を起動します。起動先は依頼の cli で指定し、省略時は Claude Code です。そのフォルダに書ける相手は、この PC で作業を開始できます。"))}
        {inbox && <div className="settings-inbox">
          <code>{inbox}</code>
          <button type="button" onClick={async () => {
            try { await cockpitApi.writeClipboardText(inbox); setCopyResult(t("コピーしました")); }
            catch { setCopyResult(t("パスをコピーできませんでした。")); }
          }}>{t("パスをコピー")}</button>
          <span role="status">{copyResult}</span>
        </div>}
      </>}
      {section === "history" && <>
        {toggle("shortHistory", t("省メモリ設定"), "short-history",
          t("端末の履歴を1万行から2千行に制限します。超過分はすぐに消え、元に戻せません。"))}
        <h3>{t("終了前の確認")}</h3>
        <p>{t("起動中のセッションは、入力待ち・待機中も終了前に確認します。")}</p>
      </>}
    </div>
    <footer>
      <button type="button" onClick={onTour} className="settings-tour-button">{t("使い方ツアーを見る")}</button>
      <button type="button" onClick={onNotes}>{t("リリースノート")}</button>
      <span>{t("変更はすぐに反映されます")}</span>
    </footer>
  </dialog>;
}

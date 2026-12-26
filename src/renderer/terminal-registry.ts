import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";

import { t } from "../shared/i18n";
import { isPrimaryShortcut } from "../shared/platform";

import { isPreviewContextFile,screenDocuments } from "../shared/preview-paths";
import type { WebglAddon } from "@xterm/addon-webgl";

import {
  describeDiagnosticPayload,
  DIAGNOSTIC_CATEGORIES,
  summarizeDiagnosticInput,
  DIAGNOSTIC_LOGGING,
  TRACE_TERMINAL_INPUT,
  formatDiagnosticMessage,
} from "../shared/diagnostics";
import { shouldAvoidWebgl } from "../shared/gpu-fallback";
import { shouldRunPreventiveRedraw } from "../shared/preventive-redraw";

import { cockpitApi } from "./bridge";
import { synchronizeCircledNumberCanvas } from "./circled-number-canvas";
import { synchronizeCircledInput } from "./circled-input";
import {
  getCircledNumberJoinRanges,
  getCompactCircledNumberCount,
  getSpacedCircledNumberColumns,
  isSpacedCircledNumber,
} from "./circled-number-rendering";
import { joinStyledCircledNumbers } from "./styled-circled-number-joining";
import {
  resolveCompositionHorizontalLayout,
  resolveCompositionTranslateY,
} from "./composition-layout";
import { synchronizeCompositionPosition } from "./composition-sync";
import { renderCompositionText } from "./composition-circled-numbers";
import { synchronizeCompositionInput } from "./composition-input";
import { getEmojiCellCount } from "./emoji-width";
import { TerminalLinkMouse } from "./terminal-link-mouse";
import {
  getTerminalManualNewlineSequence,
  getCodexHistoryPickerSubmitSequence,
  isCliInitialPromptReady,
  isPlausibleCharacterWidth,
  rebindCaptureKeydown,
  resolveTerminalEnterDisposition,
  resolveTerminalKeyAction,
  type TerminalEnterRole,
  shouldSendTerminalResize,
} from "./terminal-behavior";

interface SearchMatch {
  sessionId: string;
}

interface CharacterCellMeasurement {
  charHeightPx: number | "unavailable";
  charWidthPx: number | "unavailable";
  source: "screen-grid" | "unavailable";
}

interface WebglGpuFallbackDecision {
  renderer: string | null;
  shouldAvoid: boolean;
}

type ObservedMutationRecords = Parameters<
  ConstructorParameters<typeof window.MutationObserver>[0]
>[0];

const WEBGL_LAYOUT_STABILIZATION_FRAMES = 2;
const circledFontFamily = cockpitApi.platform === "darwin"
  ? "Cockpit Mac Circled Numbers" : "Cockpit Circled Numbers";

/** IME 変換文字列を包む span のクラス（背景を文字の背後だけに限定するため）。 */
/**
 * リサイズが止まってから「確定」とみなすまでの待ち。
 *
 * 起動直後はウィンドウのレイアウトが数回変わる。実測では最後の変化が
 * 起動 9 秒後で、それまでに 85桁×41行 → 92桁×28行 と動いた。連続する
 * 変化をまとめて拾えるだけの長さが要る一方、長すぎると CLI の起動を
 * 待たせることになるので、pty 側の上限（3 秒）より短く取る。
 */
const SIZE_STABLE_DELAY_MS = 400;

/**
 * 描き直したあと、念のためもう一度描き直すまでの間隔。
 *
 * 一度の再描画では直らず、利用者が Ctrl+Shift+R を連打していた記録が
 * 実測で残っている。描画基盤が落ち着く前に作ったアトラスが再び失効する
 * ためと見ており、少し置いてから追い打ちをかける。
 */
const FOLLOW_UP_REDRAW_DELAY_MS = 300;

const COMPOSITION_TEXT_CLASS = "cockpit-composition-text";
const EMOJI_CELL_CLASS = "cockpit-emoji-cell";
const EMOJI_CELL_WIDTH_PROPERTY = "--cockpit-emoji-cell-width";
const TERMINAL_CELL_WIDTH_PROPERTY = "--cockpit-terminal-cell-width";
const PREVENTIVE_REDRAW_DISABLE_STORAGE_KEY =
  "cockpit.disablePreventiveRedraw";
/**
 * 実測では崩れの再発間隔が中央値 4.1 分、最短 0.1 分だった。
 * 崩れたまま数分残る時間を減らしつつ無駄打ちを抑えるため、中央値を
 * 下回る最小の切りのよい間隔として 3 分を採る。
 */
const PREVENTIVE_REDRAW_INTERVAL_MS = 180_000;
const PREVENTIVE_REDRAW_MIN_GAP_MS = 60_000;
const WEBGL_DISABLE_STORAGE_KEY = "cockpit.disableWebgl";
const WEBGL_FORCE_STORAGE_KEY = "cockpit.forceWebgl";

let cachedWebglGpuFallbackDecision:
  | WebglGpuFallbackDecision
  | undefined;

/** localStorage で予防再描画だけを切っているか（切り分け用）。 */
function isPreventiveRedrawDisabledByUser(): boolean {
  try {
    return (
      window.localStorage.getItem(
        PREVENTIVE_REDRAW_DISABLE_STORAGE_KEY,
      ) === "1"
    );
  } catch {
    return false;
  }
}

/** localStorage で WebGL 描画を切っているか（切り分け用）。 */
/**
 * 切り分け用に手で入れた WebGL 無効化フラグを、一度だけ取り除く。
 *
 * 0.1.9 より前は GPU の自動判定が無く、表示が崩れる機体では利用者に
 * localStorage で手動設定してもらうしかなかった。いまは起動時に GPU を
 * 見て自動で切り替えるため、この手動フラグは判断を上書きして邪魔になる。
 *
 * 具体的には、WebGL で問題の無い機体でも切れたままになり、描画品質を
 * 落とし続ける。自動判定が入った版に更新した時点で役目を終えているので、
 * 残っていたら消す。
 */
function clearLegacyWebglDisableFlag(): void {
  try {
    if (window.localStorage.getItem(WEBGL_DISABLE_STORAGE_KEY) === null) {
      return;
    }
    window.localStorage.removeItem(WEBGL_DISABLE_STORAGE_KEY);
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      event: "cleared-legacy-disable-flag",
      reason: "gpu-detection-supersedes-manual-flag",
    });
  } catch {
    // localStorage が使えない環境では何もしない。
  }
}

function isWebglDisabledByUser(): boolean {
  try {
    return window.localStorage.getItem(WEBGL_DISABLE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** localStorage で GPU 判定を上書きし、WebGL 描画を使うか。 */
function isWebglForcedByUser(): boolean {
  try {
    return window.localStorage.getItem(WEBGL_FORCE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getWebglGpuFallbackDecision(): WebglGpuFallbackDecision {
  if (cachedWebglGpuFallbackDecision) {
    return cachedWebglGpuFallbackDecision;
  }

  let renderer: string | null = null;
  try {
    const canvas = document.createElement("canvas");
    try {
      const context =
        canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (context) {
        try {
          const rendererInfo = context.getExtension(
            "WEBGL_debug_renderer_info",
          );
          const rendererValue: unknown = rendererInfo
            ? context.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL)
            : null;
          renderer =
            typeof rendererValue === "string" && rendererValue.length > 0
              ? rendererValue
              : null;
        } finally {
          try {
            context.getExtension("WEBGL_lose_context")?.loseContext();
          } catch {
            // 判定用コンテキストの明示解放に失敗しても端末初期化は止めない。
          }
        }
      }
    } finally {
      // DOM へ追加していない使い捨て canvas への参照をここで手放す。
      canvas.remove();
    }
  } catch {
    // 判定不能時まで DOM 描画へ落とすと全 PC の品質を下げるため、WebGL を使う。
    renderer = null;
  }

  cachedWebglGpuFallbackDecision = {
    renderer,
    shouldAvoid: shouldAvoidWebgl(renderer),
  };
  return cachedWebglGpuFallbackDecision;
}

function logRendererDiagnostic(
  category: string,
  fields: Record<string, unknown>,
): void {
  if (!DIAGNOSTIC_LOGGING || (!TRACE_TERMINAL_INPUT && (
    category === DIAGNOSTIC_CATEGORIES.terminalKeydown ||
    category === DIAGNOSTIC_CATEGORIES.terminalKeyTranslation ||
    category === DIAGNOSTIC_CATEGORIES.terminalWriteSession ||
    category === DIAGNOSTIC_CATEGORIES.terminalComposition ||
    category === DIAGNOSTIC_CATEGORIES.terminalFit
  ))) {
    return;
  }

  try {
    cockpitApi.diagnosticLog(formatDiagnosticMessage(category, fields));
  } catch {
    // Diagnostic delivery must never change terminal input or resize behavior.
  }
}

class TerminalController {
  private activeKeydownEventId: number | undefined;
  private attachedHost: HTMLElement | undefined;
  /**
   * このペインで動いている CLI（"claude" / "codex" / "powershell"）。
   *
   * 改行として送るバイト列が CLI で異なるため保持する。Codex は CSI-u では
   * 改行にならず ESC+CR が要る（terminal-behavior.ts の定数コメント参照）。
   */
  private command: string | undefined;
  private diagnosticKeydownHost: HTMLElement | undefined;
  private disposed = false;
  /** DOM レンダラの絵文字幅補正へ渡す、実測済みの1セル幅。 */
  private emojiCellWidthPx: number | undefined;
  /** セッションごとにセル幅の診断を1度だけ残すための印。 */
  private emojiCellWidthReported = false;
  private fontsReady = false;
  private readonly keydownEventIds = new WeakMap<KeyboardEvent, number>();
  private keydownEventSequence = 0;
  private lastReportedSize: { cols: number; rows: number } | undefined;
  private readonly lineFeedHandlerEvents = new WeakSet<KeyboardEvent>();
  /** IME 変換表示の折り返し・位置補正のための監視。 */
  private compositionObserver: InstanceType<typeof window.MutationObserver> | undefined;
  /** 上の監視のコールバック実行中か。自分の書き込みによる再入を防ぐ。 */
  private suppressCompositionObserver = false;
  /** 折返し判定前に変換文字列の非折返し幅を測る不可視要素。 */
  private compositionMeasureElement: HTMLElement | undefined;
  private disposeCompositionSync: (() => void) | undefined;
  private disposeStyledCircledNumbers: (() => void) | undefined;
  private disposeCircledNumberCanvas: (() => void) | undefined;
  private circledInput: ReturnType<typeof synchronizeCircledInput> | undefined;
  private disposeCompositionInput: (() => void) | undefined;
  private opened = false;
  /** ペイン横スクロール打ち消しリスナを張っている host。 */
  private paneScrollHost: HTMLElement | undefined;
  /** handleLineFeedKey を張っている host（解除用）。 */
  /** 起動コマンド送信後の出力時刻。シェル起動時の出力とは区別する。 */
  private lastOutputAfterBootstrapAt: number | undefined;
  /** 直近に全行を再描画した時刻。アトラス劣化までの時間を追うために使う。 */
  private lastRedrawAt: number | undefined;
  /** サイズが動かなくなったかを見るタイマー。 */
  private sizeStableTimer: number | undefined;
  private lineFeedHost: HTMLElement | undefined;
  private pasteHost: HTMLElement | undefined;
  /**
   * IME 変換中の Shift+Enter を検出した直後か。
   * 続けて来る通常の Enter（＝確定に伴うもの）を端末へ渡さないために使う。
   */
  private pendingImeEnterSuppression = false;
  /** WebGL ロードでセル寸法が確定したか（pty へ確定サイズを知らせる印）。 */
  private sizeSettled = false;
  private webglAddon: WebglAddon | undefined;
  private webglInitializationPending = false;
  private webglLoadAttempted = false;
  private readonly fitAddon = new FitAddon();
  private readonly searchAddon = new SearchAddon();
  private readonly terminal: Terminal;
  private pendingText = false;
  private get edited() {return this.pendingText;}
  private set edited(value:boolean) {
    if (value===this.pendingText) return;
    this.pendingText=value;
    window.dispatchEvent(new window.Event("cockpit-input-change"));
  }
  private readonly linkMouse = new TerminalLinkMouse((data) => {
    if (data === "\r" || data === "\x03") this.edited = false;
    else if (data.startsWith("\x1b[200~") || data === "\x1b[A" || data === "\x1b[B" ||
      (data.length && !data.startsWith("\x1b") && data.trim().length)) this.edited = true;
    cockpitApi.writeSession({ data, sessionId: this.sessionId });
  });

  setHistoryLimit(limit: number): void {
    if (this.terminal.options.scrollback !== limit) this.terminal.options.scrollback = limit;
  }
  constructor(readonly sessionId: string) {
    this.terminal = new Terminal({
      // terminal.unicode（文字幅の版の切り替え）は提案中APIのため有効化が必要
      allowProposedApi: true,
      allowTransparency: false,
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily:
        // 丸数字＋空白は既存の2セルを使う。その他の記号は従来の半角字形。
        `"${circledFontFamily}", "JetBrains Mono", "Cascadia Code", "Cascadia Mono", "Cockpit Symbols", Consolas, monospace`,
      fontSize: terminalRegistry.defaultFontSize,
      // Joined headings have two cells; unjoined ambiguous glyphs must stay
      // inside one cell in WebGL. xterm excludes emoji from this rescaling.
      rescaleOverlappingGlyphs: true,
      ignoreBracketedPasteMode: false,
      letterSpacing: 0,
      lineHeight: 1.24,
      // xterm既定の window.open() はCockpitの新規ウィンドウ禁止に阻まれる。
      // preloadとmainを通して既定ブラウザへ渡す。確認ダイアログは出さない
      // （利用者判断 2026-09-26）。http/https以外と認証情報付きURLはmainで拒否する。
      linkHandler: {
        allowNonHttpProtocols: false,
        activate: (event, url) => {
          if (!this.linkMouse.shouldActivate(event)) return;
          void cockpitApi.openExternalWebLink(url).then(
            (opened) => {
              if (!opened) {
                window.alert(t("ブラウザを開けませんでした。URLをコピーしてブラウザで開いてください。"));
              }
            },
            () => {
              window.alert(t("ブラウザを開けませんでした。URLをコピーしてブラウザで開いてください。"));
            },
          );
        },
      },
      // minimumContrastRatio は 1（無補正）。4.5等にすると、暗い背景に中間色を使う
      // claude/codex のシンタックスハイライトが低コントラストと判定され、文字色が
      // 白/グレーに丸められて「色が消えた」ように見える。ターミナルでは補正しない。
      minimumContrastRatio: 1,
      scrollback: terminalRegistry.historyLimit,
      theme: {
        background: "#0b0d10",
        black: "#171a20",
        blue: "#60a5fa",
        brightBlack: "#6b7280",
        brightBlue: "#93c5fd",
        brightCyan: "#67e8f9",
        brightGreen: "#86efac",
        brightMagenta: "#d8b4fe",
        brightRed: "#fca5a5",
        brightWhite: "#ffffff",
        brightYellow: "#fde68a",
        cursor: "#f5a623",
        cursorAccent: "#0b0d10",
        cyan: "#22d3ee",
        foreground: "#d8dde7",
        green: "#4ade80",
        magenta: "#c084fc",
        red: "#f87171",
        selectionBackground: "#f5a62333",
        white: "#e6e9ef",
        yellow: "#eab308",
      },
    });
    // Resolve local files only on a deliberate click. Map UTF-16 offsets back
    // to terminal cells so wide Japanese and combining characters stay aligned.
    if (cockpitApi.preview) this.terminal.registerLinkProvider({
      provideLinks: (y, done) => {
        const buffer=this.terminal.buffer.active;
        const row=buffer.getLine(y-1);
        const visibleRow=y-1-buffer.viewportY;
        if(!row || visibleRow<0 || visibleRow>=this.terminal.rows) return done(undefined);
        // Codex also wraps with explicit newlines. Use the same bounded text
        // as double-click, but underline only the glyphs on the requested row.
        const {text,rowStart,rowEnd}=this.screenText(visibleRow);
        if(rowStart>=rowEnd || !text.includes(".")) return done(undefined);
        const links=screenDocuments(text).flatMap(link=>{
          let from=Math.max(rowStart,link.start), to=Math.min(rowEnd,link.end);
          while(from<to && !text[from].trim()) from++;
          while(to>from && !text[to-1].trim()) to--;
          if(from>=to) return [];
          let offset=rowStart, left=0, right=0;
          for(let col=0;col<row.length && offset<to;col++){
            const cell=row.getCell(col);
            if(!cell?.getWidth()) continue;
            offset+=cell.getChars().length || 1;
            if(offset<=from) continue;
            if(!left) left=col+1;
            right=col+cell.getWidth();
          }
          if(!left) return [];
          return [{text:text.slice(from,to),range:{start:{x:left,y},end:{x:right,y}},activate:(event:globalThis.MouseEvent)=>{
            if(!this.linkMouse.shouldActivate(event)) return;
            // Output may have changed since hover. Never open a stale suffix.
            const current=this.documentAt(event);
            if(current?.path===link.path) this.previewFile(current.path,event.detail===1,current.attachment);
          }}];
        });
        done(links);
      },
    });
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(this.searchAddon);
    // 文字幅を Unicode 11 で数える。xterm 既定の Unicode 6 では ⏳✅📌 などの絵文字を
    // 1桁と数え、2桁で配置する Claude Code / Codex と食い違う。その行だけ1桁詰まり、
    // 画面を左右に分けたときの境界線（│）がずれて崩れていた（2026-10-07）。
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = "11";
    // WebGL 描画は一度描いた字形を覚えて使い回す。記号用フォントの読み込み前に描くと
    // 潰れた字形が残るため、読み込みが終わったら覚えた字形を捨てて描き直す
    void Promise.all(
      ["Cockpit Symbols", circledFontFamily].flatMap((family) =>
        ["", "bold "].map((weight) =>
          document.fonts.load(`${weight}13px "${family}"`, "①"),
        ),
      ),
    ).then(() => {
      if (this.disposed || !this.opened) return;
      this.terminal.clearTextureAtlas();
      this.terminal.refresh(0, this.terminal.rows - 1);
    }).catch(() => undefined);
    // @xterm/xterm 6.0.0 には modifyOtherKeys / kitty keyboard protocol を有効化する
    // 公開 option や addon がない。parser.registerCsiHandler は要求を観測できるだけで、
    // Shift の有無にかかわらず Enter を CR にする内蔵キーエンコーダは切り替わらない。
    // そのため Shift+Enter は terminal-behavior.ts の手動 CSI-u 送出を正とする。
    this.terminal.attachCustomKeyEventHandler((event) =>
      this.handleCustomKeyEvent(event),
    );
    this.terminal.onData((data) => {
      if (!TRACE_TERMINAL_INPUT) {
        this.linkMouse.forward(data);
        return;
      }
      const payload = summarizeDiagnosticInput(data);
      const eventId = this.activeKeydownEventId ?? null;
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalKeyTranslation,
        {
          branch: "xterm-on-data",
          eventId,
          resultPayload: payload,
          sessionId: this.sessionId,
          source: "xterm",
        },
      );
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalWriteSession,
        {
          eventId,
          invoked: true,
          payload,
          sessionId: this.sessionId,
          source: "xterm-onData",
        },
      );
      this.linkMouse.forward(data);
    });
  }

  private handleDiagnosticKeydown = (event: KeyboardEvent): void => {
    if (!TRACE_TERMINAL_INPUT || event.target !== this.terminal.textarea) {
      return;
    }

    this.keydownEventSequence += 1;
    const eventId = this.keydownEventSequence;
    this.keydownEventIds.set(event, eventId);
    this.activeKeydownEventId = eventId;

    const diagnosticControlKey = /^(?:Alt|ArrowDown|ArrowLeft|ArrowRight|ArrowUp|Backspace|CapsLock|Control|Delete|End|Enter|Escape|Home|Insert|Meta|PageDown|PageUp|Shift|Tab|F(?:[1-9]|1[0-2]))$/u.test(event.key);
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalKeydown, {
      altKey: event.altKey,
      code: diagnosticControlKey ? event.code : "text-entry",
      ctrlKey: event.ctrlKey,
      eventId,
      handler: "terminal-host-capture-observer",
      handlerFired: true,
      isComposing: event.isComposing,
      key: diagnosticControlKey ? event.key : "text-entry",
      keyCode: diagnosticControlKey ? event.keyCode : null,
      metaKey: event.metaKey,
      phase: "observed",
      sessionId: this.sessionId,
      shiftKey: event.shiftKey,
      targetIsTerminalTextarea: true,
      type: event.type,
    });

    void Promise.resolve().then(() => {
      const lineFeedHandlerFired = this.lineFeedHandlerEvents.has(event);
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalKeydown, {
        eventId,
        handler: "handleLineFeedKey",
        handlerFired: lineFeedHandlerFired,
        phase: "handler-result",
        sessionId: this.sessionId,
      });
      if (!lineFeedHandlerFired) {
        logRendererDiagnostic(
          DIAGNOSTIC_CATEGORIES.terminalKeyTranslation,
          {
            branch: "handle-line-feed-not-invoked",
            eventId,
            resultPayload: "unavailable",
            sessionId: this.sessionId,
            source: "handleLineFeedKey",
          },
        );
        logRendererDiagnostic(
          DIAGNOSTIC_CATEGORIES.terminalWriteSession,
          {
            eventId,
            invoked: false,
            reason: "handle-line-feed-not-invoked",
            sessionId: this.sessionId,
            source: "handleLineFeedKey",
          },
        );
      }
      if (this.activeKeydownEventId === eventId) {
        this.activeKeydownEventId = undefined;
      }
    });
  };

  private handleCustomKeyEvent(event: KeyboardEvent): boolean {
    const action = resolveTerminalKeyAction(
      event,
      this.terminal.hasSelection(),
      terminalRegistry.getCtrlCCopies(),
      cockpitApi.platform,
    );

    if (action !== "passthrough") {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (action === "copy-selection") {
      void cockpitApi
        .writeClipboardText(this.terminal.getSelection())
        .catch(() => terminalRegistry.reportInputError(t("コピーできませんでした。もう一度お試しください。")));
      return false;
    }
    if (action === "ignore") {
      return false;
    }
    if (action === "cancel-input") {
      this.cancelInput();
      return false;
    }

    // Ctrl+V と Shift+Enter はここでは処理しない。Enter 系は host の capture
    // リスナ（handleLineFeedKey）で xterm より先に処理する。
    return true;
  }

  private handleLineFeedKey = (event: KeyboardEvent): void => {
    // 「このハンドラを通った」ことは、対象外で抜ける場合も含めて記録する。
    // ここより後に置くと、host 配下の無関係なキーがすべて
    // handle-line-feed-not-invoked として記録され、診断が読めなくなる。
    this.lineFeedHandlerEvents.add(event);

    // host に張っているため、ターミナル入力以外のキーも流れてくる。
    if (event.target !== this.terminal.textarea) {
      return;
    }
    const eventId = this.keydownEventIds.get(event) ?? null;

    // --- IME 変換中の Shift+Enter（keydown が 2 回来る）---
    //
    // Windows の IME は変換中の Shift+Enter で
    //   1回目: keyCode 229 / key "Process" / isComposing true（IME が確定に消費）
    //   2回目: 通常の Enter（keyCode 13 / isComposing false）
    // を発火する。1回目で改行を送ると「確定 + 改行」、さらに 2 回目で送信まで
    // 走る。2回目は IME 由来と判定できないため、1回目でフラグを立てて追う。
    //
    // 1回目は preventDefault しない。keydown をキャンセルすると後続の
    // composition イベントが抑止され得るため（W3C UI Events）、IME の確定
    // 自体を壊しかねない。xterm へ渡さないよう伝播だけ止める。
    // 押された瞬間の割り当てを読む。設定を変えたあと、開いたままのペインでも
    // すぐ新しい割り当てになる。
    const enterRole = terminalRegistry.getEnterRole();
    const disposition = resolveTerminalEnterDisposition(
      event,
      this.pendingImeEnterSuppression,
      enterRole,
      this.command,
    );

    if (disposition === "ime-first-keydown") {
      this.pendingImeEnterSuppression = true;
      event.stopPropagation();
      event.stopImmediatePropagation();
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWriteSession, {
        eventId,
        invoked: false,
        reason: "ime-shift-enter-first-keydown",
        sessionId: this.sessionId,
        source: "handleLineFeedKey",
        suppressedFromXterm: true,
      });
      return;
    }

    if (disposition === "ime-second-keydown") {
      this.pendingImeEnterSuppression = false;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWriteSession, {
        eventId,
        invoked: false,
        reason: "ime-shift-enter-second-keydown",
        sessionId: this.sessionId,
        source: "handleLineFeedKey",
        suppressedFromXterm: true,
      });
      return;
    }

    // Enter 以外まで来たらフラグは持ち越さない（2回目が来ない場合の取り残し防止）。
    this.pendingImeEnterSuppression = false;

    let pickerSequence: string | undefined;
    if (event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter") {
      const buffer = this.terminal.buffer.active;
      // Only bounded live-screen landmarks, never scrollback or output logs.
      const rows = new Set([...Array.from({ length: Math.min(10, this.terminal.rows) }, (_, index) => index),
        ...Array.from({ length: Math.min(10, this.terminal.rows) }, (_, index) => this.terminal.rows - index - 1)]);
      const lines = [...rows].map(row => buffer.getLine(buffer.baseY + row)?.translateToString(true).slice(0, 1024) ?? "");
      pickerSequence = getCodexHistoryPickerSubmitSequence(event, this.command, lines);
    }
    const sequence = pickerSequence ?? getTerminalManualNewlineSequence(
      event,
      enterRole,
      this.command,
    );
    logRendererDiagnostic(
      DIAGNOSTIC_CATEGORIES.terminalKeyTranslation,
      {
        branch:
          sequence === undefined
            ? "delegate-to-xterm"
            : pickerSequence ? "history-picker-submit" : "manual-newline-sequence",
        eventId,
        resultPayload:
          sequence === undefined
            ? "undefined"
            : describeDiagnosticPayload(sequence),
        sessionId: this.sessionId,
        source: "getTerminalManualNewlineSequence",
      },
    );
    if (sequence === undefined) {
      // ここへ来るのは xterm に委ねてよいキーだけ。変換中の Enter は手前の
      // resolveTerminalEnterDisposition が "ime-first-keydown" として捌く。
      //
      // 以前はこの場所で同じ判定をもう一度書いていたが、対象が Enter かを
      // 見ていなかった。変換中のキーは種類を問わず keyCode 229 / key
      // "Process" で来るため、Enter を改行に入れ替えている間は日本語入力中の
      // すべての文字キーが preventDefault され、IME に何も入らなくなっていた
      // （0.2.2 以降の「入力できない」の原因）。判定を二重に持たない。
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalWriteSession,
        {
          eventId,
          invoked: false,
          reason: "manual-newline-sequence-undefined",
          sessionId: this.sessionId,
          source: "handleLineFeedKey",
          suppressedFromXterm: false,
        },
      );
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    logRendererDiagnostic(
      DIAGNOSTIC_CATEGORIES.terminalWriteSession,
      {
        eventId,
        invoked: true,
        payload: describeDiagnosticPayload(sequence),
        sessionId: this.sessionId,
        source: "handleLineFeedKey",
      },
    );
    if (sequence === "\r") this.edited = false;
    cockpitApi.writeSession({
      data: sequence,
      sessionId: this.sessionId,
    });
  };

  private handlePasteKey = (event: KeyboardEvent): void => {
    if (
      event.type !== "keydown" ||
      event.target !== this.terminal.textarea ||
      !isPrimaryShortcut(event, cockpitApi.platform) ||
      event.key.toLowerCase() !== "v"
    ) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) {
      void this.pasteFromClipboard().catch(() => {
        terminalRegistry.reportInputError(t("貼り付けできませんでした。コピーし直して、もう一度お試しください。"));
      });
    }
  };

  private async pasteFromClipboard(): Promise<void> {
    const result = await cockpitApi.readClipboardForPaste();
    if (this.disposed || result.kind === "empty") {
      return;
    }
    this.terminal.paste(result.text);
    if(result.kind==="image" && result.thumbnail && this.attachedHost?.clientWidth){
      const host=this.attachedHost;
      host.querySelector(".clipboard-thumb")?.remove();
      const thumb=document.createElement("img");
      thumb.alt=t("貼り付けた画像");
      thumb.className="clipboard-thumb";
      thumb.src=result.thumbnail;
      host.append(thumb);
      window.setTimeout(()=>thumb.remove(),2200);
    }
  }

  private handleContextMenu = (event: InstanceType<typeof window.MouseEvent>): void => {
    if (event.button !== 2 || (event.target instanceof window.Element && event.target.closest("a[href]"))) return;
    // Mouse-aware TUIs own unmodified clicks. Shift explicitly requests paste.
    if (this.terminal.modes.mouseTrackingMode !== "none" && !event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.terminal.focus();
    if (this.terminal.hasSelection()) {
      const selection = this.terminal.getSelection();
      void cockpitApi.writeClipboardText(selection).then(() => {
        if (!this.disposed && this.terminal.getSelection() === selection) this.terminal.clearSelection();
      }).catch(() => terminalRegistry.reportInputError(t("コピーできませんでした。もう一度お試しください。")));
    } else {
      void this.pasteFromClipboard().catch(() => {
        terminalRegistry.reportInputError(t("貼り付けできませんでした。コピーし直して、もう一度お試しください。"));
      });
    }
  };

  // macOS Edit-menu accelerators may dispatch clipboard events without a
  // keydown. Capture before xterm so native menu Paste and Command+V use the
  // same image-aware path exactly once. Other editable fields stay native.
  private handleNativePaste = (event: ClipboardEvent): void => {
    if (cockpitApi.platform !== "darwin" || event.target !== this.terminal.textarea) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void this.pasteFromClipboard().catch(() => {
      terminalRegistry.reportInputError(t("貼り付けできませんでした。コピーし直して、もう一度お試しください。"));
    });
  };

  private handleNativeCopy = (event: ClipboardEvent): void => {
    if (cockpitApi.platform !== "darwin" || event.target !== this.terminal.textarea) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData?.setData("text/plain", this.terminal.getSelection());
  };

  private observeFontReadiness(): void {
    void document.fonts.ready.then(() => {
      if (this.fontsReady) {
        return;
      }

      // PTY resize の解禁は WebGL のロード成否とは独立させる。
      this.fontsReady = true;
      if (this.disposed) {
        return;
      }

      const host = this.attachedHost;
      if (
        !host ||
        this.terminal.element?.parentElement !== host
      ) {
        return;
      }

      // フォント確定後のセル寸法を、初回通知として必ず PTY に反映する。
      this.fit(host, true);
    });
  }

  private measureCharacterCell(): CharacterCellMeasurement {
    const screen =
      this.terminal.element?.querySelector<HTMLElement>(
        ".xterm-screen",
      );
    if (!screen || this.terminal.cols < 1 || this.terminal.rows < 1) {
      return {
        charHeightPx: "unavailable",
        charWidthPx: "unavailable",
        source: "unavailable",
      };
    }

    const bounds = screen.getBoundingClientRect();
    // DOMのWidthCacheも同名の測定spanを使い、直前に測った任意の字形を残す。
    // 丸数字や日本語の幅をセル幅と誤認しないよう、描画済みグリッドから求める。
    // WebGLでも同じ公開DOM要素を使い、xtermの内部APIには依存しない。
    const charWidthPx = bounds.width / this.terminal.cols;
    if (!isPlausibleCharacterWidth(charWidthPx)) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalFit, {
        screenWidthPx: bounds.width,
        event: "implausible-char-width",
        measuredWidthPx: charWidthPx,
        sessionId: this.sessionId,
      });
      return {
        charHeightPx: "unavailable",
        charWidthPx: "unavailable",
        source: "unavailable",
      };
    }

    return {
      charHeightPx: bounds.height > 0 ? bounds.height / this.terminal.rows : "unavailable",
      charWidthPx,
      source: "screen-grid",
    };
  }

  /**
   * DOM レンダラが生成した絵文字・丸数字の span に、実測セル幅由来の幅を渡す。
   * WebGL では .xterm-rows 自体が無いため、canvas や他の UI には作用しない。
   */
  private decorateEmojiSpans(startRow: number, endRow: number): void {
    const cellWidthPx = this.emojiCellWidthPx;
    const rowContainer =
      this.terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (this.disposed || cellWidthPx === undefined || !rowContainer) {
      return;
    }

    rowContainer.style.setProperty(
      TERMINAL_CELL_WIDTH_PROPERTY,
      `${cellWidthPx}px`,
    );
    const firstRow = Math.max(0, startRow);
    const lastRow = Math.min(endRow, rowContainer.children.length - 1);
    for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex += 1) {
      const row = rowContainer.children.item(rowIndex);
      if (!(row instanceof HTMLElement)) {
        continue;
      }

      for (const child of row.children) {
        if (child instanceof HTMLElement) {
          this.decorateEmojiSpan(child, rowContainer, cellWidthPx);
        }
      }
    }
  }

  /** xterm が差し替えた絵文字・丸数字の span に幅を付ける。 */
  private decorateEmojiSpan(
    candidate: HTMLElement,
    rowContainer: HTMLElement,
    cellWidthPx: number,
  ): void {
    if (
      candidate.tagName !== "SPAN" ||
      candidate.parentElement?.parentElement !== rowContainer
    ) {
      return;
    }

    const text = candidate.textContent ?? "";
    const spacedCircledNumber = isSpacedCircledNumber(text);
    const circledNumberCount = getCompactCircledNumberCount(text);
    // xterm DOMの結合spanはletter-spacingが2文字ともに適用され、表示幅が不足する。
    // 丸数字の並び＋空白を元のセル数へ固定。通常文字の表示幅は変更しない。
    if (spacedCircledNumber || circledNumberCount !== null) {
      const width = `${cellWidthPx * (getSpacedCircledNumberColumns(text) ?? circledNumberCount!)}px`;
      if (candidate.style.getPropertyValue("--cockpit-circled-width") !== width) {
        candidate.style.setProperty("--cockpit-circled-width", width);
      }
      const className = spacedCircledNumber ? "cockpit-spaced-circled" : "cockpit-compact-circled";
      candidate.classList.remove(spacedCircledNumber ? "cockpit-compact-circled" : "cockpit-spaced-circled");
      if (!candidate.classList.contains(className)) candidate.classList.add(className);
      return;
    }

    const emojiCellCount = getEmojiCellCount(text);
    if (emojiCellCount === null) {
      return;
    }

    // 同じ値なら書き込まない。スタイルの再設定はレイアウトを起こすため、
    // 入力のたびに同値を設定し続けると画面がちらつく。
    const width = `${cellWidthPx * emojiCellCount}px`;
    if (
      candidate.style.getPropertyValue(EMOJI_CELL_WIDTH_PROPERTY) !== width
    ) {
      candidate.style.setProperty(EMOJI_CELL_WIDTH_PROPERTY, width);
    }
    if (!candidate.classList.contains(EMOJI_CELL_CLASS)) {
      candidate.classList.add(EMOJI_CELL_CLASS);
    }
  }

  /**
   * 選択範囲・カーソルだけの再描画でも xterm は span を差し替えるため、既存の
   * composition 監視で追加ノードだけを拾う。属性変更は無視し、自己ループを防ぐ。
   */
  private decorateAddedEmojiSpans(records: ObservedMutationRecords): void {
    const cellWidthPx = this.emojiCellWidthPx;
    const rowContainer =
      this.terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (this.disposed || cellWidthPx === undefined || !rowContainer) {
      return;
    }

    const cellWidthValue = `${cellWidthPx}px`;
    if (
      rowContainer.style.getPropertyValue(TERMINAL_CELL_WIDTH_PROPERTY) !==
      cellWidthValue
    ) {
      rowContainer.style.setProperty(
        TERMINAL_CELL_WIDTH_PROPERTY,
        cellWidthValue,
      );
    }

    for (const record of records) {
      if (record.type !== "childList") {
        continue;
      }

      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) {
          continue;
        }

        this.decorateEmojiSpan(node, rowContainer, cellWidthPx);
        for (const span of node.querySelectorAll<HTMLElement>("span")) {
          this.decorateEmojiSpan(span, rowContainer, cellWidthPx);
        }
      }
    }
  }

  /** 実測セル幅を CSS へ反映し、フォント確定後の値だけを1度診断へ残す。 */
  private updateEmojiCellWidth(cellWidthPx: number): void {
    if (!Number.isFinite(cellWidthPx) || cellWidthPx <= 0) {
      return;
    }

    this.emojiCellWidthPx = cellWidthPx;
    this.decorateEmojiSpans(0, this.terminal.rows - 1);
    if (this.emojiCellWidthReported || !this.fontsReady) {
      return;
    }

    const rowContainer =
      this.terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (!rowContainer) {
      return;
    }

    this.emojiCellWidthReported = true;
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalFit, {
      cellWidthPx,
      emojiTargetWidthPx: cellWidthPx * 2,
      event: "emoji-cell-width-applied",
      sessionId: this.sessionId,
    });
  }

  private releaseGpu?: number;
  setPaneVisible(visible:boolean):void {
    window.clearTimeout(this.releaseGpu);
    this.releaseGpu=undefined;
    if(visible) {
      this.scheduleWebglInitialization();
    } else if(this.webglAddon || this.webglInitializationPending) {
      // Preserve the PTY, scrollback and composition. Only retire the GPU renderer.
      this.releaseGpu=window.setTimeout(()=>{
        this.releaseGpu=undefined;
        if(this.disposed || !this.webglAddon || !this.attachedHost?.closest("[hidden]")) return;
        const addon=this.webglAddon;
        this.webglAddon=undefined;
        addon.dispose();
        this.webglLoadAttempted=false;
      },90000);
    }
  }

  private scheduleWebglInitialization(): void {
    if(this.attachedHost?.closest("[hidden]")) return;
    // 切り分け用の逃がし弁。GPU/ドライバ側の問題で WebGL 描画が壊れた場合に、
    // 再ビルドせず DOM レンダラへ退避して比較できるようにする。
    // 既定は従来どおり WebGL 有効（キー未設定なら何も変わらない）。
    if (isWebglDisabledByUser()) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "skip-load",
        reason: "disabled-by-localstorage",
        sessionId: this.sessionId,
      });
      this.webglLoadAttempted = true;
      return;
    }

    if (
      this.disposed ||
      this.webglAddon ||
      this.webglInitializationPending ||
      this.webglLoadAttempted ||
      !this.attachedHost
    ) {
      return;
    }

    const forceWebgl = isWebglForcedByUser();
    const gpuDecision = getWebglGpuFallbackDecision();
    if (forceWebgl) {
      // GPU 判定を上書きした事実と判定材料を、実機で追跡できるよう残す。
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "force-load",
        gpuKnownIssue: gpuDecision.shouldAvoid,
        reason: "forced-by-localstorage",
        renderer: gpuDecision.renderer,
        sessionId: this.sessionId,
      });
    } else if (gpuDecision.shouldAvoid) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "skip-load",
        reason: "gpu-known-issue",
        renderer: gpuDecision.renderer,
        sessionId: this.sessionId,
      });
      this.webglLoadAttempted = true;
      return;
    }

    const host = this.attachedHost;
    this.webglInitializationPending = true;
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      event: "defer-load",
      fontStatus: document.fonts.status,
      layoutFramesToWait: WEBGL_LAYOUT_STABILIZATION_FRAMES,
      sessionId: this.sessionId,
    });
    void this.initializeWebglAfterLayout(host).finally(() => {
      this.webglInitializationPending = false;
      if (
        !this.disposed &&
        !this.webglLoadAttempted &&
        this.attachedHost
      ) {
        this.scheduleWebglInitialization();
      }
    });
  }

  private async initializeWebglAfterLayout(
    host: HTMLElement,
  ): Promise<void> {
    await document.fonts.ready;
    for (
      let frame = 0;
      frame < WEBGL_LAYOUT_STABILIZATION_FRAMES;
      frame += 1
    ) {
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });
    }

    if (
      this.disposed ||
      this.attachedHost !== host ||
      this.terminal.element?.parentElement !== host
    ) {
      return;
    }

    this.webglLoadAttempted = true;
    let webglAddon: WebglAddon | undefined;
    try {
      const { WebglAddon: WebglAddonConstructor } =
        await import("@xterm/addon-webgl");
      if (this.disposed || this.attachedHost!==host || host.closest("[hidden]")) {
        this.webglLoadAttempted=false;
        return;
      }
      webglAddon = new WebglAddonConstructor();
      webglAddon.onContextLoss(() => {
        logRendererDiagnostic(
          DIAGNOSTIC_CATEGORIES.terminalWebgl,
          {
            event: "context-loss",
            sessionId: this.sessionId,
            webglEnabledBeforeLoss: this.webglAddon !== undefined,
          },
        );
        webglAddon?.dispose();
        this.webglAddon = undefined;
      });
      this.terminal.loadAddon(webglAddon);
      this.webglAddon = webglAddon;

      // WebGL が確定済みセル寸法からアトラスを作り直すよう明示し、
      // 既存バッファも直ちに新しい寸法で全行再描画する。
      webglAddon.clearTextureAtlas();
      const refreshEndRow = Math.max(0, this.terminal.rows - 1);
      this.terminal.refresh(0, refreshEndRow);
      // ここでは sizeSettled を立てない。WebGL のロードでセル幅は整数へ
      // 丸められるが（実測 7.616px→7.000px）、それはセル寸法が決まっただけで
      // ウィンドウのレイアウトが決まったことにはならない。実測では WebGL は
      // 0.4 秒で終わる一方、レイアウトが落ち着いたのは 9 秒後で、その間に
      // 85桁×41行 → 92桁×28行 と変わっていた。ここで確定を伝えると、
      // CLI は 85 桁で描いた画面のまま 92 桁の枠へ置かれて崩れる。
      // 確定はサイズが動かなくなったことで判定する
      // （scheduleSizeStableNotification）。
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalWebgl,
        {
          event: "load-addon",
          fontStatus: document.fonts.status,
          fullRefreshRequested: true,
          loadSucceeded: true,
          refreshEndRow,
          sessionId: this.sessionId,
          textureAtlasCleared: true,
          webglEnabled: true,
        },
      );
    } catch (error: unknown) {
      webglAddon?.dispose();
      this.webglAddon = undefined;
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalWebgl,
        {
          errorName: error instanceof Error ? error.name : "unknown",
          event: "load-addon",
          fontStatus: document.fonts.status,
          loadSucceeded: false,
          sessionId: this.sessionId,
          webglEnabled: false,
        },
      );
      // 失敗時もここでは立てない。理由は成功側と同じで、セル寸法が決まった
      // こととレイアウトが決まったことは別だから。下の fit からサイズ安定の
      // 判定が始まり、動かなくなった時点で確定を伝える。
    }

    // 確定サイズを pty へ通知する（保留中のブートストラップを解除させる）。
    if (this.attachedHost) {
      this.fit(this.attachedHost, true);
    }
  }

  /**
   * ペインの横スクロールを常に 0 に戻す。
   *
   * xterm の入力用 textarea は IME 変換窓をカーソル位置へ出すため absolute で
   * 右方向へ大きく張り出しており（実測 left:420px / width:1118px）、ペインの
   * scrollWidth が clientWidth を大きく超える。この textarea にフォーカスが
   * 入るとブラウザが可視化のためペインを横スクロールし（実測 scrollLeft:222）、
   * ペイン全体が左へずれて右端が枠から切れる。これが「右端が突き抜ける」正体。
   * overflow:hidden でもプログラム的スクロールは発生するため、実値で打ち消す。
   */
  private readonly resetPaneScroll = (): void => {
    const pane = this.attachedHost?.closest<HTMLElement>(".terminal-pane");
    if (pane && pane.scrollLeft !== 0) {
      pane.scrollLeft = 0;
    }
  };

  /**
   * IME 変換開始時に、xterm 内部のカーソル位置同期を強制する。
   *
   * xterm.js 6.0.0 には、pty からのデータを複数チャンクで受け取る際に
   * 「カーソル位置が最終位置に達する前に compositionstart が発火する」
   * レース条件があり、変換窓が実際のカーソル位置ではなく直前に描かれた
   * 文字列の末尾へ出てしまう（xtermjs/xterm.js#5734）。Electron + Windows で
   * 再現し、素のターミナルでは起きないため Cockpit 固有の症状に見える。
   *
   * 本家は compositionstart の直前に内部の _syncTextArea() を呼ぶ修正を入れた
   * （PR #5759・マイルストーン 7.0.0）。6.0.0 には未取り込みのため、同等の
   * 同期をここで行う。7.0.0 へ上げたらこの回避策は削除してよい。
   */
  private readonly handleCompositionStart = (): void => {
    this.resetCompositionViewLayout();
    const core = (
      this.terminal as unknown as {
        _core?: { _syncTextArea?: () => void };
      }
    )._core;
    try {
      core?._syncTextArea?.();
    } catch {
      // 内部 API のため将来変わりうる。失敗しても入力自体は継続させる。
    }
  };

  /**
   * IME 変換文字列の自然幅を、表示用要素とは別の nowrap 要素で測る。
   *
   * max-content/fit-content は実際の composition-view には使わない。absolute かつ
   * left のみの要素では shrink-to-fit に戻るためで、ここは明示幅を決めるための
   * 計測専用である。
   */
  private measureCompositionText(view: HTMLElement, text: string): number {
    const document = view.ownerDocument;
    let measure = this.compositionMeasureElement;
    if (!measure || measure.ownerDocument !== document) {
      measure?.remove();
      measure = document.createElement("span");
      measure.setAttribute("aria-hidden", "true");
      measure.style.contain = "layout style paint";
      measure.style.display = "inline-block";
      measure.style.left = "-100000px";
      measure.style.pointerEvents = "none";
      measure.style.position = "fixed";
      measure.style.top = "0";
      measure.style.visibility = "hidden";
      measure.style.whiteSpace = "pre";
      measure.style.width = "max-content";
      document.body.appendChild(measure);
      this.compositionMeasureElement = measure;
    }

    const viewStyle = document.defaultView?.getComputedStyle(view);
    if (viewStyle) {
      measure.style.fontFamily = viewStyle.fontFamily;
      measure.style.fontKerning = viewStyle.fontKerning;
      measure.style.fontSize = viewStyle.fontSize;
      measure.style.fontStretch = viewStyle.fontStretch;
      measure.style.fontStyle = viewStyle.fontStyle;
      measure.style.fontVariantLigatures = viewStyle.fontVariantLigatures;
      measure.style.fontWeight = viewStyle.fontWeight;
      measure.style.letterSpacing = viewStyle.letterSpacing;
    }
    for (const property of ["--composition-circle-width", "--composition-circle-font-size"]) {
      measure.style.setProperty(property, view.style.getPropertyValue(property));
    }
    renderCompositionText(measure, text);

    return Math.max(1, Math.ceil(measure.getBoundingClientRect().width));
  }

  /** このクラスが所有するレイアウト指定だけを次の変換前に外す。 */
  private resetCompositionViewLayout(view?: HTMLElement): void {
    const target =
      view ??
      this.attachedHost?.querySelector<HTMLElement>(".composition-view");
    if (!target) {
      return;
    }

    for (const property of [
      "--composition-line-height",
      "--composition-circle-width",
      "--composition-circle-font-size",
      "height",
      "max-width",
      "text-indent",
      "transform",
      "width",
    ]) {
      if (target.style.getPropertyValue(property)) {
        target.style.removeProperty(property);
      }
    }

    // 背景用に包んだ span を外し、xterm が期待する素のテキストへ戻す。
    const wrapper = target.firstElementChild;
    if (
      wrapper instanceof HTMLElement &&
      wrapper.classList.contains(COMPOSITION_TEXT_CLASS)
    ) {
      target.textContent = wrapper.textContent;
    }
  }

  /**
   * IME 変換窓に、xterm の描画領域を基準にした実幅を与えて折り返す。
   *
   * xterm.js 6.0.0 は absolute の要素へ left/top/1行分の height だけを設定し、
   * right/width は設定しない。そのため max-width だけでは shrink-to-fit のままで、
   * width:fit-content では min-content（日本語1文字幅）まで潰れる。
   *
   * 短文には計測した自然幅を明示し、長文には .xterm-screen の実幅を明示する。
   * 長文時は要素を画面左端へ translate し、最初の行だけ cursorLeft 分 indent する。
   * これにより1行目はカーソルから右端まで、2行目以降は通常の端末と同じ全幅を
   * 使える。下端を超える分だけ上へ移動し、ペイン外のステータス行にも重ねない。
   * textarea の left/top は一切変更せず、IME 候補位置の基準は xterm に任せる。
   */
  /**
   * 変換文字列を span で包み、背景をその span にだけ付ける。
   *
   * xterm 本体は .composition-view 全体へ不透明な黒を敷く。折り返しのために
   * 要素を端末全幅へ広げると、1行目の text-indent より左（＝カーソルより手前に
   * 既に入力済みの文字）まで黒が覆い、確定済みの文字が見えなくなる。
   * 背景を文字の背後だけに限定することでこれを防ぐ。
   *
   * xterm は textContent を書き直すので、既に包んであり内容も同じ場合は何もしない
   * （MutationObserver 経由で呼ばれるため、毎回書き換えるとループになる）。
   */
  private wrapCompositionText(view: HTMLElement, text: string): void {
    const existing = view.firstElementChild;
    if (
      view.childNodes.length === 1 &&
      existing instanceof HTMLElement &&
      existing.classList.contains(COMPOSITION_TEXT_CLASS)
    ) {
      renderCompositionText(existing, text);
      return;
    }

    const span = window.document.createElement("span");
    span.className = COMPOSITION_TEXT_CLASS;
    renderCompositionText(span, text);
    view.replaceChildren(span);
  }

  private readonly layoutCompositionView = (): void => {
    const host = this.attachedHost;
    const view = host?.querySelector<HTMLElement>(".composition-view");
    if (!host || !view) {
      return;
    }
    if (!view.classList.contains("active")) {
      this.resetCompositionViewLayout(view);
      return;
    }

    const text = view.textContent ?? "";
    const screen = host.querySelector<HTMLElement>(".xterm-screen");
    const cursorLeft = Number.parseFloat(view.style.left);
    const cursorTop = Number.parseFloat(view.style.top);
    const cellHeight = Number.parseFloat(view.style.lineHeight);
    const screenBounds = screen?.getBoundingClientRect();
    if (
      !text ||
      !screenBounds ||
      screenBounds.width < 1 ||
      screenBounds.height < 1 ||
      !Number.isFinite(cursorLeft) ||
      !Number.isFinite(cursorTop) ||
      !Number.isFinite(cellHeight) ||
      cellHeight <= 0
    ) {
      return;
    }

    // 背景を「文字の背後だけ」に限定する。
    // xterm 本体は要素全体へ不透明な黒を敷くが、折り返しのため要素を端末全幅まで
    // 広げると、1行目の text-indent より左（＝カーソルより手前にある入力済みの
    // 文字）まで黒く覆い、確定済みの文字が見えなくなる。テキストを span で包み、
    // 背景をその span にだけ付ける（CSS 側で box-decoration-break:clone 指定）。
    const fontSize = Number.parseFloat(window.getComputedStyle(view).fontSize);
    const circleStyles = {
      "--composition-circle-width": `${screenBounds.width / this.terminal.cols * 2}px`,
      "--composition-circle-font-size": `${Math.min(cellHeight, (Number.isFinite(fontSize) ? fontSize : 13) * 1.2)}px`,
    };
    for (const [property, value] of Object.entries(circleStyles)) {
      if (view.style.getPropertyValue(property) !== value) view.style.setProperty(property, value);
    }
    this.wrapCompositionText(view, text);

    // 背景を「1行目だけ透明・2行目以降は不透明」に切り替えるための境界。
    // 1行目はカーソル行なので透かして既入力を見せ、2行目以降は下の会話へ
    // 重なるため塗り潰す（CSS の linear-gradient がこの値を使う）。
    const lineHeightValue = `${cellHeight}px`;
    if (
      view.style.getPropertyValue("--composition-line-height") !==
      lineHeightValue
    ) {
      view.style.setProperty("--composition-line-height", lineHeightValue);
    }

    // clientWidth は整数へ丸まるため、実際の描画幅を超えないよう rect を切り下げる。
    const screenWidth = Math.max(1, Math.floor(screenBounds.width));
    const horizontal = resolveCompositionHorizontalLayout({
      cursorLeftPx: cursorLeft,
      naturalWidthPx: this.measureCompositionText(view, text),
      screenWidthPx: screenWidth,
    });
    const width = `${horizontal.viewWidthPx}px`;
    const textIndent = `${horizontal.textIndentPx}px`;
    if (view.style.maxWidth) {
      view.style.removeProperty("max-width");
    }
    if (view.style.width !== width) {
      view.style.width = width;
    }
    // height は書かない。styles.css が height:auto !important で押さえており、
    // ここから書き戻すと xterm の setTimeout(0) 再帰との往復になる（上記 CSS 参照）。
    if (view.style.textIndent !== textIndent) {
      view.style.textIndent = textIndent;
    }

    const wrappedHeight = Math.max(
      cellHeight,
      view.scrollHeight,
      view.getBoundingClientRect().height,
    );
    const translateY = resolveCompositionTranslateY({
      cellHeightPx: cellHeight,
      cursorTopPx: cursorTop,
      screenHeightPx: screenBounds.height,
      wrappedHeightPx: wrappedHeight,
    });
    const transform = `translate(${horizontal.translateXPx}px, ${translateY}px)`;
    if (view.style.transform !== transform) {
      view.style.transform = transform;
    }

    // xterm の再帰更新は composition-view の全幅を textarea に複写する。表示要素を
    // 左へ広げた分は候補位置に不要なので、従来どおりカーソルから右端までに戻す。
    // left/top は触らないため、OS の候補ウィンドウ基準は変わらない。
    const textarea = this.terminal.textarea;
    const helperWidth = `${horizontal.helperWidthPx}px`;
    if (textarea && textarea.style.width !== helperWidth) {
      textarea.style.width = helperWidth;
    }
  };

  attach(host: HTMLElement): void {
    this.attachedHost = host;
    if (this.compositionObserver === undefined) {
      // .composition-view は変換のたびに表示/更新されるため、属性と内容の
      // 変化を監視して都度レイアウトし直す。同じ監視で DOM レンダラが追加した
      // span だけも拾い、端末ごと・行ごとの MutationObserver は増やさない。
      this.compositionObserver = new window.MutationObserver((records) => {
        // 自分が書いた変更で再び呼ばれないようにする。
        //
        // この監視は style 属性も対象にしている一方、コールバックから呼ぶ
        // layoutCompositionView() は .composition-view の style を書き換える。
        // そのため書き込みが次の Mutation を生み、呼び出しが連鎖していた。
        //
        // 実測（IME で「あ」を10文字ぶん変換）: composition-view の属性変更が
        // 221 回、getBoundingClientRect が 624 回。1文字あたり約22回の
        // 書き換えと約62回のレイアウト読み取りが起きており、これが日本語入力中の
        // ちらつきとして見えていた。
        if (this.suppressCompositionObserver) {
          return;
        }
        this.suppressCompositionObserver = true;
        try {
          this.layoutCompositionView();
          this.decorateAddedEmojiSpans(records);
        } finally {
          // 自分の書き込みが記録されたキューを捨ててから監視を戻す。
          this.compositionObserver?.takeRecords();
          this.suppressCompositionObserver = false;
        }
      });
    }
    if (this.paneScrollHost !== host) {
      this.paneScrollHost
        ?.closest<HTMLElement>(".terminal-pane")
        ?.removeEventListener("scroll", this.resetPaneScroll);
      host
        .closest<HTMLElement>(".terminal-pane")
        ?.addEventListener("scroll", this.resetPaneScroll);
      this.paneScrollHost = host;
    }
    this.diagnosticKeydownHost = rebindCaptureKeydown(
      this.diagnosticKeydownHost,
      host,
      this.handleDiagnosticKeydown,
    ) as HTMLElement;

    // Enter 系は host（祖先要素）の capture に張る。textarea へ張ると、
    // xterm が open() 内で先に登録した capture リスナのほうが先に走り
    // （同一 target・同一フェーズでは登録順）、Shift を無視して CR を
    // 送られてしまう。祖先の capture なら xterm より確実に先を取れる。
    //
    // ここは open 済みかどうかに関わらず、attach のたびに現在の host へ
    // 張り替える。host は React が作り直す（タブ切替・ペイン分割で別の
    // div になる）ため、open 時の 1 回だけ登録すると、リスナは捨てられた
    // 旧 host に残り、以後 Shift+Enter が二度と拾えなくなる。
    // 実測: 39,585 件の keydown すべてで handleLineFeedKey が未発火。
    // 同じ host に張っている handleDiagnosticKeydown（毎回張り替え）だけが
    // 発火していたことが、host が差し替わっている証拠だった。
    this.lineFeedHost = rebindCaptureKeydown(
      this.lineFeedHost,
      host,
      this.handleLineFeedKey,
    ) as HTMLElement;

    // xtermのtextarea captureより前でCtrl+Vを止める。同じtextareaに
    // 後から登録すると、先に0x16がCLIへ届き、画像の二重貼り付けや
    // コマンドの前に不要なキーが入る。host変更時も必ず張り替える。
    if (this.pasteHost !== host) {
      this.pasteHost?.removeEventListener("paste", this.handleNativePaste, true);
      this.pasteHost?.removeEventListener("copy", this.handleNativeCopy, true);
      this.pasteHost?.removeEventListener("contextmenu", this.handleContextMenu, true);
      host.addEventListener("paste", this.handleNativePaste, true);
      host.addEventListener("copy", this.handleNativeCopy, true);
      host.addEventListener("contextmenu", this.handleContextMenu, true);
    }
    this.pasteHost = rebindCaptureKeydown(
      this.pasteHost,
      host,
      this.handlePasteKey,
    ) as HTMLElement;

    if (!this.opened) {
      host.replaceChildren();
      this.terminal.open(host);
      this.disposeCircledNumberCanvas = synchronizeCircledNumberCanvas();
      this.terminal.registerCharacterJoiner(getCircledNumberJoinRanges);
      this.disposeStyledCircledNumbers = joinStyledCircledNumbers(this.terminal);
      this.linkMouse.attach(this.terminal);
      this.disposeCompositionSync = synchronizeCompositionPosition(this.terminal);
      this.circledInput = synchronizeCircledInput(this.terminal, () => this.command);
      this.disposeCompositionInput = synchronizeCompositionInput(this.terminal, (fields) => {
        logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalComposition, {
          ...fields, sessionId: this.sessionId,
        });
      });
      this.opened = true;
      this.observeFontReadiness();
      const textarea = this.terminal.textarea;
      // フォーカス時のブラウザ自動スクロールを打ち消す（右端が切れる原因）。
      textarea?.addEventListener("focus", this.resetPaneScroll);
      // IME 変換のたびに基準値を取り直す（変換開始位置は毎回変わる）。
      // capture フェーズで登録する。xterm 内部の compositionstart ハンドラが
      // isComposing を立てる前に同期しないと、_syncTextArea が即 return する。
      textarea?.addEventListener(
        "compositionstart",
        this.handleCompositionStart,
        true,
      );
      // IME 変換表示が枠を突き抜けないよう、表示・更新のたびに位置を補正する。
      const xtermElement = this.terminal.element;
      if (xtermElement && this.compositionObserver) {
        this.compositionObserver.observe(xtermElement, {
          attributeFilter: ["class", "style"],
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
      }
      logRendererDiagnostic(
        DIAGNOSTIC_CATEGORIES.terminalKeydownListener,
        {
          diagnosticHostObserverRegistered:
            this.diagnosticKeydownHost === host,
          // textarea の有無ではなく、実際に張った host を見る。
          // 以前は textarea !== undefined を報告していたため、リスナが
          // 旧 host に取り残されていても "registered: true" と出ていた。
          lineFeedHandlerRegistered: this.lineFeedHost === host,
          pasteHandlerRegistered: this.pasteHost === host,
          sessionId: this.sessionId,
          textareaAvailable: textarea !== undefined,
        },
      );
    } else if (
      this.terminal.element &&
      this.terminal.element.parentElement !== host
    ) {
      // host は React に再利用されるため、append だと以前のセッションの
      // xterm 要素が残る。常に1 host = 1 terminal に保つ。
      host.replaceChildren(this.terminal.element);
    }

    this.scheduleWebglInitialization();
    this.fit(host);
    // フォーカスが入った直後にブラウザが横スクロールさせるため、ここでも打ち消す。
    this.resetPaneScroll();
  }

  detach(host: HTMLElement): void {
    if (this.paneScrollHost === host) {
      host
        .closest<HTMLElement>(".terminal-pane")
        ?.removeEventListener("scroll", this.resetPaneScroll);
      this.paneScrollHost = undefined;
    }
    if (this.attachedHost === host) {
      this.attachedHost = undefined;
    }
    if (this.diagnosticKeydownHost === host) {
      host.removeEventListener(
        "keydown",
        this.handleDiagnosticKeydown,
        true,
      );
      this.diagnosticKeydownHost = undefined;
    }
    if (this.lineFeedHost === host) {
      host.removeEventListener("keydown", this.handleLineFeedKey, true);
      this.lineFeedHost = undefined;
    }
    if (this.pasteHost === host) {
      host.removeEventListener("paste", this.handleNativePaste, true);
      host.removeEventListener("copy", this.handleNativeCopy, true);
      host.removeEventListener("contextmenu", this.handleContextMenu, true);
      host.removeEventListener("keydown", this.handlePasteKey, true);
      this.pasteHost = undefined;
    }
    if (this.terminal.element?.parentElement === host) {
      this.terminal.element.remove();
    }
  }

  fit(host: HTMLElement, forceResize = false): boolean {
    const hostWidthPx = host.clientWidth;
    const hostHeightPx = host.clientHeight;
    if (!this.opened || hostWidthPx < 10 || hostHeightPx < 10) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalFit, {
        actualCols: this.terminal.cols,
        actualRows: this.terminal.rows,
        charHeightPx: "unavailable",
        charWidthPx: "unavailable",
        expectedColsFromHost: "unavailable",
        fitExecuted: false,
        forceResize,
        hostHeightPx,
        hostWidthPx,
        proposedCols: "unavailable",
        proposedRows: "unavailable",
        resizeSessionInvoked: false,
        sessionId: this.sessionId,
        skippedReason: !this.opened
          ? "terminal-not-opened"
          : "host-too-small",
      });
      return false;
    }

    let proposal: { cols: number; rows: number } | undefined;
    let proposalErrorName: string | null = null;
    try {
      proposal = this.fitAddon.proposeDimensions();
    } catch (error: unknown) {
      proposalErrorName = error instanceof Error ? error.name : "unknown";
    }

    this.fitAddon.fit();
    // A renderer switch can update cell height synchronously inside resize.
    // Fit again against those final metrics before reporting the PTY size;
    // otherwise the bottom composer may fall outside the visible host.
    for (let pass = 0; pass < 2; pass++) {
      const measured = this.fitAddon.proposeDimensions();
      if (!measured || measured.cols === this.terminal.cols && measured.rows === this.terminal.rows) break;
      this.fitAddon.fit();
    }
    const nextSize = {
      cols: this.terminal.cols,
      rows: this.terminal.rows,
    };
    const resizeSessionInvoked = shouldSendTerminalResize({
      fontsReady: this.fontsReady,
      force: forceResize,
      next: nextSize,
      previous: this.lastReportedSize,
    });
    const cell = this.measureCharacterCell();
    if (typeof cell.charWidthPx === "number") {
      this.updateEmojiCellWidth(cell.charWidthPx);
    }
    const expectedColsFromHost =
      typeof cell.charWidthPx === "number"
        ? Math.floor(hostWidthPx / cell.charWidthPx)
        : "unavailable";
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalFit, {
      actualCols: nextSize.cols,
      actualRows: nextSize.rows,
      charHeightPx: cell.charHeightPx,
      charMeasurementSource: cell.source,
      charWidthPx: cell.charWidthPx,
      expectedColsFromHost,
      fitExecuted: true,
      fontsReady: this.fontsReady,
      forceResize,
      hostHeightPx,
      hostWidthPx,
      proposalErrorName,
      proposedCols: proposal?.cols ?? "unavailable",
      proposedRows: proposal?.rows ?? "unavailable",
      resizeSessionInvoked,
      sessionId: this.sessionId,
      ...(!this.fontsReady
        ? { skippedReason: "fonts-not-ready" }
        : {}),
      terminalElementHeightPx:
        this.terminal.element?.clientHeight ?? "unavailable",
      terminalElementWidthPx:
        this.terminal.element?.clientWidth ?? "unavailable",
      webglEnabled: this.webglAddon !== undefined,
    });
    if (resizeSessionInvoked) {
      cockpitApi.resizeSession({
        ...nextSize,
        sessionId: this.sessionId,
        sizeSettled: this.sizeSettled,
      });
      this.lastReportedSize = nextSize;
    }
    // 確定判定は「送ったかどうか」ではなく fit が走るたびに仕掛け直す。
    // 送信は寸法が変わったときだけなので、そこに紐づけると
    // 「最初の寸法のまま動かなかった」場合に確定がいつまでも伝わらない。
    if (!this.sizeSettled) {
      this.scheduleSizeStableNotification(nextSize);
    }
    // 変換中のリサイズでは折返し幅と上方向の退避量も同じフレームで更新する。
    this.layoutCompositionView();
    return true;
  }

  /**
   * サイズが動かなくなったことを検知して pty へ「確定」を伝える。
   *
   * 以前は WebGL のロード完了をもって確定としていたが、それは
   * レイアウトの確定とは別物だった。実測では WebGL は 0.4 秒で終わる一方、
   * ウィンドウのレイアウトが落ち着いたのは 9 秒後で、その間に
   * 85桁×41行 → 92桁×28行 と変わっていた。CLI は 85 桁で画面を描いた後に
   * 92 桁の枠へ置かれるため、起動直後からレイアウトが崩れていた。
   *
   * 全画面 TUI は pty の resize を受けても自発的には描き直さない。
   * 幅が変わった後に描き直させる確実な手段は端末への Ctrl+L だが、
   * それは「入力」であり画面クリアとして解釈されるため使えない
   * （実際に「勝手に clear が打たれる」として現れた）。
   * したがって、そもそも起動後に幅を変えないことが要になる。
   */
  private scheduleSizeStableNotification(size: {
    cols: number;
    rows: number;
  }): void {
    if (this.sizeStableTimer !== undefined) {
      window.clearTimeout(this.sizeStableTimer);
    }
    this.sizeStableTimer = window.setTimeout(() => {
      this.sizeStableTimer = undefined;
      // この間にさらにリサイズが来ていれば、タイマーは張り直されている。
      // ここへ来たということは、この寸法で落ち着いたということ。
      if (this.disposed || !this.attachedHost) {
        return;
      }
      this.sizeSettled = true;
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalFit, {
        cols: size.cols,
        event: "size-stable",
        rows: size.rows,
        sessionId: this.sessionId,
      });
      cockpitApi.resizeSession({
        ...size,
        sessionId: this.sessionId,
        sizeSettled: true,
      });
    }, SIZE_STABLE_DELAY_MS);
  }

  focus(): void {
    this.terminal.focus();
  }

  /** Explicit alternative to Ctrl+C in copy mode. The CLI owns cancellation. */
  cancelInput(): void {
    this.pendingImeEnterSuppression = false;
    this.edited = false;
    cockpitApi.writeSession({ data: "\x03", sessionId: this.sessionId });
    this.focus();
  }

  get lastOutput() { return this.lastOutputAfterBootstrapAt; }
  private lastPreview?:{path:string;at:number};
  private previewFile(path:string,firstClick=false,attachment=false){
    // xterm link activation and the DOM double-click can describe one gesture.
    // A new first click always starts a new request, even on the same name.
    const at=Date.now();
    if(!firstClick && this.lastPreview?.path===path && at-this.lastPreview.at<500) return;
    this.lastPreview=firstClick?{path,at}:undefined;
    window.dispatchEvent(new window.CustomEvent("cockpit-preview-file",{detail:{sessionId:this.sessionId,path,attachment}}));
  }

  // Read only a bounded portion of the visible buffer, never the scrollback log.
  private screenText(row?:number,column?:number){
    const buffer=this.terminal.buffer.active;
    const first=Math.max(0,(row??this.terminal.rows)-(row===undefined?100:10));
    const last=row===undefined?this.terminal.rows:Math.min(this.terminal.rows,row+11);
    let text="",hit=-1,rowStart=0,rowEnd=0;
    for(let y=first;y<last;y++){
      const line=buffer.getLine(buffer.viewportY+y);
      if(!line) break;
      if(y>first && !line.isWrapped) text+="\n";
      const content=line.translateToString(true);
      if(y===row){ rowStart=text.length; rowEnd=rowStart+content.length; }
      if(y===row && column!==undefined){
        const x=line.getCell(column)?.getWidth()===0?column-1:column;
        const offset=x<=0?0:line.translateToString(false,0,x).length;
        if(offset<content.length && content[offset].trim()) hit=text.length+offset;
      }
      text+=content;
    }
    return {text,hit,rowStart,rowEnd};
  }

  private documentAt(event:globalThis.MouseEvent){
    const rect=this.attachedHost?.querySelector(".xterm-screen")?.getBoundingClientRect();
    if(!rect?.width || !rect.height) return;
    const x=Math.floor((event.clientX-rect.left)*this.terminal.cols/rect.width);
    const y=Math.floor((event.clientY-rect.top)*this.terminal.rows/rect.height);
    if(x<0 || y<0 || x>=this.terminal.cols || y>=this.terminal.rows) return;
    const {text,hit}=this.screenText(y,x);
    if(hit<0) return;
    return screenDocuments(text).find(link=>hit>=link.start && hit<link.end);
  }

  openDocumentAt(event:globalThis.MouseEvent){
    if(!cockpitApi.preview || this.disposed || event.button!==0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const found=this.documentAt(event);
    if(found) this.previewFile(found.path,false,found.attachment);
    this.lastPreview=undefined;
  }

  diagnose(){
    const {text}=this.screenText();
    const warnings:string[]=[];
    if(/(?:mcp.{0,100}(?:failed|error|timeout|unavailable|timed out)|failed to (?:start|connect).{0,40}mcp)/iu.test(text))
      warnings.push(t("MCPの起動・接続警告があります。対象ツールの認証と起動状態を確認してください。"));
    if(/stream disconnected|reconnecting\.\.\.|connection (?:reset|refused)|network error|websocket.{0,40}failed/iu.test(text))
      warnings.push(t("再接続の表示があります。処理の重複を避けるため再送前に応答を確認してください。"));
    if(/rate limit exceeded|usage limit|too many requests/iu.test(text))
      warnings.push(t("利用上限の表示があります。再開可能な時刻を確認してください。"));
    return warnings;
  }

  visibleDocuments(){
    const {text}=this.screenText();
    const documents=new Map<string,string|undefined>();
    const attachments=new Set<string>();
    for(const {path,title,attachment} of screenDocuments(text)){
      if(attachment) attachments.add(path);
      if(!isPreviewContextFile(path)) documents.set(path,title??documents.get(path));
    }
    return [...documents].slice(-12).map(([path,title])=>({path,title,attachment:attachments.has(path)}));
  }

  private customFontSize = false;
  get fontSize(){return this.terminal.options.fontSize ?? terminalRegistry.defaultFontSize;}
  applyDefaultFontSize() {
    if (!this.customFontSize) this.setFontSize(terminalRegistry.defaultFontSize);
  }
  setFontSize(value:number){
    if(this.disposed || value<10 || value>24 || !Number.isInteger(value)) return;
    this.customFontSize = value !== terminalRegistry.defaultFontSize;
    if (this.fontSize === value) return;
    this.terminal.options.fontSize=value;
    if(this.attachedHost && this.attachedHost.clientWidth) this.fit(this.attachedHost,true);
  }
  get hasDraft(): boolean { return this.edited; }

  readyForDraft(): boolean {
    if (!this.lastOutputAfterBootstrapAt || this.edited || this.disposed ||
        !this.terminal.modes.bracketedPasteMode || Date.now()-this.lastOutputAfterBootstrapAt < 800) return false;
    const buffer = this.terminal.buffer.active;
    const lines = Array.from({length:Math.min(24,this.terminal.rows)},(_,i)=>
      buffer.getLine(buffer.baseY+this.terminal.rows-1-i)?.translateToString(true).slice(0,500) ?? "");
    if (lines.some(line=>/esc to interrupt|allow once|yes, proceed|resume a previous|trust this|do you want to|accept edits\?/iu.test(line))) return false;
    const prompt = lines.findIndex(line=>/^\s*[❯›](?:\s|$)/u.test(line));
    return prompt>=0 && prompt<10 && isCliInitialPromptReady(this.command,lines);
  }

  pasteDraft(text:string): boolean {
    if (this.disposed || this.edited || !text.trim() || /[\p{Cc}]/u.test(text.replace(/\n/gu, ""))) return false;
    if (text.includes("\n") && !this.terminal.modes.bracketedPasteMode) return false;
    this.terminal.paste(text);
    return true;
  }

  setCommand(command: string): void {
    this.command = command;
    this.circledInput?.refresh();
  }

  setVisible(visible: boolean): void {
    if (this.terminal.element) {
      this.terminal.element.style.visibility = visible ? "" : "hidden";
    }
  }

  search(query: string, direction: "next" | "previous" = "next"): boolean {
    if (!query) {
      return false;
    }

    return direction === "next"
      ? this.searchAddon.findNext(query)
      : this.searchAddon.findPrevious(query);
  }

  write(data: string, bootstrapWritten = false): void {
    this.lastOutputAfterBootstrapAt = bootstrapWritten ? Date.now() : undefined;
    this.terminal.write(data);
  }

  /**
   * 起動コマンド送信後の出力が一定時間止まるまで待つ。
   *
   * Codex は静かな読み込み画面と入力待ちを区別し、現在画面の入力欄と
   * 待機表示も確認する。他の CLI は従来の出力停止の判定を維持する。
   * 起動に失敗した場合に待ち続けないよう、上限で false を返す。
   */
  waitForOutputToSettle({
    quietMs,
    timeoutMs,
  }: {
    quietMs: number;
    timeoutMs: number;
  }): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    return new Promise<boolean>((resolve) => {
      const check = (): void => {
        if (this.disposed) {
          resolve(false);
          return;
        }
        // 一度も出力が来ていないなら、まだ起動していないとみなして待つ。
        const since =
          this.lastOutputAfterBootstrapAt === undefined
            ? 0
            : Date.now() - this.lastOutputAfterBootstrapAt;
        const buffer = this.terminal.buffer.active;
        const count = Math.min(this.terminal.rows, 200);
        const lines = Array.from({ length: count }, (_, row) =>
          buffer.getLine(buffer.baseY + this.terminal.rows - count + row)?.translateToString(true).slice(0, 1024) ?? "");
        if (this.lastOutputAfterBootstrapAt !== undefined && since >= quietMs && isCliInitialPromptReady(this.command, lines)) {
          resolve(true);
          return;
        }
        if (Date.now() >= deadline) {
          resolve(false);
          return;
        }
        window.setTimeout(check, Math.min(quietMs, 200));
      };

      check();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.linkMouse.dispose();
    this.circledInput?.dispose();
    this.circledInput = undefined;
    this.disposeCompositionSync?.();
    this.disposeCompositionSync = undefined;
    this.disposeStyledCircledNumbers?.();
    this.disposeStyledCircledNumbers = undefined;
    this.disposeCircledNumberCanvas?.();
    this.disposeCircledNumberCanvas = undefined;
    this.disposeCompositionInput?.();
    this.disposeCompositionInput = undefined;
    if (this.sizeStableTimer !== undefined) {
      window.clearTimeout(this.sizeStableTimer);
      this.sizeStableTimer = undefined;
    }
    this.compositionObserver?.disconnect();
    this.compositionObserver = undefined;
    this.compositionMeasureElement?.remove();
    this.compositionMeasureElement = undefined;
    this.terminal.textarea?.removeEventListener(
      "compositionstart",
      this.handleCompositionStart,
      true,
    );
    this.attachedHost = undefined;
    this.diagnosticKeydownHost?.removeEventListener(
      "keydown",
      this.handleDiagnosticKeydown,
      true,
    );
    this.diagnosticKeydownHost = undefined;
    this.pasteHost?.removeEventListener(
      "keydown",
      this.handlePasteKey,
      true,
    );
    this.pasteHost?.removeEventListener("paste", this.handleNativePaste, true);
    this.pasteHost?.removeEventListener("copy", this.handleNativeCopy, true);
    this.pasteHost?.removeEventListener("contextmenu", this.handleContextMenu, true);
    this.pasteHost = undefined;
    // Enter 系は host（祖先）の capture に張っているので、そちらから外す。
    this.lineFeedHost?.removeEventListener(
      "keydown",
      this.handleLineFeedKey,
      true,
    );
    this.lineFeedHost = undefined;
    this.terminal.element?.remove();
    window.clearTimeout(this.releaseGpu);
    this.webglAddon?.dispose();
    this.terminal.dispose();
  }

  /**
   * グリフのテクスチャアトラスを作り直し、全行を描き直す。
   *
   * WebGL レンダラは「どの解像度で焼いたグリフか」を保持したアトラスから
   * 文字を貼るため、アトラスを焼いた後に条件が変わると、既に焼かれた
   * グリフが実際の描画条件と噛み合わなくなる。噛み合わなくなったグリフは
   * 欠けたり出なくなったりする（＝打った文字が画面に出ない）。
   *
   * アトラスが陳腐化する主な条件:
   *  - デバイスピクセル比の変化（別 DPI のモニターへウィンドウを移動、
   *    表示スケールの変更、サブモニターでの全画面化）
   *  - 日本語のように種類の多いグリフを長時間扱ってアトラスが詰まる場合
   *
   * どちらもウィンドウを動かす／サイズを変えるとアトラスが作り直されて
   * 直るため、「動かしたら直った」という形で現れる。ここを明示的に
   * 呼べるようにして、発生時に手動でも自動でも回復させる。
   */
  redraw(): void {
    if (!this.attachedHost?.isConnected || this.attachedHost.closest("[hidden]")) return;
    const redrawAt = window.performance.now();
    const secondsSincePreviousRedraw =
      this.lastRedrawAt === undefined
        ? null
        : Math.round(redrawAt - this.lastRedrawAt) / 1_000;
    this.lastRedrawAt = redrawAt;
    this.webglAddon?.clearTextureAtlas();
    this.terminal.refresh(0, Math.max(0, this.terminal.rows - 1));
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      devicePixelRatio: window.devicePixelRatio,
      event: "redraw",
      secondsSincePreviousRedraw,
      sessionId: this.sessionId,
      textureAtlasCleared: this.webglAddon !== undefined,
    });
  }
}

class TerminalRegistry {
  private readonly controllers = new Map<string, TerminalController>();

  private devicePixelRatioQuery: globalThis.MediaQueryList | undefined;

  /**
   * Enter と Shift+Enter の割り当て。
   *
   * 設定は画面から切り替えられるため、ペインごとに写しを持たず、押された
   * 瞬間にここを読む。写しにすると、設定を変えたあと既存のペインだけ古い
   * 割り当てのまま残る。
   */
  private enterRole: TerminalEnterRole = "submit";
  defaultFontSize = 13;
  setDefaultFontSize(value: number) {
    if (value === this.defaultFontSize || !Number.isInteger(value) || value < 10 || value > 24) return;
    this.defaultFontSize = value;
    for (const controller of this.controllers.values()) controller.applyDefaultFontSize();
  }
  historyLimit = 10_000;
  setShortHistory(short: boolean): void {
    this.historyLimit = short ? 2000 : 10_000;
    for (const controller of this.controllers.values()) controller.setHistoryLimit(this.historyLimit);
  }
  private ctrlCCopies = false;
  private readonly inputErrorListeners = new Set<(message: string) => void>();

  /** 追い打ちの再描画タイマー（連続要求では最後の 1 回だけ残す）。 */
  private followUpRedrawTimer: number | undefined;

  /** 直近に redrawAll が要求された時刻。予防再描画の無駄打ちを防ぐ。 */
  private lastRedrawAt: number | undefined;

  /** ペインがある間だけ張る予防再描画タイマー。 */
  private preventiveRedrawTimer: number | undefined;

  constructor() {
    // 自動判定が入る前の手動フラグが残っていると、判定を上書きして
    // 不要に WebGL を切ったままにしてしまう。起動時に一度だけ掃除する。
    clearLegacyWebglDisableFlag();
    this.watchDevicePixelRatio();
  }

  /** 押された瞬間の割り当てを返す。コントローラから参照する。 */
  getEnterRole(): TerminalEnterRole {
    return this.enterRole;
  }

  /** 設定が変わったら呼ぶ。開いているペインにも即座に効く。 */
  setEnterRole(role: TerminalEnterRole): void {
    this.enterRole = role;
  }

  getCtrlCCopies(): boolean {
    return this.ctrlCCopies;
  }

  setCtrlCCopies(enabled: boolean): void {
    this.ctrlCCopies = enabled;
  }

  onInputError(listener: (message: string) => void): () => void {
    this.inputErrorListeners.add(listener);
    return () => { this.inputErrorListeners.delete(listener); };
  }

  reportInputError(message: string): void {
    for (const listener of this.inputErrorListeners) listener(message);
  }

  /**
   * デバイスピクセル比の変化を監視し、全ペインのアトラスを作り直す。
   *
   * 別 DPI のモニターへウィンドウを移した時、Windows の表示スケールを
   * 変えた時、サブモニターで全画面にした時に比率が変わる。xterm の WebGL
   * レンダラはこの変化を自力では検知しないため、焼き済みのグリフが
   * 噛み合わなくなり文字が出なくなることがある。
   *
   * resize イベントでは拾えない（モニター間の移動ではウィンドウサイズが
   * 変わらないことがある）ため、比率そのものを見張る。matchMedia は
   * 現在の比率にしか反応しないので、発火のたびに次の比率で貼り直す。
   */
  private watchDevicePixelRatio(): void {
    if (typeof window.matchMedia !== "function") {
      return;
    }

    const ratio = window.devicePixelRatio;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    this.devicePixelRatioQuery?.removeEventListener(
      "change",
      this.handleDevicePixelRatioChange,
    );
    query.addEventListener("change", this.handleDevicePixelRatioChange, {
      once: true,
    });
    this.devicePixelRatioQuery = query;
  }

  private readonly handleDevicePixelRatioChange = (): void => {
    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      devicePixelRatio: window.devicePixelRatio,
      event: "device-pixel-ratio-change",
      paneCount: this.controllers.size,
    });
    this.redrawAll();
    // 次の比率を見張り直す。
    this.watchDevicePixelRatio();
  };

  private readonly handleVisibilityChange = (): void => {
    if (
      document.visibilityState !== "visible" ||
      this.controllers.size === 0
    ) {
      return;
    }

    if (isPreventiveRedrawDisabledByUser()) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "preventive-redraw-skipped",
        paneCount: this.controllers.size,
        reason: "disabled-by-user",
        trigger: "visibility-restored",
      });
      return;
    }

    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      event: "preventive-redraw",
      paneCount: this.controllers.size,
      reason: "visibility-restored",
    });
    // 復帰直後はアトラスが最も怪しい局面なので、直前の再描画から
    // 60 秒未満でも必ず作り直す。定期実行の無駄打ちガードは適用しない。
    this.redrawAll();
  };

  private runPreventiveRedraw(): void {
    const lastRedrawAgoMs =
      this.lastRedrawAt === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, window.performance.now() - this.lastRedrawAt);
    const paneCount = this.controllers.size;

    if (isPreventiveRedrawDisabledByUser()) {
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "preventive-redraw-skipped",
        paneCount,
        reason: "disabled-by-user",
        trigger: "interval",
      });
      return;
    }

    const isHidden = document.visibilityState === "hidden";
    if (
      !shouldRunPreventiveRedraw({
        isHidden,
        lastRedrawAgoMs,
        minGapMs: PREVENTIVE_REDRAW_MIN_GAP_MS,
        paneCount,
      })
    ) {
      const reason =
        paneCount === 0
          ? "no-panes"
          : isHidden
            ? "document-hidden"
            : "minimum-gap";
      logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
        event: "preventive-redraw-skipped",
        lastRedrawAgoMs: Number.isFinite(lastRedrawAgoMs)
          ? Math.round(lastRedrawAgoMs)
          : null,
        paneCount,
        reason,
        trigger: "interval",
      });
      return;
    }

    logRendererDiagnostic(DIAGNOSTIC_CATEGORIES.terminalWebgl, {
      event: "preventive-redraw",
      paneCount,
      reason: "interval",
    });
    this.redrawAll();
  }

  private schedulePreventiveRedraw(): void {
    if (
      this.controllers.size === 0 ||
      this.preventiveRedrawTimer !== undefined
    ) {
      return;
    }

    this.preventiveRedrawTimer = window.setTimeout(() => {
      this.preventiveRedrawTimer = undefined;
      this.runPreventiveRedraw();
      this.schedulePreventiveRedraw();
    }, PREVENTIVE_REDRAW_INTERVAL_MS);
  }

  private startPreventiveRedraw(): void {
    document.addEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    this.schedulePreventiveRedraw();
  }

  private stopPreventiveRedraw(): void {
    if (this.preventiveRedrawTimer !== undefined) {
      window.clearTimeout(this.preventiveRedrawTimer);
      this.preventiveRedrawTimer = undefined;
    }
    document.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
  }

  /**
   * 全ペインを描き直す。表示が壊れた時の回復手段。
   *
   * 一度では直らないことがある。実測でも、利用者が Ctrl+Shift+R を
   * 押しても直らず 2〜3 回連打していた記録が残っている
   * （01:54:48/49/50、08:48:43/46）。作り直したアトラスが、描画基盤が
   * まだ落ち着いていない段階では再び失効するためと見ている。
   *
   * そこで少し間を置いてもう一度描き直す。CLI へは何も送らないので、
   * 余分に実行しても副作用はない。
   */
  redrawAll(): void {
    this.lastRedrawAt = window.performance.now();
    this.redrawAllOnce();

    if (this.followUpRedrawTimer !== undefined) {
      window.clearTimeout(this.followUpRedrawTimer);
    }
    this.followUpRedrawTimer = window.setTimeout(() => {
      this.followUpRedrawTimer = undefined;
      this.redrawAllOnce();
    }, FOLLOW_UP_REDRAW_DELAY_MS);
  }

  private redrawAllOnce(): void {
    for (const controller of this.controllers.values()) {
      controller.redraw();
    }
  }

  visibleDocuments(id:string){return this.controllers.get(id)?.visibleDocuments()??[];}
  inputPending(id:string) { return this.controllers.get(id)?.hasDraft ?? false; }
  diagnose(id:string) { return this.controllers.get(id)?.diagnose() ?? []; }
  lastOutput(id:string) { return this.controllers.get(id)?.lastOutput; }

  ensure(sessionId: string, command?: string): TerminalController {
    const existing = this.controllers.get(sessionId);
    if (existing) {
      // 復元されたセッションは最初の ensure で command を持たないことがある。
      // 後から分かった時点で反映する（改行シーケンスの判定に使う）。
      if (command !== undefined) {
        existing.setCommand(command);
      }
      return existing;
    }

    const controller = new TerminalController(sessionId);
    if (command !== undefined) {
      controller.setCommand(command);
    }
    this.controllers.set(sessionId, controller);
    if (this.controllers.size === 1) {
      this.startPreventiveRedraw();
    }
    return controller;
  }

  remove(sessionId: string): void {
    this.controllers.get(sessionId)?.dispose();
    this.controllers.delete(sessionId);
    if (this.controllers.size === 0) {
      this.stopPreventiveRedraw();
    }
  }

  setVisible(sessionId: string, visible: boolean): void {
    this.controllers.get(sessionId)?.setVisible(visible);
  }

  write(sessionId: string, data: string, bootstrapWritten = false): void {
    this.ensure(sessionId).write(data, bootstrapWritten);
  }

  waitForOutputToSettle(
    sessionId: string,
    options: { quietMs: number; timeoutMs: number },
  ): Promise<boolean> {
    return this.ensure(sessionId).waitForOutputToSettle(options);
  }

  searchAll(query: string): SearchMatch[] {
    const matches: SearchMatch[] = [];
    for (const [sessionId, controller] of this.controllers) {
      if (controller.search(query)) {
        matches.push({ sessionId });
      }
    }
    return matches;
  }

  searchIn(
    sessionId: string,
    query: string,
    direction: "next" | "previous",
  ): boolean {
    return this.controllers.get(sessionId)?.search(query, direction) ?? false;
  }
}

export const terminalRegistry = new TerminalRegistry();
export type { TerminalController };

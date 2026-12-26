import { existsSync, statSync } from "node:fs";

import * as pty from "node-pty";

import {
  describeDiagnosticPayload,
  DIAGNOSTIC_CATEGORIES,
  ExtendedKeyModeSequenceDetector,
  summarizeDiagnosticInput,
  TRACE_TERMINAL_INPUT,
} from "../shared/diagnostics";

import { createBootstrapCommand, isCodexRemoteControlEnabled } from "./cli-bootstrap";
import { CliActivityBridge } from "./cli-activity-bridge";
import { CodexConversationProxy } from "./codex-conversation-proxy";
import { reportedEdits } from "../shared/desk";
import { StatusDetector, stripTerminalSequences } from "./status-detector";
import { getShellLaunch, googlePath } from "./shell-launch";
import { windowsManagedShellArgs, WindowsSessionJobs } from "./windows-session-job";
import { t } from "../shared/i18n";
import { getCliKind, getRestoredCliCommand, isGoogle } from "../shared/cli-launch";
import { providerConversationIdSchema } from "../shared/provider-conversation";

import type { ProviderConversation } from "../shared/provider-conversation";

import type {
  PtyDataEvent,
  PtyStatusEvent,
  SessionState,
  SpawnSessionRequest,
} from "../shared/types";

interface ManagedPty {
  cwd: string;
  stopping?: boolean;
  bootstrapWritten?: boolean;
  activity?: CliActivityBridge;
  codexProxy?: CodexConversationProxy;
  conversation?: ProviderConversation | null;
  status: SessionState["status"];
  detector: StatusDetector;
  process: pty.IPty;
  /**
   * ブートストラップ（シェル初期化 + claude 等の起動）を保留している間だけ入る。
   * 起動直後の ConPTY は resize を例外なしで黙って捨てるため、この間に来た
   * サイズは pty へ流さず、確定値としてここに退避しておく。
   */
  pendingBootstrap?: {
    command: string;
    /** 確定通知が来ないまま固まらないための上限タイマー。 */
    timeoutTimer: ReturnType<typeof setTimeout>;
  };
  /** リサイズ後の再描画を1回にまとめるタイマー。 */
  redrawTimer?: ReturnType<typeof setTimeout>;
  /** 保留中に renderer から届いた最新サイズ。 */
  pendingSize?: {
    cols: number;
    rows: number;
  };
}

/**
 * renderer 側は起動直後に DOM 実測のセル幅で一度 fit し、その後 WebGL の
 * ロードでセル幅が整数へ丸められて再 fit する（実測 7.616px→7.000px、
 * 159列→173列）。この確定を待たずに claude を起動すると、claude は
 * 誤った桁数で初回描画してしまい、以後入力があるまで再描画されないため
 * 右端が枠からはみ出して見える。
 *
 * 最初に届くサイズ（159列）は確定値ではないため、renderer が
 * sizeSettled=true を付けて送ってくるまで待つ。通知が来ない異常時に備えて
 * 上限でも打ち切る。
 *
 * 以前はこの上限を 3 秒にしていたが、renderer 側が「WebGL のロード完了」を
 * 確定と見なしていたため、レイアウトがまだ動いている段階で起動していた。
 * 実測ではウィンドウのレイアウトが落ち着いたのは起動 9 秒後で、その間に
 * 85桁×41行 → 92桁×28行 と変わり、CLI は 85 桁で描いた画面のまま 92 桁の
 * 枠に置かれて崩れていた。renderer 側をサイズが動かなくなったことで判定する
 * よう直したうえで、上限も実測を覆う長さへ広げている。
 */
const BOOTSTRAP_SIZE_SETTLE_TIMEOUT_MS = 12_000;

/**
 * 出るはずのない文字が届いていないかを見張るための目印。
 *
 * 箇条書きの先頭に「料」が出る現象を追うために置いている。ここに挙げた
 * 文字は Claude Code の出力に本来現れないので、届いたら記録して中身を
 * 確かめられるようにする。原因が分かったら消してよい。
 */
const SUSPICIOUS_GLYPH_PATTERN = /[料]/u;

/** 記録する前後の長さ。周辺を見ないと何が起きたか分からないため。 */
const SUSPICIOUS_GLYPH_CONTEXT_LENGTH = 400;

/** 連続リサイズをまとめ、レイアウト確定後に再描画を送るまでの待ち。 */
const REDRAW_DEBOUNCE_MS = 250;
/** 揺らした幅を元に戻すまでの待ち。TUI が 1 回目を取りこぼさない程度に置く。 */
const REDRAW_NUDGE_RESTORE_MS = 30;

interface PtyManagerEvents {
  onData: (event: PtyDataEvent) => void;
  onDiagnostic: (category: string, message: string) => void;
  onStatus: (event: PtyStatusEvent) => void;
  onConversation?: (sessionId: string, conversation: ProviderConversation) => void;
}

// Cockpit 自体が別の Claude Code / Codex CLI セッションの子プロセスとして
// 起動されると、process.env に親セッション固有の変数が入り込む。これをそのまま
// pty に渡すと、ペイン内で起動した claude が「自分は子セッション/ブリッジ配下」と
// 誤認し、(1) トランスクリプト保存が OFF になる、(2) resume 一覧に出ず開けない、
// という不具合を起こす。Cockpit は純粋なターミナルの入れ物なので、外側の CLI
// セッション由来の変数は子に伝播させず、クリーンな通常セッションとして起動させる。
export function isInheritedCliSessionVar(key: string): boolean {
  const upper = key.toUpperCase();
  // A user-selected settings/history directory is not parent-session metadata.
  // Dropping it makes continue/resume look in a different directory.
  if (upper === "CLAUDE_CONFIG_DIR") return false;
  return (
    upper === "CLAUDECODE" ||
    upper === "AI_AGENT" ||
    upper.startsWith("CLAUDE_") ||
    upper.startsWith("CLAUDE_CODE_") ||
    upper.startsWith("CODEX_") ||
    upper.startsWith("ANTHROPIC_")
  );
}

// Cockpit を CLI から起動すると、親プロセス（Claude Code / CI ツール等）が持つ
// NO_COLOR=1 がそのまま pty へ継承され、ペイン内の claude / codex が色出力を
// 完全に止めてしまう（PowerShell 自身は NO_COLOR に従わないため「claude だけ
// 色が出ない」という分かりにくい形で表面化する）。Cockpit は色付き前提の
// ターミナルなので、色を抑止する系の変数は子に伝播させない。
export function isColorSuppressionVar(key: string): boolean {
  const upper = key.toUpperCase();
  return upper === "NO_COLOR" || upper === "CLICOLOR";
}

function getPtyEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (
      typeof value === "string" &&
      !isInheritedCliSessionVar(key) &&
      !isColorSuppressionVar(key)
    ) {
      environment[key] = value;
    }
  }

  environment.COLORTERM = "truecolor";
  environment.LANG = process.platform === "win32" ? "ja_JP.UTF-8" : process.env.LANG || "en_US.UTF-8";
  environment.TERM = "xterm-256color";
  return environment;
}

export class PtyManager {
  private readonly processes = new Map<string, ManagedPty>();
  private readonly windowsJobs = new Map<string, string>();
  private readonly startingSessions = new Set<string>();
  private readonly stoppingSessions = new Map<string, Promise<void>>();
  private jobOwner?: WindowsSessionJobs;
  private quitting = false;

  constructor(
    private readonly events: PtyManagerEvents,
    private readonly activityDirectory?: string,
  ) {}

  async spawn(request: SpawnSessionRequest): Promise<SessionState> {
    if (this.quitting) throw new Error("The terminal manager is closing.");
    if (this.processes.has(request.id) || this.startingSessions.has(request.id) || this.stoppingSessions.has(request.id)) {
      throw new Error(`Session ${request.id} is already running.`);
    }
    this.startingSessions.add(request.id);
    try {
      return await this.startSession(request);
    } finally {
      this.startingSessions.delete(request.id);
    }
  }

  private async startSession(request: SpawnSessionRequest): Promise<SessionState> {
    if (!existsSync(request.cwd) || !statSync(request.cwd).isDirectory()) {
      throw new Error(`Working directory does not exist: ${request.cwd}`);
    }

    const shell = getShellLaunch();
    const cli = getCliKind(request.command);
    if (isGoogle(cli)) {
      const path = await googlePath(cli,shell.path);
      if (!path) throw new Error(t("{value0} が見つかりません。公式CLIを導入してCockpitを再起動してください。", {value0:cli}));
      shell.path = path;
    }
    if (request.stopBackgroundProcessesOnExit && (process.platform !== "win32" || cli !== "powershell")) {
      throw new Error("Background-process cleanup is available only for Windows PowerShell sessions.");
    }
    const sharedCodex = cli === "codex" && isCodexRemoteControlEnabled();
    // The shared daemon can start from this shell and serve other clients.
    let jobName: string | undefined;
    let shellArgs = shell.args;
    if (request.stopBackgroundProcessesOnExit) {
      shellArgs = windowsManagedShellArgs();
    } else if (process.platform === "win32" && !sharedCodex) {
      this.jobOwner ??= new WindowsSessionJobs(shell.file);
      jobName = this.windowsJobs.get(request.id) ?? await this.jobOwner.create();
      shellArgs = windowsManagedShellArgs(jobName);
    }
    if (this.quitting) throw new Error("The terminal manager is closing.");
    const launchCommand = request.restoreConversation ? getRestoredCliCommand(request.command, request.conversation) : request.command;
    const environment = { ...getPtyEnvironment(), PATH: shell.path };
    const codexProxy = sharedCodex ? new CodexConversationProxy(
      id => this.recordConversation(request.id, { cli: "codex", id }), environment,
    ) : undefined;
    let terminalProcess: pty.IPty;
    try { terminalProcess = pty.spawn(
      shell.file,
      shellArgs,
      {
        cols: request.cols,
        cwd: request.cwd,
        env: {
          ...environment,
          ...codexProxy?.environment,
          ...(this.activityDirectory ? { COCKPIT_ACTIVITY_DIRECTORY: this.activityDirectory } : {}),
        },
        name: "xterm-256color",
        rows: request.rows,
        // OS 標準 ConPTY は DEC 2026 の終了を本文・カーソル移動より先に
        // 転送することがあり、同期描画が崩れる。同梱版は出力順序を保つ。
        ...(process.platform === "win32" ? { useConptyDll: true } : {}),
      },
    ); } catch (error: unknown) {
      codexProxy?.dispose();
      if (jobName && !this.windowsJobs.has(request.id)) {
        void this.jobOwner?.stop(jobName).catch(() => undefined);
      }
      throw error;
    }
    if (jobName) this.windowsJobs.set(request.id, jobName);
    this.events.onDiagnostic(
      DIAGNOSTIC_CATEGORIES.ptySpawn,
      JSON.stringify({
        ptyCols: terminalProcess.cols,
        ptyRows: terminalProcess.rows,
        ptySpawnInvoked: true,
        requestedInitialCols: request.cols,
        requestedInitialRows: request.rows,
        sessionId: request.id,
      }),
    );

    const detector = new StatusDetector((status) => {
      const target = this.processes.get(request.id);
      if (target) target.status = status;
      this.events.onStatus({
        sessionId: request.id,
        status,
      });
    });
    const extendedKeyModeDetector =
      new ExtendedKeyModeSequenceDetector();

    const managed: ManagedPty = {
      cwd: request.cwd,
      codexProxy,
      conversation: request.conversation,
      status: "idle",
      detector,
      process: terminalProcess,
    };
    // The observational hook currently uses PowerShell. Shared Codex runs in
    // an existing daemon whose hook configuration belongs to that daemon.
    if (process.platform === "win32" && this.activityDirectory &&
      (cli === "claude" || (cli === "codex" && !isCodexRemoteControlEnabled()))) {
      try {
        managed.activity = new CliActivityBridge(
          this.activityDirectory, request.id,
          (event) => {
            detector.handleActivityEvent(event);
            if ((event.event === "SessionStart" || event.event === "UserPromptSubmit") && !event.agentId &&
              providerConversationIdSchema.safeParse(event.sessionId).success &&
              (cli === "claude" || cli === "codex")) {
              this.recordConversation(request.id, { cli, id: event.sessionId });
            }
          },
        );
      } catch {
        // Keep terminal-output detection when hooks are unavailable.
      }
    }
    this.processes.set(request.id, managed);

    terminalProcess.onData((data) => {
      for (const modeRequest of extendedKeyModeDetector.push(data)) {
        // pty 出力全体には画面内容が含まれるため記録せず、拡張キーモードの
        // 制御シーケンスそのものだけを抽出してログへ残す。
        this.events.onDiagnostic(
          DIAGNOSTIC_CATEGORIES.ptyExtendedKeyMode,
          JSON.stringify({
            direction: "pty-to-terminal",
            mode: modeRequest.mode,
            protocol: modeRequest.protocol,
            sequence: describeDiagnosticPayload(modeRequest.sequence),
            sessionId: request.id,
          }),
        );
      }
      detector.handleData(data);
      // 「箇条書きの先頭に見覚えのない漢字が出る」の原因を掴むための記録。
      //
      // 当初は Cockpit の描画（GPU のグリフ破損）を疑ったが、Cockpit を
      // 通さないスマホアプリでも同じ位置に同じ字が出ると分かったため、
      // CLI が実際にその文字を送っていることになる。何が届いているのかを
      // 実物で確かめないと、これ以上は推測の域を出ない。
      //
      // 全受信を残すとログが肥大するので、疑わしい文字を含むときだけ拾う。
      if (SUSPICIOUS_GLYPH_PATTERN.test(data)) {
        this.events.onDiagnostic(
          DIAGNOSTIC_CATEGORIES.suspiciousGlyph,
          JSON.stringify({
            payload: summarizeDiagnosticInput(
              data.slice(0, SUSPICIOUS_GLYPH_CONTEXT_LENGTH),
            ),
            sessionId: request.id,
          }),
        );
      }
      const edits = (cli==="codex" || cli==="claude") && /Edited|Added|Deleted|Write\(|Update\(|Edit\(/u.test(data)
        ? reportedEdits(stripTerminalSequences(data.slice(-32000))) : [];
      this.events.onData({
        ...(edits.length ? {reportedEdits:edits} : {}),
        bootstrapWritten: managed.bootstrapWritten === true,
        data,
        sessionId: request.id,
      });
    });

    terminalProcess.onExit(({ exitCode }) => {
      managed.activity?.dispose();
      managed.codexProxy?.dispose();
      detector.dispose();
      this.clearBootstrapTimers(managed);
      this.processes.delete(request.id);
      this.events.onStatus({
        exitCode,
        sessionId: request.id,
        status: exitCode === 0 ? "exited" : "error",
      });
    });

    // ここで書き込むと ConPTY 初期化中の誤ったサイズで claude が起動してしまう。
    // renderer からサイズが確定するまで保留する（詳細は定数のコメント）。
    managed.pendingBootstrap = {
      command: launchCommand,
      timeoutTimer: setTimeout(() => {
        this.flushBootstrap(request.id, "settle-timeout");
      }, BOOTSTRAP_SIZE_SETTLE_TIMEOUT_MS),
    };
    this.events.onDiagnostic(
      DIAGNOSTIC_CATEGORIES.ptySpawn,
      JSON.stringify({
        bootstrapDeferred: true,
        sessionId: request.id,
        timeoutMs: BOOTSTRAP_SIZE_SETTLE_TIMEOUT_MS,
      }),
    );

    return {
      ...request,
      shouldRestore: true,
      startedAt: Date.now(),
      status: "idle",
    };
  }

  /**
   * 保留していたブートストラップを実行する。確定サイズを pty に適用してから
   * コマンドを書き込むことで、claude は最初から正しい桁数で描画を始められる。
   */
  private flushBootstrap(sessionId: string, reason: string): void {
    const target = this.processes.get(sessionId);
    const pending = target?.pendingBootstrap;
    if (!target || target.stopping || !pending) {
      return;
    }

    clearTimeout(pending.timeoutTimer);
    target.pendingBootstrap = undefined;

    const size = target.pendingSize;
    let appliedCols: number | "not-applied" = "not-applied";
    let appliedRows: number | "not-applied" = "not-applied";
    let resizeErrorName: string | null = null;
    if (size) {
      try {
        target.process.resize(size.cols, size.rows);
        appliedCols = target.process.cols;
        appliedRows = target.process.rows;
      } catch (error: unknown) {
        resizeErrorName = error instanceof Error ? error.name : "unknown";
      }
      target.pendingSize = undefined;
    }

    this.events.onDiagnostic(
      DIAGNOSTIC_CATEGORIES.ptyBootstrap,
      JSON.stringify({
        appliedCols,
        appliedRows,
        bootstrapWritten: true,
        reason,
        requestedCols: size?.cols ?? "none",
        requestedRows: size?.rows ?? "none",
        resizeErrorName,
        sessionId,
      }),
    );

    const write = (endpoint?: string): void => {
      if (target.stopping || this.processes.get(sessionId) !== target) return;
      target.process.write(createBootstrapCommand(
        pending.command,
        getCliKind(pending.command) === "codex" && isCodexRemoteControlEnabled(),
        process.platform,
        target.activity?.argumentsFor(getCliKind(pending.command) ?? pending.command),
        endpoint,
      ));
      target.bootstrapWritten = true;
    };
    if (target.codexProxy) void target.codexProxy.ready.then(write, () => write());
    else write();
  }

  private recordConversation(sessionId: string, conversation: ProviderConversation): void {
    const target = this.processes.get(sessionId);
    if (!target || target.conversation?.cli === conversation.cli && target.conversation.id === conversation.id) return;
    target.conversation = conversation;
    this.events.onConversation?.(sessionId, conversation);
    this.events.onStatus({ sessionId, status: target.status, conversation });
  }

  /**
   * 幅が変わった後に、TUI へ画面の再描画を促す。
   *
   * claude/codex のような全画面 TUI は、pty の resize を受け取っても既に描いた
   * 画面を自発的には描き直さない。全画面（例 159 列）で起動した直後にペインを
   * 分割して 78 列になると、159 列想定の行が 78 列の枠で折り返され、ステータス
   * 行などが崩れて文字化けのように見える（実測: resize 直後の最大行幅 100 桁 →
   * 再描画後 16 桁）。
   *
   * かつては Ctrl+L（FF, 0x0C）を送っていたが、これは端末への「入力」であり、
   * Claude Code でも PowerShell プロンプトでも画面クリアとして解釈される。
   * 実測で、タブを切り替えて幅が 92⇄85 と往復するたびに Ctrl+L が飛び、
   * 「勝手に clear が打たれる」状態になっていた（全期間 32 回）。
   *
   * 代わりに幅を 1 桁だけ揺らして戻す。TUI は resize（SIGWINCH 相当）を受けて
   * 自前で描き直すため再描画は保たれ、CLI へ入力を一切送らずに済む。
   */
  private scheduleRedrawAfterResize(sessionId: string): void {
    const target = this.processes.get(sessionId);
    if (!target) {
      return;
    }

    if (target.redrawTimer) {
      clearTimeout(target.redrawTimer);
    }
    target.redrawTimer = setTimeout(() => {
      const current = this.processes.get(sessionId);
      if (current !== target || current.stopping) {
        return;
      }
      current.redrawTimer = undefined;

      const { cols, rows } = current.process;
      // 1 列しかない異常時は揺らす余地がないので何もしない。
      if (cols <= 1) {
        this.events.onDiagnostic(
          DIAGNOSTIC_CATEGORIES.ptyRedraw,
          JSON.stringify({
            cols,
            reason: "too-narrow-to-nudge",
            sentRedraw: false,
            sessionId,
          }),
        );
        return;
      }

      try {
        current.process.resize(cols - 1, rows);
      } catch {
        // 揺らしに失敗しても、表示が崩れたままになるだけで実害はない。
        return;
      }

      current.redrawTimer = setTimeout(() => {
        const restored = this.processes.get(sessionId);
        if (restored !== target || restored.stopping) {
          return;
        }
        restored.redrawTimer = undefined;
        try {
          restored.process.resize(cols, rows);
        } catch {
          return;
        }
        this.events.onDiagnostic(
          DIAGNOSTIC_CATEGORIES.ptyRedraw,
          JSON.stringify({
            cols,
            nudgedCols: cols - 1,
            reason: "resize",
            rows,
            sentRedraw: false,
            sessionId,
          }),
        );
      }, REDRAW_NUDGE_RESTORE_MS);
    }, REDRAW_DEBOUNCE_MS);
  }

  write(sessionId: string, data: string): boolean {
    const target = this.processes.get(sessionId);
    if (target?.stopping) return false;
    if (TRACE_TERMINAL_INPUT || !target) {
      const payload = summarizeDiagnosticInput(data);
      this.events.onDiagnostic(
        DIAGNOSTIC_CATEGORIES.ptyWrite,
        JSON.stringify({
          receivedByteLength: payload.utf8ByteLength,
          receivedUtf16Length: payload.utf16Length,
          containsNonAscii: payload.containsNonAscii,
          sessionId,
          targetFound: target !== undefined,
          writeInvoked: target !== undefined,
        }),
      );
    }
    if (!target) return false;

    // Consume hooks already saved before the interrupt, so a later poll cannot
    // restore the tool observations that this input is about to release.
    if (data === "\u0003" || data === "\u001b") target.activity?.poll();
    target.detector.handleInput(data);
    target.process.write(data);
    return true;
  }

  resize(
    sessionId: string,
    cols: number,
    rows: number,
    sizeSettled = false,
  ): void {
    const target = this.processes.get(sessionId);
    // ConPTY can have an exit code before node-pty delivers onExit. The
    // renderer may still send a final fit while the terminal is closing.
    if (!target || target.stopping) {
      this.events.onDiagnostic(
        DIAGNOSTIC_CATEGORIES.ptyResize,
        JSON.stringify({
          applied: false,
          appliedCols: "unavailable",
          appliedRows: "unavailable",
          receivedCols: cols,
          receivedRows: rows,
          reason: target ? "session-stopping" : "session-not-running",
          sessionId,
        }),
      );
      return;
    }

    // ブートストラップ保留中は ConPTY がまだ resize を受け付けないため、
    // pty へは流さずに退避する。renderer が「WebGL ロードでセル寸法が確定した」
    // と知らせてきた時点で、そのサイズを適用してから claude を起動する。
    const pending = target.pendingBootstrap;
    if (pending) {
      target.pendingSize = { cols, rows };
      this.events.onDiagnostic(
        DIAGNOSTIC_CATEGORIES.ptyResize,
        JSON.stringify({
          applied: false,
          appliedCols: "deferred",
          appliedRows: "deferred",
          reason: "bootstrap-pending",
          receivedCols: cols,
          receivedRows: rows,
          sessionId,
          sizeSettled,
        }),
      );
      if (sizeSettled) {
        this.flushBootstrap(sessionId, "size-settled");
      }
      return;
    }

    const previousCols = target.process.cols;
    try {
      target.process.resize(cols, rows);
      this.events.onDiagnostic(
        DIAGNOSTIC_CATEGORIES.ptyResize,
        JSON.stringify({
          applied: true,
          appliedCols: target.process.cols,
          appliedRows: target.process.rows,
          receivedCols: cols,
          receivedRows: rows,
          sessionId,
        }),
      );
      if (previousCols !== target.process.cols) {
        this.scheduleRedrawAfterResize(sessionId);
      }
    } catch (error: unknown) {
      this.events.onDiagnostic(
        DIAGNOSTIC_CATEGORIES.ptyResize,
        JSON.stringify({
          applied: false,
          appliedCols: "unavailable",
          appliedRows: "unavailable",
          errorName: error instanceof Error ? error.name : "unknown",
          receivedCols: cols,
          receivedRows: rows,
          sessionId,
        }),
      );
      // A natural exit also races the last fit. This fire-and-forget IPC
      // has no caller to catch a native resize failure. Keep the diagnostic.
    }
  }

  private clearBootstrapTimers(target: ManagedPty): void {
    if (target.redrawTimer) {
      clearTimeout(target.redrawTimer);
      target.redrawTimer = undefined;
    }

    const pending = target.pendingBootstrap;
    if (!pending) {
      return;
    }

    clearTimeout(pending.timeoutTimer);
    target.pendingBootstrap = undefined;
  }

  private stopTerminal(target: ManagedPty): void {
    if (target.stopping) return;
    target.stopping = true;
    target.activity?.poll();
    target.activity?.dispose();
    target.codexProxy?.dispose();
    target.detector.dispose();
    this.clearBootstrapTimers(target);
    target.process.kill();
  }

  pauseIdle(sessionId:string,conversationId:string):Promise<void>{
    const target=this.processes.get(sessionId);
    target?.activity?.poll();
    if (!target || !target.bootstrapWritten || target.pendingBootstrap || target.stopping || target.status!=="idle" ||
        target.conversation?.id!==conversationId || !conversationId) {
      return Promise.reject(new Error("Session no longer idle or conversation changed."));
    }
    return this.kill(sessionId);
  }

  kill(sessionId: string): Promise<void> {
    if (this.startingSessions.has(sessionId)) {
      return Promise.reject(new Error("The terminal is still starting."));
    }
    const stopping = this.stoppingSessions.get(sessionId);
    if (stopping) return stopping;
    const closure = this.closeSession(sessionId).finally(() => this.stoppingSessions.delete(sessionId));
    this.stoppingSessions.set(sessionId, closure);
    return closure;
  }

  private async closeSession(sessionId: string): Promise<void> {
    const target = this.processes.get(sessionId);
    const jobName = this.windowsJobs.get(sessionId);
    if (target && jobName) {
      // Wait for shell exit so the shell cannot attach after termination.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let exitListener: { dispose(): void } | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Timed out waiting for the terminal to exit.")), 10_000);
          exitListener = target.process.onExit(() => resolve());
          this.stopTerminal(target);
        });
      } finally {
        clearTimeout(timer);
        exitListener?.dispose();
      }
    } else if (target) {
      this.stopTerminal(target);
    }
    if (jobName && this.jobOwner) {
      await this.jobOwner.stop(jobName);
      this.windowsJobs.delete(sessionId);
    }
  }

  processRoots() {
    return [...this.processes].map(([id, pty]) => ({
      id, pids: [pty.process.pid, ...(pty.codexProxy?.relayPids ?? [])],
    }));
  }

  directory(id: string) { return this.processes.get(id)?.cwd; }

  async killAll(): Promise<void> {
    this.quitting = true;
    for (const [id, target] of this.processes) {
      if (!this.stoppingSessions.has(id)) this.stopTerminal(target);
    }
    await Promise.allSettled(this.stoppingSessions.values());
    this.jobOwner?.dispose();
  }
}

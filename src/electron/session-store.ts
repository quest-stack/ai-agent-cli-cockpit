import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { persistedWorkspaceSchema } from "../shared/schema";
import { providerConversationSchema } from "../shared/provider-conversation";

import { createDefaultWorkspace } from "./defaults";

import type { PersistedWorkspace } from "../shared/types";
import type { ProviderConversation } from "../shared/provider-conversation";

export class SessionStore {
  private current: PersistedWorkspace = createDefaultWorkspace();
  private readonly filePath: string;
  recovered = false;
  interrupted = false;
  private readonly runId = String(process.pid);

  async beginRun(): Promise<void> {
    this.interrupted = false;
    const path = this.filePath + ".running";
    try {
      const prior = await readFile(path, "utf8").catch(() => "");
      if (/^[1-9]\d{0,8}$/u.test(prior) && prior !== this.runId) {
        try { process.kill(Number(prior), 0); }
        catch (error) {
          this.interrupted = error instanceof Error && "code" in error && error.code === "ESRCH";
        }
      }
      await mkdir(dirname(path), {recursive:true});
      await writeFile(path, this.runId, "utf8");
    } catch { /* A read-only profile must still open. */ }
  }

  async endRun(): Promise<void> {
    await this.flush();
    const path = this.filePath + ".running";
    if (await readFile(path,"utf8").catch(()=>"") === this.runId) await rm(path,{force:true});
  }
  private writeCounter = 0;
  private lastCheckpoint = 0;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly conversations = new Map<string, ProviderConversation | null>();

  constructor(userDataPath: string) {
    this.filePath = join(userDataPath, "session.json");
  }

  get snapshot(): PersistedWorkspace {
    return structuredClone(this.current);
  }

  async load(version?: string): Promise<PersistedWorkspace> {
    this.conversations.clear();
    this.recovered = false;
    const snapshot = await this.readValid(this.filePath);
    const fallback = snapshot ?? await this.readValid(this.filePath + ".previous")
      ?? await this.readValid(this.filePath + ".before-update");
    if (snapshot) {
      try {
        const marker = this.filePath + ".version";
        if (version && (await readFile(marker,"utf8").catch(() => "")) !== version) {
          await this.backup(".before-update");
          await writeFile(marker, version, "utf8");
        }
        await this.backup(".previous");
      } catch { console.warn("Could not update the workspace backup."); }
    }
    this.recovered = !snapshot && Boolean(fallback);
    this.current = fallback ?? createDefaultWorkspace();
    if (this.recovered) {
      // Do not execute old commands or silently reopen inbox access from backup.
      this.current.settings.remoteLaunchEnabled = false;
      for (const session of this.current.sessions) session.shouldRestore = false;
    }
    for (const session of this.current.sessions) {
      if (session.conversation !== undefined) this.conversations.set(session.id,session.conversation);
    }
    return this.snapshot;
  }

  private async backup(suffix:string) {
    const target = this.filePath + suffix;
    const temporary = target + "." + process.pid + ".tmp";
    await copyFile(this.filePath, temporary);
    await rename(temporary, target);
  }

  private async readValid(path:string):Promise<PersistedWorkspace | undefined> {

    try {
      const parsed = persistedWorkspaceSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
  }

  async save(workspace: PersistedWorkspace): Promise<void> {
    const parsed = persistedWorkspaceSchema.safeParse(workspace);
    if (!parsed.success) {
      throw new Error(`Invalid workspace payload: ${parsed.error.message}`);
    }

    this.current = {
      ...parsed.data,
      recent: parsed.data.recent.map(item => {
        const conversation = item.sessionId ? this.conversations.get(item.sessionId) : undefined;
        return conversation !== undefined ? { ...item, conversation } : item;
      }),
      sessions: parsed.data.sessions.map(session => {
        const conversation = this.conversations.get(session.id);
        return conversation !== undefined ? { ...session, conversation } : session;
      }),
    };

    // 保存要求が重なっても壊れないように直列化する。並行して走ると、先行の
    // rename が一時ファイルを消した後に後続が rename して ENOENT になる。
    const pending = this.writeQueue.then(
      () => this.writeSnapshot(),
      () => this.writeSnapshot(),
    );
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  /** Backend observations win over a stale renderer debounce, including before first save. */
  async recordConversation(sessionId: string, value: ProviderConversation | null): Promise<void> {
    const conversation = providerConversationSchema.nullable().parse(value);
    if (!this.conversations.has(sessionId) && this.conversations.size >= 128) {
      this.conversations.delete(this.conversations.keys().next().value!);
    }
    this.conversations.set(sessionId, conversation);
    if (this.current.sessions.some(session => session.id === sessionId)) await this.save(this.current);
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private async writeSnapshot(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });

    // 一時ファイル名は呼び出しごとにユニークにする（固定名だと同時実行時に
    // 互いの一時ファイルを奪い合う）。
    this.writeCounter += 1;
    const temporaryPath = `${this.filePath}.${process.pid}.${this.writeCounter}.tmp`;
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify(this.current, null, 2)}\n`,
        "utf8",
      );
      await rename(temporaryPath, this.filePath);
      // Bound backup I/O to actual saves. Recovery still disables the inbox
      // and never executes commands from the checkpoint automatically.
      if (!this.recovered && Date.now() - this.lastCheckpoint >= 60_000) {
        this.lastCheckpoint = Date.now();
        try { await this.backup(".previous"); }
        catch { console.warn("Could not update the workspace checkpoint."); }
      }
    } catch (error: unknown) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

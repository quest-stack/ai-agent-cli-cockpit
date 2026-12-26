import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";

import {
  DIAGNOSTIC_CATEGORIES,
  DIAGNOSTIC_LOGGING,
} from "../shared/diagnostics";

const MAX_QUEUE_BYTES = 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024;

interface DiagnosticLoggerOptions {
  maxBytes?: number;
  enabled?: boolean;
  errorOutput?: (message: string, error: unknown) => void;
  now?: () => Date;
  output?: (message: string) => void;
}

export class DiagnosticLogger {
  readonly filePath: string;

  private readonly limit: number;
  private readonly lines: string[] = [];
  private queuedBytes = 0;
  private dropped = 0;
  private writing = false;
  private directoryReady: Promise<void> | undefined;
  private readonly enabled: boolean;
  private readonly errorOutput: (message: string, error: unknown) => void;
  private readonly now: () => Date;
  private readonly output: (message: string) => void;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    private readonly userDataDirectory: string,
    options: DiagnosticLoggerOptions = {},
  ) {
    this.limit = Math.max(128, options.maxBytes ?? 8 * 1024 * 1024);
    this.enabled = options.enabled ?? DIAGNOSTIC_LOGGING;
    this.errorOutput = options.errorOutput ?? ((message, error) => {
      console.error(message, error);
    });
    this.filePath = join(userDataDirectory, "diagnostic.log");
    this.now = options.now ?? (() => new Date());
    this.output = options.output ?? ((message) => {
      console.log(message);
    });
  }

  async start(): Promise<void> {
    if (!this.enabled) {
      return;
    }

    const timestamp = this.now().toISOString();
    this.output(`CLI Cockpit diagnostic log: ${this.filePath}`);
    this.enqueue(
      `${timestamp} [${DIAGNOSTIC_CATEGORIES.appStart}] ` +
        `=== APP START ${timestamp} === ` +
        `diagnosticLogPath=${JSON.stringify(this.filePath)}`,
    );
    await this.flush();
  }

  log(category: string, message: string): void {
    if (!this.enabled) {
      return;
    }

    const safeCategory = category.replace(/[^a-zA-Z0-9._:-]/gu, "_");
    const singleLineMessage = message
      .replace(/\0/gu, "\\0")
      .replace(/\r/gu, "\\r")
      .replace(/\n/gu, "\\n");
    this.enqueue(
      `${this.now().toISOString()} [${safeCategory}] ${singleLineMessage}`,
    );
  }

  flush(): Promise<void> {
    return this.pendingWrite;
  }

  private ensureDirectory(): Promise<void> {
    this.directoryReady ??= mkdir(this.userDataDirectory, {
      recursive: true,
    }).then(() => undefined);
    return this.directoryReady;
  }

  private enqueue(line: string): void {
    const entry = line + "\n";
    const bytes = Buffer.byteLength(entry);
    if (bytes > Math.min(this.limit, MAX_BATCH_BYTES) || this.queuedBytes + bytes > MAX_QUEUE_BYTES) {
      this.dropped++;
    } else {
      this.lines.push(entry);
      this.queuedBytes += bytes;
    }
    if (!this.writing) {
      this.writing = true;
      this.pendingWrite = Promise.resolve().then(() => this.drain());
    }
  }

  private async drain(): Promise<void> {
    try {
      await this.ensureDirectory();
      while (this.lines.length || this.dropped) {
        let batch = this.dropped
          ? this.now().toISOString() + " [diagnostic.dropped] " + this.dropped + "\n" : "";
        this.dropped = 0;
        let bytes = Buffer.byteLength(batch);
        let count = 0;
        for (const entry of this.lines) {
          const length = Buffer.byteLength(entry);
          if (bytes + length > Math.min(this.limit, MAX_BATCH_BYTES)) break;
          bytes += length;
          this.queuedBytes -= length;
          count++;
        }
        batch += this.lines.splice(0, count).join("");
        const size = await stat(this.filePath).then(info => info.size, (error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
          throw error;
        });
        if (size + bytes > this.limit) {
          // Preserve old installations' oversized logs outside normal rotation.
          const suffix = size > this.limit ? ".legacy-" + Date.now() : ".1";
          await rename(this.filePath, this.filePath + suffix);
        }
        await appendFile(this.filePath, batch, "utf8");
      }
    } catch (error) {
      this.lines.length = 0;
      this.queuedBytes = 0;
      this.directoryReady = undefined;
      this.errorOutput("Failed to append CLI Cockpit diagnostic log: " + this.filePath, error);
    } finally {
      this.writing = false;
    }
  }
}

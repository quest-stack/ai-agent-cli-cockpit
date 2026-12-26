import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DiagnosticLogger } from "../../src/electron/diagnostic-log";
import {
  describeDiagnosticPayload,
  DIAGNOSTIC_CATEGORIES,
  ExtendedKeyModeSequenceDetector,
  formatDiagnosticMessage,
  summarizeDiagnosticInput,
} from "../../src/shared/diagnostics";

test("diagnostic.log writes timestamped entries for categories 1 through 4", async () => {
  const userDataDirectory = await mkdtemp(
    join(tmpdir(), "cli-cockpit-diagnostic-"),
  );
  const errors: string[] = [];
  const standardOutput: string[] = [];
  let timestampOffset = 0;
  const logger = new DiagnosticLogger(userDataDirectory, {
    errorOutput: (message, error) => {
      errors.push(`${message}: ${String(error)}`);
    },
    now: () => {
      const timestamp = new Date(
        Date.UTC(2026, 7, 1, 0, 0, timestampOffset),
      );
      timestampOffset += 1;
      return timestamp;
    },
    output: (message) => {
      standardOutput.push(message);
    },
  });

  try {
    await logger.start();
    logger.log(
      "renderer",
      formatDiagnosticMessage(DIAGNOSTIC_CATEGORIES.terminalKeydown, {
        handlerFired: true,
      }),
    );
    logger.log(
      "renderer",
      formatDiagnosticMessage(
        DIAGNOSTIC_CATEGORIES.terminalKeyTranslation,
        {
          branch: "manual-newline-sequence",
        },
      ),
    );
    logger.log(
      "renderer",
      formatDiagnosticMessage(
        DIAGNOSTIC_CATEGORIES.terminalWriteSession,
        {
          invoked: true,
        },
      ),
    );
    logger.log(
      DIAGNOSTIC_CATEGORIES.ptyWrite,
      JSON.stringify({ receivedByteLength: 2 }),
    );
    await logger.flush();

    const contents = await readFile(logger.filePath, "utf8");
    const lines = contents.trimEnd().split(/\r?\n/u);

    assert.equal(errors.length, 0);
    assert.equal(lines.length, 5);
    assert.match(lines[0], /\[app\.start\] === APP START/u);
    assert.ok(lines[0].includes(JSON.stringify(logger.filePath)));
    assert.ok(standardOutput[0]?.includes(logger.filePath));
    assert.ok(contents.includes(DIAGNOSTIC_CATEGORIES.terminalKeydown));
    assert.ok(
      contents.includes(DIAGNOSTIC_CATEGORIES.terminalKeyTranslation),
    );
    assert.ok(
      contents.includes(DIAGNOSTIC_CATEGORIES.terminalWriteSession),
    );
    assert.ok(contents.includes(`[${DIAGNOSTIC_CATEGORIES.ptyWrite}]`));
    for (const line of lines) {
      assert.match(line, /^2026-08-01T00:00:0\d\.000Z \[[^\]]+\]/u);
    }
  } finally {
    await rm(userDataDirectory, { force: true, recursive: true });
  }
});

test("diagnostic payloads preserve ESC CR as exact UTF-8 bytes", () => {
  assert.deepEqual(describeDiagnosticPayload("\u001b\r"), {
    escaped: "\\u001b\\r",
    hex: "1b 0d",
    utf8ByteLength: 2,
  });
});

test("input summaries cannot reconstruct typed Japanese or ASCII text", () => {
  const summary = summarizeDiagnosticInput("秘密abc");
  assert.deepEqual(summary, {
    containsNonAscii: true,
    utf16Length: 5,
    utf8ByteLength: 9,
  });
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("秘密"), false);
  assert.equal(serialized.includes("abc"), false);
});

test("extended-key mode detection returns only matching control sequences", () => {
  const detector = new ExtendedKeyModeSequenceDetector();

  assert.deepEqual(
    detector.push(
      `screen text\x1b[>4;2mprivate text\x1b[>1u\x1b[=3u`,
    ),
    [
      {
        mode: "2",
        protocol: "modifyOtherKeys",
        sequence: "\x1b[>4;2m",
      },
      {
        mode: "1",
        protocol: "kitty-keyboard-push",
        sequence: "\x1b[>1u",
      },
      {
        mode: "3",
        protocol: "kitty-keyboard-set",
        sequence: "\x1b[=3u",
      },
    ],
  );
});

test("extended-key mode detection handles sequences split across pty chunks", () => {
  const detector = new ExtendedKeyModeSequenceDetector();

  assert.deepEqual(detector.push("\x1b[>4;"), []);
  assert.deepEqual(detector.push("2m"), [
    {
      mode: "2",
      protocol: "modifyOtherKeys",
      sequence: "\x1b[>4;2m",
    },
  ]);
  assert.deepEqual(detector.push("\x1b[31m\x1b"), []);
  assert.deepEqual(detector.push("[>5u"), [
    {
      mode: "5",
      protocol: "kitty-keyboard-push",
      sequence: "\x1b[>5u",
    },
  ]);
});

test("rotation counts UTF-8 bytes, keeps the previous generation and protects legacy data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-rotation-"));
  try {
    const logger = new DiagnosticLogger(dir, { maxBytes: 160 });
    const legacy = "旧".repeat(100);
    await writeFile(logger.filePath, legacy);
    for (const label of ["甲", "乙", "丙"]) logger.log("test", label.repeat(32));
    await logger.flush();
    const files = await readdir(dir);
    assert.equal(files.length, 3);
    assert.equal(await readFile(join(dir, files.find(f => f.startsWith("diagnostic.log.legacy-"))!), "utf8"), legacy);
    for (const [suffix, label] of [["", "丙"], [".1", "乙"]]) {
      const data = await readFile(logger.filePath + suffix);
      assert.ok(data.length <= 160);
      assert.ok(data.toString().endsWith(label.repeat(32) + "\n"));
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("log overload is bounded, counted and recovers for the next write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cockpit-overload-"));
  try {
    const logger = new DiagnosticLogger(dir);
    for (let i = 0; i < 2000; i++) logger.log("burst", "x".repeat(1024));
    await logger.flush();
    logger.log("test", "recovered");
    await logger.flush();
    const data = await readFile(logger.filePath, "utf8");
    assert.ok(data.length < 1024 * 1024 + 256);
    assert.match(data, /\[diagnostic.dropped\] \d+/u);
    assert.match(data, /recovered\n$/u);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

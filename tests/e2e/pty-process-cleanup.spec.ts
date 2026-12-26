import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "playwright";

import { createDefaultWorkspace } from "../../src/electron/defaults";
import type { CockpitApi, PersistedWorkspace } from "../../src/shared/types";

async function hiddenArgs(userData: string): Promise<string[]> {
  const entry = join(userData, "hidden-cleanup.cjs");
  await writeFile(entry, `
    const { app, dialog, net } = require("electron");
    dialog.showErrorBox = (title, message) => {
      require("fs").writeFileSync(require("path").join(__dirname,"startup-error.txt"), title+"\\n"+message);
      app.exit(1);
    };
    net.fetch = async () => new Response("{}");
    app.on("browser-window-created", (_, win) => {
      win.show = win.showInactive = () => {};
      win.webContents.setBackgroundThrottling(false);
    });
    require(${JSON.stringify(resolve("dist/electron/main.js"))});
  `, "utf8");
  return [entry];
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

async function readShellPid(page: Page, sessionId: string): Promise<number> {
  const marker = `COCKPIT_PANE_${randomUUID()}=`;
  return page.evaluate(({ id, marker }) => {
    const { cockpit } = window as typeof window & { cockpit: CockpitApi };
    const response = new RegExp(marker + "(\\d+);END", "u");
    return new Promise<number>((resolve, reject) => {
      let output = "";
      const unsubscribe = cockpit.onPtyData((event) => {
        if (event.sessionId !== id) return;
        output = (output + event.data).slice(-4_096);
        const match = response.exec(output);
        if (match) {
          clearTimeout(timer);
          unsubscribe();
          resolve(Number(match[1]));
        }
      });
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error("No PowerShell response from the test pane."));
      }, 8_000);
      cockpit.resizeSession({ sessionId: id, cols: 100, rows: 25, sizeSettled: true });
      cockpit.writeSession({ sessionId: id, data: "[Console]::WriteLine(('" + marker + "' + $PID + ';END'))\r" });
    });
  }, { id: sessionId, marker });
}

for (const target of ["running pane", "exited pane", "exited tab"] as const) {
  test(`closing a session and its detached children from the ${target}`, async ({}, testInfo) => {
    test.skip(process.platform !== "win32");
    test.setTimeout(60_000);
    const userDataPath = testInfo.outputPath("user-data");
    const workspace = createDefaultWorkspace();
    workspace.settings.tourCompleted = true;
    await mkdir(userDataPath, { recursive: true });
    await writeFile(join(userDataPath, "session.json"), JSON.stringify(workspace), "utf8");
    const packaged = process.env.COCKPIT_PACKAGED_EXECUTABLE;
    const app = await electron.launch({
      ...(packaged ? { executablePath: packaged } : {}),
      args: packaged ? [] : await hiddenArgs(userDataPath),
      env: { ...process.env, COCKPIT_USER_DATA: userDataPath },
    });
    const childPids: number[] = [];
    try {
      const page = await app.firstWindow();
      const start = async (title: string): Promise<string> => {
        const launcher = page.getByTestId("launcher").filter({ visible: true });
        await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(process.cwd());
        await launcher.getByTestId("cli-option-powershell").check();
        await launcher.getByLabel("セッション名").fill(title);
        await launcher.getByRole("button", { name: /Start Session/u }).click();
        const row = page.getByTestId(/^session-row-/u).filter({ hasText: title });
        await expect(row).toHaveCount(1);
        return (await row.getAttribute("data-testid"))!.slice("session-row-".length);
      };
      const first = await start("終了する側");
      const firstPane = page.getByRole("region", { name: "終了する側 ターミナル" });
      const closeTab = target === "exited tab";
      const shellExited = target !== "running pane";
      if (closeTab) {
        await page.getByRole("button", { name: "新規タブ", exact: true }).click();
      } else {
        await firstPane.getByRole("button", { name: "右に分割" }).click();
      }
      const second = await start("継続する側");
      const firstPid = await readShellPid(page, first);
      const secondPid = await readShellPid(page, second);
      expect(firstPid).not.toBe(secondPid);
      expect(isAlive(firstPid)).toBe(true);
      expect(isAlive(secondPid)).toBe(true);
      const firstChild = await startDetachedChild(page, first, childPids);
      const secondChild = await startDetachedChild(page, second, childPids);
      if (shellExited) {
        await exitShell(page, first);
        await expect.poll(() => isAlive(firstPid)).toBe(false);
        expect(isAlive(firstChild)).toBe(true);
      }

      const firstTab = page.getByTestId(`tab-${workspace.tabs[0]!.id}`);
      if (closeTab) await firstTab.click();
      const close = closeTab
        ? page.locator(".tab-item.is-active .tab-close")
        : firstPane.getByRole("button", { name: "ペインを閉じる" });
      const dialog = page.getByRole("dialog", { name: closeTab ? "タブ内のCLIを終了" : "このセッションを終了しますか？" });
      await close.click();
      await expect(dialog).toBeVisible({ timeout: 3_000 });
      if (!closeTab) await expect(dialog).toContainText("終了する側");
      await dialog.getByRole("button", { name: "キャンセル" }).click();
      await expect(firstPane).toBeVisible();
      expect(isAlive(firstPid)).toBe(!shellExited);
      expect(isAlive(secondPid)).toBe(true);
      expect(isAlive(firstChild)).toBe(true);
      expect(isAlive(secondChild)).toBe(true);

      await close.click();
      await dialog.getByRole("button", { name: "終了する" }).click();
      await expect(firstPane).toHaveCount(0);
      await expect(page.getByTestId("launcher")).toHaveCount(0);
      await expect.poll(() => isAlive(firstPid)).toBe(false);
      await expect.poll(() => isAlive(firstChild)).toBe(false);
      await expect(page.getByRole("region", { name: "継続する側 ターミナル" })).toBeVisible();
      expect(isAlive(secondPid)).toBe(true);
      expect(isAlive(secondChild)).toBe(true);
      expect(await readShellPid(page, second)).toBe(secondPid);
      await expect.poll(async () => {
        const saved = JSON.parse(await readFile(join(userDataPath, "session.json"), "utf8")) as PersistedWorkspace;
        return saved.sessions.map(({ id }) => id);
      }).toEqual([second]);
    } finally {
      try {
        await app.close();
      } finally {
        for (const pid of childPids) {
          if (isAlive(pid)) process.kill(pid);
        }
      }
    }
  });
}

async function exitShell(page: Page, sessionId: string): Promise<void> {
  await page.evaluate((id) => {
    const { cockpit } = window as typeof window & { cockpit: CockpitApi };
    cockpit.writeSession({ sessionId: id, data: "exit\r" });
  }, sessionId);
}

async function startSession(page: Page, managed: boolean): Promise<string> {
  const sessionId = `session-${randomUUID()}`;
  await page.evaluate(async ({ sessionId, cwd, managed }) => {
    const { cockpit } = window as typeof window & { cockpit: CockpitApi };
    await cockpit.spawnSession({
      id: sessionId, cwd, command: "powershell", cols: 100, rows: 25,
      projectName: "Process cleanup test", title: "Process cleanup test",
      ...(managed ? { stopBackgroundProcessesOnExit: true } : {}),
    });
  }, { sessionId, cwd: process.cwd(), managed });
  return sessionId;
}

async function startDetachedChild(page: Page, sessionId: string, childPids: number[]): Promise<number> {
  const launcherScript = [
    "$child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe')",
    "-ArgumentList '-NoLogo','-NoProfile','-Command','Start-Sleep -Seconds 90'",
    "-WindowStyle Hidden -PassThru;",
    "[Console]::WriteLine(('COCKPIT_TEST_PID=' + $child.Id + ';LAUNCHER=' + $PID))",
  ].join(" ");
  const encoded = Buffer.from(launcherScript, "utf16le").toString("base64");
  const command = `& (Join-Path $PSHOME 'powershell.exe') -NoLogo -NoProfile -EncodedCommand ${encoded}\r`;
  const { childPid, launcherPid } = await page.evaluate(({ sessionId, command }) => {
    const { cockpit } = window as typeof window & { cockpit: CockpitApi };
    return new Promise<{ childPid: number; launcherPid: number }>((resolve, reject) => {
      let output = "";
      const unsubscribe = cockpit.onPtyData((event) => {
        if (event.sessionId !== sessionId) return;
        output = (output + event.data).slice(-4_096);
        const match = /COCKPIT_TEST_PID=(\d+);LAUNCHER=(\d+)/u.exec(output);
        if (match) {
          clearTimeout(timer);
          unsubscribe();
          resolve({ childPid: Number(match[1]), launcherPid: Number(match[2]) });
        }
      });
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error("No detached fixture started."));
      }, 8_000);
      cockpit.resizeSession({ sessionId, cols: 100, rows: 25, sizeSettled: true });
      cockpit.writeSession({ sessionId, data: command });
    });
  }, { sessionId, command });
  childPids.push(childPid);
  await expect.poll(() => isAlive(launcherPid)).toBe(false);
  expect(isAlive(childPid)).toBe(true);
  return childPid;
}

test("Windows reaps selected sessions after their launchers exit and preserves ordinary background work", async ({}, testInfo) => {
  test.skip(process.platform !== "win32");
  test.setTimeout(60_000);

  const userDataPath = testInfo.outputPath("user-data");
  const workspace = createDefaultWorkspace();
  workspace.settings.tourCompleted = true;
  await mkdir(userDataPath, { recursive: true });
  await writeFile(join(userDataPath, "session.json"), JSON.stringify(workspace), "utf8");
  const packagedExecutable = process.env.COCKPIT_PACKAGED_EXECUTABLE;
  const app = await electron.launch({
    ...(packagedExecutable ? { executablePath: packagedExecutable } : {}),
    args: packagedExecutable ? [] : await hiddenArgs(userDataPath),
    env: { ...process.env, COCKPIT_USER_DATA: userDataPath },
  });
  const childPids: number[] = [];
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("launcher")).toBeVisible();
    await page.getByRole("combobox", { name: "プロジェクト" }).fill(process.cwd());
    const checkbox = page.getByRole("checkbox", { name: "セッション終了時に、ここから起動したアプリや処理も終了する" });
    await page.getByTestId("cli-option-claude").check();
    await expect(checkbox).toHaveCount(0);
    await page.getByTestId("cli-option-powershell").check();
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
    await page.getByRole("button", { name: /Start Session/u }).click();
    const row = page.getByTestId(/^session-row-/u);
    await expect(row).toHaveCount(1);
    const sessionId = (await row.getAttribute("data-testid"))!.slice("session-row-".length);
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(join(userDataPath, "session.json"), "utf8")) as PersistedWorkspace;
      return saved.sessions.find((session) => session.id === sessionId)?.stopBackgroundProcessesOnExit;
    }).toBe(true);
    const firstChild = await startDetachedChild(page, sessionId, childPids);
    const normalSession = await startSession(page, false);
    const normalChild = await startDetachedChild(page, normalSession, childPids);

    await row.hover();
    await row.getByRole("button", { name: "セッションを終了" }).click();
    const dialog = page.getByRole("dialog", { name: "このセッションを終了しますか？" });
    await expect(dialog).toContainText("設定したセッションから起動したアプリや処理も終了します。");
    await dialog.getByRole("button", { name: "終了する" }).click();
    await expect.poll(() => isAlive(firstChild)).toBe(false);
    expect(isAlive(normalChild)).toBe(true);

    const exitingSession = await startSession(page, true);
    const exitingChild = await startDetachedChild(page, exitingSession, childPids);
    await exitShell(page, exitingSession);
    await expect.poll(() => isAlive(exitingChild)).toBe(false);

    const quitSession = await startSession(page, true);
    const quitChild = await startDetachedChild(page, quitSession, childPids);
    const closed = app.waitForEvent("close");
    await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0); });
    await closed;
    await expect.poll(() => isAlive(quitChild)).toBe(false);
    expect(isAlive(normalChild)).toBe(true);
  } finally {
    try {
      await app.close();
    } finally {
      for (const pid of childPids) {
        if (isAlive(pid)) process.kill(pid);
      }
    }
  }
});

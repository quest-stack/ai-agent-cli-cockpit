import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { _electron as electron, expect, test } from "@playwright/test";

import { createDefaultWorkspace } from "../../src/electron/defaults";

import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { PersistedWorkspace } from "../../src/shared/types";

test.skip(process.platform !== "win32", "Windows inbox and real ConPTY integration.");

async function fixture(info: TestInfo, actual = false, delayBootstrap = false, delayClientReady = false): Promise<{
  app: ElectronApplication; directory: string; inbox: string; result: string; project: string;
}> {
  const directory = info.outputPath("profile"), bin = join(directory, "bin");
  const project = actual ? resolve(process.env.COCKPIT_ACTUAL_REMOTE_CWD ?? process.cwd()) : join(directory, "project with spaces");
  const inbox = join(directory, "inbox"), result = join(directory, "received.json");
  for (const folder of [directory, bin, project, inbox]) await mkdir(folder, { recursive: true });
  const workspace = createDefaultWorkspace();
  workspace.settings.tourCompleted = true;
  workspace.settings.notificationsEnabled = false;
  workspace.settings.scanRoots = [];
  workspace.settings.remoteLaunchEnabled = true;
  await writeFile(join(directory, "session.json"), JSON.stringify(workspace), "utf8");
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key.toLowerCase() !== "path") environment[key] = value;
  }
  environment.PATH = process.env.PATH ?? process.env.Path ?? "";
  environment.COCKPIT_USER_DATA = directory;
  if (!actual) {
    const home = join(directory, "home");
    await mkdir(join(home, ".codex", "app-server-daemon"), { recursive: true });
    await writeFile(join(home, ".codex", "app-server-daemon", "settings.json"), JSON.stringify({ remoteControlEnabled: true }), "utf8");
    environment.USERPROFILE = home;
    environment.PATH = `${bin};${environment.PATH}`;
    const recorder = join(bin, "record.cjs");
    await writeFile(recorder, `
      const fs=require('node:fs');
      const cli=process.argv[2],args=process.argv.slice(3);
      if(args[0]==='app-server')process.exit(0);
      process.stdin.setEncoding('utf8');
      if(process.stdin.isTTY)process.stdin.setRawMode(true);
      let ready=${!delayClientReady};
      const renderReady=()=>{console.log('REMOTE_FIXTURE_READY:'+cli);if(cli==='codex')console.log('Update available! 0.166.0 -> 0.167.0\\nRun npm install -g @openai/codex to update.\\n› Ask Codex to do anything\\nGPT-6.1 · Ready · Context 100% left');};
      if(ready)renderReady();else{console.log('OpenAI Codex loading');setTimeout(()=>{ready=true;renderReady();},3000);}
      let text='';
      process.stdin.on('data',chunk=>{
        text+=chunk;
        const end=text.search(/[\\r\\n]/);
        if(end<0)return;
        fs.writeFileSync(${JSON.stringify(result)},JSON.stringify({cli,args,cwd:process.cwd(),prompt:text.slice(0,end),ready,pid:process.pid,parentPid:process.ppid}));
        console.log('REMOTE_FIXTURE_DONE');process.exit(0);
      });process.stdin.resume();`, "utf8");
    for (const cli of ["claude", "codex"]) {
      await writeFile(join(bin, `${cli}.cmd`), `@"${process.execPath}" "${recorder}" ${cli} %*\r\n`, "utf8");
    }
  }
  const entry = join(directory, "hidden-entry.cjs");
  const executablePath = process.env.COCKPIT_PACKAGED_EXECUTABLE;
  await writeFile(entry, `const {app,net}=require('electron');
    app.on('browser-window-created',(_e,w)=>{w.setOpacity(0);w.setSkipTaskbar(true);w.setPosition(-30000,-30000);w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false)});
    net.fetch=async()=>new Response('{}');
    ${executablePath ? "" : `require(${JSON.stringify(resolve("dist/electron/main.js"))});`}`, "utf8");
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? ["-r", entry] : [entry]), "--disable-gpu"], env: environment });
  await app.evaluate(({ app, BrowserWindow }) => { const protectWindow = (window: Electron.BrowserWindow): void => {
    const protect = (): void => { window.setOpacity(0); window.setFocusable(false); window.setSkipTaskbar(true); window.setPosition(-30000, -30000); };
    window.on("show", protect); protect();
    Object.getPrototypeOf(window).showInactive.call(window); window.show = () => {}; window.showInactive = () => {};
    window.webContents.setBackgroundThrottling(false);
  }; app.on("browser-window-created", (_event, window) => protectWindow(window));
  for (const window of BrowserWindow.getAllWindows()) protectWindow(window); });
  if (delayBootstrap) {
    await app.evaluate(({ app }, sourceRoot) => {
      const load = process.getBuiltinModule("module").createRequire(`${app.isPackaged ? app.getAppPath() : sourceRoot}/package.json`);
      const module = load("./dist/electron/pty-manager.js") as { PtyManager: { prototype: {
        resize: (id: string, cols: number, rows: number, settled?: boolean) => void;
      } } };
      const original = module.PtyManager.prototype.resize;
      // Keep the owned fixture in the pending state until its real 12s fallback.
      module.PtyManager.prototype.resize = function (id, cols, rows): void {
        original.call(this, id, cols, rows, false);
      };
    }, resolve(process.env.COCKPIT_TEST_APP_ROOT ?? process.cwd()));
  }
  return { app, directory, inbox, result, project };
}

async function json(file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(file, "utf8")) as unknown; } catch { return undefined; }
}

function hasExited(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

async function exitShell(page: Page, sessionId: string): Promise<void> {
  const status = await page.evaluateHandle((id) => {
    const state = { status: "" };
    const unsubscribe = window.cockpit!.onPtyStatus(event => {
      if (event.sessionId !== id || !["exited", "error"].includes(event.status)) return;
      state.status = event.status;
      unsubscribe();
    });
    window.cockpit!.writeSession({ sessionId: id, data: "exit 0\r" });
    return state;
  }, sessionId);
  try { await expect.poll(() => status.jsonValue()).toEqual({ status: "exited" }); }
  finally { await status.dispose(); }
}

for (const cli of [undefined, "claude", "codex"] as const) {
  test(`inbox ${cli ?? "legacy default"} starts the requested CLI and delivers the exact prompt`, async ({}, info) => {
    test.setTimeout(60_000);
    const { app, directory, inbox, result, project } = await fixture(info, false, cli === "codex");
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId("launcher")).toBeVisible();
      await page.getByRole("button", { name: "設定", exact: true }).click();
      await page.getByTestId("settings-startup").click();
      await expect(page.getByText(/inbox フォルダに置かれた依頼から Claude Code または Codex/u)).toBeVisible();
      await page.screenshot({ path: info.outputPath("remote-launch-settings.png") });
      await page.keyboard.press("Escape");
      await expect(page.getByText(/inbox フォルダに置かれた依頼から Claude Code または Codex/u)).toHaveCount(0);
      const prompt = "①②の変更を確認して、結果だけ教えてください。";
      await writeFile(join(inbox, "request.json"), JSON.stringify({ cli, cwd: project, title: "Owned remote launch", prompt }), "utf8");
      await expect.poll(() => json(result), { timeout: 35_000 }).toMatchObject({ cli: cli ?? "claude", prompt, cwd: project });
      const recorded = await json(result) as { args: string[]; pid: number; parentPid: number };
      if (cli === "codex") {
        expect(recorded.args).toContain("--remote");
        expect(recorded.args).toContain("--cd");
        expect(await readFile(join(directory, "diagnostic.log"), "utf8")).toContain('"reason":"settle-timeout"');
      }
      await expect.poll(async () => {
        const saved = await json(join(directory, "session.json")) as PersistedWorkspace | undefined;
        return saved?.sessions[0]?.command;
      }).toBe(cli ?? "claude");
      const session = page.getByTestId(/^session-row-/u);
      const sessionId = (await session.getAttribute("data-testid"))!.slice("session-row-".length);
      await expect(page.getByTestId(`terminal-${sessionId}`)).toBeVisible();
      await expect.poll(() => hasExited(recorded.pid) && hasExited(recorded.parentPid)).toBe(true);
      await exitShell(page, sessionId);
      const windows = await app.evaluate(({ BrowserWindow, screen }) => BrowserWindow.getAllWindows().map(window => {
        const bounds = window.getBounds();
        const onDisplay = screen.getAllDisplays().some(({ bounds: display }) => bounds.x < display.x + display.width
          && bounds.x + bounds.width > display.x && bounds.y < display.y + display.height && bounds.y + bounds.height > display.y);
        return { bounds, visible: window.isVisible(), opacity: window.getOpacity(), focusable: window.isFocusable(), onDisplay };
      }));
      await writeFile(info.outputPath("window-safety.json"), JSON.stringify(windows), "utf8");
      expect(windows.every(window => !window.focusable && !window.onDisplay)).toBe(true);
    } finally { await app.close(); }
  });
}

test("Codex inbox waits through a quiet loading screen before delivering the initial prompt", async ({}, info) => {
  test.setTimeout(45_000);
  const { app, inbox, result, project } = await fixture(info, false, false, true);
  try {
    const page = await app.firstWindow(); await expect(page.getByTestId("launcher")).toBeVisible();
    const prompt = "DELAYED_STARTUP_ACCEPTANCE";
    await writeFile(join(inbox, "delayed.json"), JSON.stringify({ cli: "codex", cwd: project, prompt }), "utf8");
    await expect.poll(() => json(result), { timeout: 20_000 }).toMatchObject({ cli: "codex", prompt, ready: true });
    const row = page.getByTestId(/^session-row-/u), id = (await row.getAttribute("data-testid"))!.slice("session-row-".length);
    await exitShell(page, id);
  } finally { await app.close(); }
});

test("invalid inbox CLI selectors cannot create a tab or process", async ({}, info) => {
  const { app, directory, inbox, project } = await fixture(info);
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("launcher")).toBeVisible();
    for (const [index, cli] of ["powershell", "codex --yolo", "claude; whoami"].entries()) {
      await writeFile(join(inbox, `${index}.json`), JSON.stringify({ cli, cwd: project, prompt: "MUST_NOT_RUN" }), "utf8");
    }
    await expect.poll(async () => (await readFile(join(directory, "diagnostic.log"), "utf8")).match(/"event":"rejected"/gu)?.length ?? 0)
      .toBe(3);
    await expect(page.getByTestId(/^session-row-/u)).toHaveCount(0);
    expect((await json(join(directory, "session.json")) as PersistedWorkspace).sessions).toHaveLength(0);
  } finally { await app.close(); }
});

test("actual Codex receives an inbox request and runs its initial status command", async ({}, info) => {
  test.skip(process.env.COCKPIT_ACTUAL_REMOTE !== "1", "Explicit real CLI acceptance; no inference or customer task.");
  test.setTimeout(120_000);
  const { app, directory, inbox, project } = await fixture(info, true);
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId("launcher")).toBeVisible();
    await page.evaluate(() => window.localStorage.setItem("cockpit.disableWebgl", "1"));
    const output = await page.evaluateHandle(() => {
      const state = { text: "" };
      window.cockpit!.onPtyData(event => { state.text = (state.text + event.data).slice(-64_000); });
      return state;
    });
    await writeFile(join(inbox, "actual-codex.json"), JSON.stringify({ cli: "codex", cwd: project, title: "Owned inbox acceptance", prompt: "/status" }), "utf8");
    const plain = async (): Promise<string> => stripVTControlCharacters((await output.jsonValue()).text);
    // Shared-server Codex displays the server and model instead of the UUID.
    // Check the exact saved ID against the CLI's resume command on exit below.
    const sessionLine=/Session:\s*([a-f\d-]{36})/iu;
    await expect.poll(async()=>{
      const text=await plain();
      return sessionLine.test(text) || /Session Server:\s*ws:\/\/127\.0\.0\.1:\d+/iu.test(text) && /Model:/iu.test(text);
    }, { timeout: 90_000 }).toBe(true);
    const saved = await json(join(directory, "session.json")) as PersistedWorkspace;
    const session = saved.sessions[0];
    expect(session.command).toBe("codex");
    expect(session.conversation?.cli).toBe("codex");
    const displayed=sessionLine.exec(await plain());
    expect(session.conversation!.id).toMatch(/^[a-f\d-]{36}$/iu);
    if(displayed) expect(displayed[1]).toBe(session.conversation!.id);
    await page.getByTestId(`terminal-${session.id}`).screenshot({ path: info.outputPath("actual-codex-status.png") });
    await writeFile(info.outputPath("actual-codex-result.json"), JSON.stringify({ conversation: session.conversation, initialCommand: "/status", inferenceTurns: 0, sourceConversationTouched: false }), "utf8");
    // Recent Codex builds show /status in a dialog which consumes typed keys.
    if (/esc\s+close/iu.test(await plain())) {
      await page.evaluate(id=>window.cockpit!.writeSession({sessionId:id,data:"\x1b"}),session.id);
      await expect.poll(async()=>!(await page.getByTestId(`terminal-${session.id}`).locator(".xterm-rows").innerText()).includes("esc close")).toBe(true);
    }
    await page.evaluate(async (id) => {
      await window.cockpit!.writeSession({ sessionId: id, data: "/quit" });
      // Codex treats a simultaneous text+Enter write as a paste, so submit separately.
      await new Promise(resolve => window.setTimeout(resolve, 200));
      await window.cockpit!.writeSession({ sessionId: id, data: "\r" });
    }, session.id);
    await expect.poll(async()=> (await plain()).includes(`resume ${session.conversation!.id}`), { timeout: 15_000 }).toBe(true);
    const escapedProject = project.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    await expect.poll(plain).toMatch(new RegExp(`PS ${escapedProject}>\\s*$`, "u"));
    await exitShell(page, session.id);
  } finally { await app.close(); }
});

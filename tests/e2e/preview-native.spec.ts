import { access, copyFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join, relative as relativePath, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { _electron as electron, expect, test as base } from "@playwright/test";

import { createDefaultWorkspace } from "../../src/electron/defaults";
import { pdfFixture, pixelBounds, pngFixture } from "./preview-comparison-oracles";

import type { ElectronApplication, Page } from "@playwright/test";
import type { ServerResponse } from "node:http";
import type { PreviewSnapshot } from "../../src/shared/preview";
import type { SpawnSessionRequest } from "../../src/shared/types";

// Hosted desktops can start in the single-pane layout.
async function ensureSplitViewport(page: Page) {
  const viewport=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));
  if (viewport.width<1440) await page.setViewportSize({...viewport,width:1440});
}

interface NativeFixture {
  app: ElectronApplication; page: Page; directory: string; url: string;
  setHtml: (html: string) => void;
  add: (source: string) => Promise<string>;
  snapshot: () => Promise<PreviewSnapshot>;
  guest: (id: string, script: string) => Promise<unknown>;
}
const test = base.extend<{ cockpit: NativeFixture }>({ cockpit: async ({}, provide, testInfo) => {
  const directory = testInfo.outputPath("data"); await mkdir(directory, { recursive: true });
  const workspace = createDefaultWorkspace(); workspace.settings.tourCompleted = true; workspace.settings.notificationsEnabled = false;
  await writeFile(join(directory, "session.json"), JSON.stringify(workspace), "utf8");
  let developmentHtml = "<h1>Local development app</h1><input id='draft' value='Keep this draft'>";
  const server = createServer((req, res) => {
    if (req.url === "/redirect") { res.writeHead(302, { Location: "https://example.com/" }); res.end(); return; }
    res.setHeader("Content-Type", "text/html"); res.setHeader("Cache-Control", "no-store"); res.end(developmentHtml);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("No fixture port");
  const url = `http://127.0.0.1:${address.port}/`;
  const packagedExecutable = process.env.COCKPIT_PACKAGED_EXECUTABLE;
  const entry = join(directory, "hidden-entry.cjs");
  const loadSource = packagedExecutable ? "" : `require(${JSON.stringify(resolve("dist/electron/main.js"))});`;
  await writeFile(entry, `const {app}=require('electron');if(process.env.COCKPIT_TEST_DEVICE_SCALE)app.commandLine.appendSwitch('force-device-scale-factor',process.env.COCKPIT_TEST_DEVICE_SCALE);app.on('web-contents-created',(_e,c)=>c.setBackgroundThrottling(false));if(process.platform!=='darwin')app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{}});${loadSource}`, "utf8");
  const app = await electron.launch({
    args: packagedExecutable ? ["--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion", "-r", entry] : [entry],
    ...(packagedExecutable ? { executablePath: packagedExecutable } : {}),
    env: { ...process.env, COCKPIT_USER_DATA: directory,
      // The hosted Windows checkout and real user profile are on different drives.
      ...(testInfo.title.endsWith(": claude-image-home") ? {USERPROFILE: dirname(directory), HOME: dirname(directory)} : {}),
    },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ app: electronApp, webContents, BrowserWindow }) => {
      if (process.platform !== "darwin") {
        const hide = (window: Electron.BrowserWindow): void => {
          if (process.env.COCKPIT_PACKAGED_EXECUTABLE) {
            // Packaged CDP capture needs a presented compositor surface. Keep
            // this isolated QA window transparent, off-screen and off the taskbar.
            window.setOpacity(0); window.setSkipTaskbar(true); window.setPosition(-30000, -30000); window.showInactive();
          } else window.hide();
          window.show = () => {}; window.showInactive = () => {};
        };
        electronApp.on("browser-window-created", (_event, window) => hide(window));
        for (const window of BrowserWindow.getAllWindows()) hide(window);
      }
      for (const contents of webContents.getAllWebContents()) contents.setBackgroundThrottling(false);
      electronApp.on("web-contents-created", (_event, contents) => contents.setBackgroundThrottling(false));
    });
    if (packagedExecutable) {
      expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged && electronApp.getAppPath().endsWith("app.asar"))).toBe(true);
    }
    if (process.platform !== "darwin") expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.getOpacity() !== 0))).toBe(false);
    await expect(page.getByTestId("launcher")).toBeVisible();
    await expect(page.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
    const tabId = await page.locator("[data-active-tab-panel]").getAttribute("data-tab-panel-id");
    if (!tabId) throw new Error("No fixture tab");
    const snapshot = async (): Promise<PreviewSnapshot> => page.evaluate(async (tabId) => {
      const result = await window.cockpit!.preview!.request({ action: "list", tabId });
      if (!result.ok) throw new Error("No preview snapshot");
      return result.value;
    }, tabId);
    await provide({ app, page, directory, url, snapshot, setHtml: (html) => { developmentHtml = html; },
      add: async (source) => {
        const toggle = page.locator("[data-active-tab-panel]").getByTestId("preview-toggle");
        if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
        await page.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
        await page.getByLabel("localhostのURLまたはファイルパス").fill(source);
        await page.getByRole("button", { name: "プレビューを開く", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "ファイル・URLを追加" })).toHaveCount(0,{timeout:/\.(xlsx|docx|pptx)$/iu.test(source)?65000:8000});
        const item = (await snapshot()).targets.find((target) => target.source === source || target.source.replaceAll("\\", "/") === source.replaceAll("\\", "/"));
        if (!item) throw new Error("No added preview target");
        return item.id;
      },
      guest: async (id, script) => app.evaluate(async ({ webContents }, input) => {
        const guest = webContents.getAllWebContents().find((contents) => contents.getURL().includes(input.id));
        if (!guest) throw new Error("No guest view");
        // The view constructor can apply its production throttling preference
        // after web-contents-created. Hidden QA windows need it disabled once
        // the guest exists as well, including in the packaged executable.
        guest.setBackgroundThrottling(false);
        return guest.executeJavaScript(input.script);
      }, { id, script }),
    });
  } finally { await app.close(); await new Promise<void>((done) => server.close(() => done())); }
} });

async function guestText(cockpit: NativeFixture, id: string): Promise<string> {
  try { return String(await cockpit.guest(id, "document.body.innerText")); } catch { return ""; }
}

test("detached reader keeps its content and reopens at the saved position",async({cockpit})=>{
  const {app,page,directory}=cockpit;
  await app.evaluate(({BaseWindow})=>{BaseWindow.prototype.show=function(){ this.setOpacity(0);this.setSkipTaskbar(true); };});
  const file=join(directory,"position.md");
  await writeFile(file,"# Position\n\n"+"line\n\n".repeat(200));
  const id=await cockpit.add(file);
  await expect.poll(()=>guestText(cockpit,id)).toContain("Position");
  await cockpit.guest(id,"window.scrollTo(0,320);window.persistMarker=12");
  await page.getByRole("button",{name:"別ウィンドウで表示",exact:true}).click();
  await expect.poll(async()=>(await cockpit.snapshot()).targets[0]?.detached).toBe(true);
  expect(await cockpit.guest(id,"window.persistMarker")).toBe(12);
  await page.getByTestId("preview-surface").getByRole("button").click();
  await expect.poll(async()=>(await cockpit.snapshot()).targets[0]?.detached).toBeUndefined();
  expect(await cockpit.guest(id,"window.persistMarker")).toBe(12);
  await cockpit.guest(id,"window.scrollTo(0,320)");
  await page.getByRole("button",{name:"position.mdを閉じる"}).click();
  await expect.poll(async()=>(await cockpit.snapshot()).targets.length).toBe(0);
  const again=await cockpit.add(file);
  await expect.poll(()=>guestText(cockpit,again)).toContain("Position");
  await expect.poll(()=>cockpit.guest(again,"scrollY")).toBe(320);
});

test("detached document follows saves while another preview is selected",async({cockpit})=>{
  const {app,page,directory}=cockpit;
  await app.evaluate(({BaseWindow})=>{BaseWindow.prototype.show=function(){ this.setOpacity(0);this.setSkipTaskbar(true); };});
  const file=join(directory,"detached.md"), other=join(directory,"second.md");
  await writeFile(file,"# Original");
  await writeFile(other,"# Other");
  const id=await cockpit.add(file);
  await expect.poll(()=>guestText(cockpit,id)).toContain("Original");
  await page.getByRole("button",{name:"別ウィンドウで表示",exact:true}).click();
  await expect.poll(async()=>(await cockpit.snapshot()).targets[0]?.detached).toBe(true);
  const second=await cockpit.add(other);
  await expect.poll(()=>guestText(cockpit,second)).toContain("Other");
  await writeFile(file,"# Updated content");
  await expect.poll(()=>guestText(cockpit,id),{timeout:12000}).toContain("Updated content");
  await expect.poll(()=>guestText(cockpit,second)).toContain("Other");
});

test("hidden static readers release memory and restore position without discarding form input", async ({cockpit})=>{
  test.setTimeout(90000);
  const web = await fullPageFixture(cockpit);
  await cockpit.guest(web,"document.getElementById('draft').value='still here'");
  const ids:string[]=[];
  for(let i=0;i<5;i++){
    const file=join(cockpit.directory,"reader-"+i+".md");
    await writeFile(file,"# Reader "+i+"\n\n"+"Line\n\n".repeat(200));
    const id=await cockpit.add(file);
    ids.push(id);
    await expect.poll(()=>guestText(cockpit,id)).toContain("Reader "+i);
    if(!i) await cockpit.guest(id,"window.scrollTo(0,320)");
  }
  const live=()=>cockpit.app.evaluate(({webContents},keys)=>keys.filter(id=>
    webContents.getAllWebContents().some(c=>c.getURL().includes(id))),ids);
  await expect.poll(live,{timeout:12000}).toEqual(ids.slice(-3));
  expect(await cockpit.guest(web,"document.getElementById('draft').value")).toBe("still here");
  await cockpit.page.getByRole("tab",{name:"reader-0.md",exact:true}).click();
  await expect.poll(()=>guestText(cockpit,ids[0])).toContain("Reader 0");
  await expect.poll(()=>cockpit.guest(ids[0],"window.scrollY")).toBe(320);
  expect((await cockpit.snapshot()).targets).toHaveLength(6);
});

async function screenshotSink(cockpit: NativeFixture, filePath?: string, canceled = false) {
  return cockpit.app.evaluateHandle(({ clipboard, dialog }, input) => {
    const state = { writes: 0, saveDialogs: 0, width: 0, height: 0, bottomPixel: [] as number[] };
    clipboard.writeImage = (image) => {
      state.writes++;
      const size = image.getSize(); state.width = size.width; state.height = size.height;
      const offset = ((size.height - 4) * size.width + Math.floor(size.width / 2)) * 4;
      state.bottomPixel = Array.from(image.toBitmap().subarray(offset, offset + 4));
    };
    dialog.showSaveDialog = async () => { state.saveDialogs++; return { canceled: input.canceled, filePath: input.filePath ?? "" }; };
    return state;
  }, { filePath, canceled });
}

async function fullPageFixture(cockpit: NativeFixture, height = 2600): Promise<string> {
  const file = join(cockpit.directory, "full-page.html");
  await writeFile(file, `<style>html,body{margin:0;height:${height}px}body{background:white}.bottom{position:absolute;top:${height - 32}px;height:32px;width:100%;background:#f00}</style><h1>FULL PAGE READY</h1><input id="draft" value="keep draft"><div class="bottom"></div>`, "utf8");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("FULL PAGE READY");
  await expect(cockpit.page.getByTestId("preview-screenshot-copy")).toBeEnabled();
  return id;
}

test("full-page capture copies pixels beyond the viewport and preserves the current page", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit);
  const windowState = () => cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ visible: window.isVisible(), opacity: window.getOpacity() })));
  const windowBefore = await windowState();
  const viewState = `({width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,contentWidth:document.documentElement.scrollWidth,contentHeight:document.documentElement.scrollHeight,input:document.querySelector('#draft').value})`;
  await cockpit.guest(id, "scrollTo(0,400)");
  const before = await cockpit.guest(id, `new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(${viewState}))))`) as { contentWidth: number; contentHeight: number };
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect.poll(() => sink.evaluate((state) => state.writes)).toBe(1);
  expect(await sink.evaluate(({ width, height, bottomPixel }) => ({ width, height, bottomPixel })))
    .toEqual({ width: before.contentWidth, height: before.contentHeight, bottomPixel: [0, 0, 255, 255] });
  await expect.poll(() => cockpit.guest(id, viewState)).toEqual(before);
  expect(await windowState()).toEqual(windowBefore);
});

test("full-page PNG save retries a transient Windows replacement lock without deleting the old file", async ({ cockpit }) => {
  test.skip(process.platform !== "win32", "Windows atomic replacement retry.");
  const file = join(cockpit.directory, "locked-full-page.png");
  await writeFile(file, "approved old file", "utf8");
  const sink = await screenshotSink(cockpit, file);
  await fullPageFixture(cockpit);
  const replacement = await cockpit.app.evaluateHandle(({ }, file) => {
    const fs = process.getBuiltinModule("fs/promises"), rename = fs.rename;
    const state = { attempts: 0, oldFilePreserved: true };
    fs.rename = async (...args: Parameters<typeof rename>): Promise<void> => {
      if (String(args[1]) === file) {
        state.attempts++;
        if (state.attempts <= 2) {
          state.oldFilePreserved &&= await fs.readFile(file, "utf8") === "approved old file";
          throw Object.assign(new Error("Owned transient Windows replacement lock"), { code: "EPERM" });
        }
      }
      await rename(...args);
    };
    return state;
  }, file);
  await cockpit.page.getByTestId("preview-screenshot-save").click();
  await expect.poll(async () => { try { return (await readFile(file)).subarray(1, 4).toString(); } catch { return ""; } }).toBe("PNG");
  expect(await replacement.evaluate(state => state.oldFilePreserved)).toBe(true);
  expect(await replacement.evaluate(state => state.attempts)).toBeGreaterThanOrEqual(3);
  expect(await replacement.evaluate(state => state.attempts)).toBeLessThanOrEqual(6);
  expect(await sink.evaluate(state => state.writes)).toBe(0);
  expect((await readdir(cockpit.directory)).filter(file => file.startsWith(".cockpit-capture-"))).toEqual([]);
});

test("full-page PNG save preserves the old file and removes only its temporary file after persistent Windows locks", async ({ cockpit }) => {
  test.skip(process.platform !== "win32", "Windows atomic replacement retry.");
  const file = join(cockpit.directory, "locked-existing.png");
  await writeFile(file, "approved old file", "utf8");
  await screenshotSink(cockpit, file);
  await fullPageFixture(cockpit);
  await cockpit.app.evaluate(({ }, file) => {
    const fs = process.getBuiltinModule("fs/promises"), rename = fs.rename;
    fs.rename = async (...args: Parameters<typeof rename>): Promise<void> => {
      if (String(args[1]) === file) throw Object.assign(new Error("Owned persistent lock"), { code: "EPERM" });
      await rename(...args);
    };
  }, file);
  await cockpit.page.getByTestId("preview-screenshot-save").click();
  await expect(cockpit.page.getByText("ページ全体を撮影できませんでした。表示後にもう一度お試しください。", { exact: true })).toBeVisible();
  expect(await readFile(file, "utf8")).toBe("approved old file");
  expect((await readdir(cockpit.directory)).filter(file => file.startsWith(".cockpit-capture-"))).toEqual([]);
});

test("full-page capture uses the phone CSS width without changing responsive layout", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "phone-full-page.png");
  const sink = await screenshotSink(cockpit, file);
  const id = await fullPageFixture(cockpit);
  await cockpit.page.getByRole("button", { name: "スマホ", exact: true }).click();
  await expect.poll(() => cockpit.guest(id, "[innerWidth,innerHeight]")).toEqual([390, 844]);
  await cockpit.guest(id, "document.querySelector('#draft').value='changed draft';scrollTo(0,700)");
  const state = "[innerWidth,innerHeight,scrollY,devicePixelRatio,document.querySelector('#draft').value,document.documentElement.scrollWidth]";
  const before = await cockpit.guest(id, state);
  await cockpit.page.getByTestId("preview-screenshot-save").click();
  await expect(cockpit.page.getByRole("status").filter({ hasText: "ページ全体をPNGで保存しました" })).toBeVisible();
  const image = await cockpit.app.evaluate(({ nativeImage }, path) => {
    const image = nativeImage.createFromPath(path), size = image.getSize();
    const offset = ((size.height - 4) * size.width + Math.floor(size.width / 2)) * 4;
    return { ...size, bottomPixel: Array.from(image.toBitmap().subarray(offset, offset + 4)) };
  }, file);
  expect(image).toEqual({ width: (before as unknown[])[5], height: 2600, bottomPixel: [0, 0, 255, 255] });
  expect(await cockpit.guest(id, state)).toEqual(before);
  expect(await sink.evaluate((state) => state.writes)).toBe(0);
  await cockpit.page.screenshot({ path: testInfo.outputPath("capture-toolbar.png") });
});

test("full-page capture releases its debugging connection after failure and permits retry", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit);
  await cockpit.app.evaluate(({ webContents }, id) => {
    const wc = webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!;
    const send = wc.debugger.sendCommand.bind(wc.debugger);
    wc.debugger.sendCommand = async (method, params, sessionId) => {
      if (method === "Page.captureScreenshot") {
        wc.debugger.sendCommand = send;
        throw new Error("Injected capture failure");
      }
      return send(method, params, sessionId);
    };
  }, id);
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect(cockpit.page.getByText("ページ全体を撮影できませんでした。表示後にもう一度お試しください。", { exact: true })).toBeVisible();
  expect(await cockpit.app.evaluate(({ webContents }, id) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!.debugger.isAttached(), id)).toBe(false);
  expect(await sink.evaluate((state) => state.writes)).toBe(0);
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect.poll(() => sink.evaluate((state) => state.writes)).toBe(1);
});

test("full-page capture rejects a page hidden while capture is pending", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit);
  const held = await cockpit.app.evaluateHandle(({ webContents }, id) => {
    const wc = webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!;
    const send = wc.debugger.sendCommand.bind(wc.debugger);
    const state = { started: false, release: () => {} };
    const pending = new Promise<void>((resolve) => { state.release = resolve; });
    wc.debugger.sendCommand = async (method, params, sessionId) => {
      if (method === "Page.captureScreenshot") {
        state.started = true;
        await pending;
        wc.debugger.sendCommand = send;
      }
      return send(method, params, sessionId);
    };
    return state;
  }, id);
  const result = cockpit.page.evaluate(({ tabId, id }) => window.cockpit!.preview!.request({ action: "screenshot", tabId, targetId: id, destination: "clipboard" }), { tabId: (await cockpit.snapshot()).tabId, id });
  try {
    await expect.poll(() => held.evaluate((state) => state.started)).toBe(true);
    const competing = await cockpit.page.evaluate(({ tabId, id }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId: id }), { tabId: (await cockpit.snapshot()).tabId, id });
    expect(competing).toEqual({ ok: false, error: "busy" });
    await cockpit.page.getByTestId("preview-toggle").click();
    await expect.poll(() => cockpit.page.getByTestId("preview-toggle").getAttribute("aria-expanded")).toBe("false");
    await held.evaluate((state) => state.release());
    expect(await result).toEqual({ ok: false, error: "invalid" });
    expect(await sink.evaluate((state) => state.writes)).toBe(0);
  } finally { await held.evaluate((state) => state.release()); }
});

test("full-page PNG save writes only the file selected by the dialog", async ({ cockpit }, testInfo) => {
  const observed = await cockpit.app.evaluateHandle(({ app }, sourceRoot) => {
    const { createRequire } = process.getBuiltinModule("module");
    const requireApp = createRequire(`${app.isPackaged ? app.getAppPath() : sourceRoot}/package.json`);
    const module = requireApp("./dist/electron/preview-screenshot.js") as { captureFullPage: (...args: unknown[]) => Promise<{ ok: boolean; error?: string }> };
    const fs = process.getBuiltinModule("fs/promises");
    const state = { captures: [] as { ok: boolean; error?: string; elapsedMs: number; invalidGuard: boolean }[], renameErrors: [] as string[],
      presentations: [] as { before: unknown; after: unknown; result: unknown }[] };
    const capture = module.captureFullPage, rename = fs.rename;
    module.captureFullPage = async (...args) => {
      let invalidGuard = false;
      const guard = args[1] as () => boolean;
      args[1] = () => { const valid = guard(); invalidGuard ||= !valid; return valid; };
      const start = Date.now(), result = await capture(...args);
      state.captures.push({ ok: result.ok, error: result.error, elapsedMs: Date.now() - start, invalidGuard });
      return result;
    };
    type CaptureRecord = { target: { revision: number }; loadedRevision?: number; loading?: boolean };
    const manager = requireApp("./dist/electron/preview-manager.js") as { PreviewManager: { prototype: {
      screenshot: (record: CaptureRecord, destination: string) => Promise<{ ok: boolean; error?: string }>;
    } } };
    const prototype = manager.PreviewManager.prototype, screenshot = prototype.screenshot;
    prototype.screenshot = async function(record, destination) {
      const snapshot = (): unknown => ({ revision: record.target.revision, loadedRevision: record.loadedRevision, loading: record.loading });
      const before = snapshot(), result = await screenshot.call(this, record, destination);
      state.presentations.push({ before, after: snapshot(), result: { ok: result.ok, error: result.error } });
      return result;
    };
    fs.rename = async (...args: Parameters<typeof rename>): Promise<void> => {
      try { await rename(...args); }
      catch (error) {
        state.renameErrors.push(error && typeof error === "object" && "code" in error ? String(error.code) : "unknown");
        throw error;
      }
    };
    return state;
  }, resolve(process.cwd()));
  try {
    const file = join(cockpit.directory, "saved-full-page.png");
    await writeFile(file, "replace this fixture file", "utf8");
    const sink = await screenshotSink(cockpit, file);
    await fullPageFixture(cockpit);
    await cockpit.page.getByTestId("preview-screenshot-save").click();
    await expect.poll(async () => { try { return (await readFile(file)).subarray(1, 4).toString(); } catch { return ""; } }).toBe("PNG");
    expect(await sink.evaluate(({ writes, saveDialogs }) => ({ writes, saveDialogs }))).toEqual({ writes: 0, saveDialogs: 1 });
    const size = await cockpit.app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), file);
    expect(size.height).toBe(2600);
    expect((await readdir(cockpit.directory)).filter((file) => file.startsWith(".cockpit-capture-"))).toEqual([]);
  } finally {
    await writeFile(testInfo.outputPath("save-operation-metadata.json"), JSON.stringify(await observed.jsonValue()), "utf8");
  }
});

test("full-page capture includes the bottom of rendered Markdown", async ({ cockpit }) => {
  const file = join(cockpit.directory, "long-document.md");
  await writeFile(file, `# Full document\n\n${Array.from({ length: 90 }, (_, i) => `Paragraph ${i}: retained content.`).join("\n\n")}\n\nEND OF DOCUMENT`, "utf8");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("END OF DOCUMENT");
  const size = await cockpit.guest(id, "({width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,viewport:innerHeight})") as { width: number; height: number; viewport: number };
  const sink = await screenshotSink(cockpit);
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect.poll(() => sink.evaluate((state) => state.writes)).toBe(1);
  expect(await sink.evaluate(({ width, height }) => ({ width, height }))).toEqual({ width: size.width, height: size.height });
  expect(size.height).toBeGreaterThan(size.viewport * 2);
});

test("canceling full-page save preserves existing files and the clipboard", async ({ cockpit }) => {
  const file = join(cockpit.directory, "keep-existing.png");
  await writeFile(file, "existing file", "utf8");
  const sink = await screenshotSink(cockpit, file, true);
  await fullPageFixture(cockpit);
  await cockpit.page.getByTestId("preview-screenshot-save").click();
  await expect(cockpit.page.getByRole("status").filter({ hasText: "PNGの保存をキャンセルしました" })).toBeVisible();
  expect(await readFile(file, "utf8")).toBe("existing file");
  expect(await sink.evaluate((state) => state.writes)).toBe(0);
});

test("oversized full-page capture is rejected and can be retried after the page shrinks", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit, 40000);
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect(cockpit.page.getByText("ページが大きすぎます。表示幅を変更して、もう一度お試しください。", { exact: true })).toBeVisible();
  expect(await sink.evaluate((state) => state.writes)).toBe(0);
  await cockpit.guest(id, "document.documentElement.style.height='1200px';document.body.style.height='1200px';document.querySelector('.bottom').style.top='1168px'");
  await cockpit.page.getByTestId("preview-screenshot-copy").click();
  await expect.poll(() => sink.evaluate((state) => state.writes)).toBe(1);
});

test("full-page capture does not detach an existing debugging connection", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit);
  await cockpit.app.evaluate(({ webContents }, id) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!.debugger.attach("1.3"), id);
  try {
    const result = await cockpit.page.evaluate(({ tabId, id }) => window.cockpit!.preview!.request({ action: "screenshot", tabId, targetId: id, destination: "clipboard" }), { tabId: (await cockpit.snapshot()).tabId, id });
    expect(result).toEqual({ ok: false, error: "busy" });
    expect(await cockpit.app.evaluate(({ webContents }, id) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!.debugger.isAttached(), id)).toBe(true);
    expect(await sink.evaluate((state) => state.writes)).toBe(0);
  } finally {
    await cockpit.app.evaluate(({ webContents }, id) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!.debugger.detach(), id);
  }
});

test("full-page capture cannot read a target belonging to another work tab", async ({ cockpit }) => {
  const sink = await screenshotSink(cockpit);
  const id = await fullPageFixture(cockpit);
  const result = await cockpit.page.evaluate((id) => window.cockpit!.preview!.request({ action: "screenshot", tabId: "other-tab", targetId: id, destination: "clipboard" }), id);
  expect(result).toEqual({ ok: false, error: "invalid" });
  expect(await sink.evaluate((state) => state.writes)).toBe(0);
});

test("preview chrome preserves the launcher's primary button in enabled, hovered and disabled states", async ({ cockpit }, testInfo) => {
  const launcher = cockpit.page.getByTestId("launcher");
  const project = launcher.getByRole("combobox", { name: "プロジェクト" });
  const button = launcher.getByRole("button", { name: /Start Session/u });
  await project.fill(cockpit.directory);
  await launcher.getByLabel("セッション名").fill("test");
  await expect(button).toBeEnabled();
  const colors = async (): Promise<{ background: string; foreground: string; opacity: number; accent: string; contrast: number }> => button.evaluate((node) => {
    const style = window.getComputedStyle(node);
    const probe = document.createElement("span"); probe.style.background = "var(--accent)"; node.append(probe);
    const accent = window.getComputedStyle(probe).backgroundColor; probe.remove();
    const luminance = (color: string): number => {
      const rgb = color.match(/[\d.]+/gu)!.slice(0, 3).map(Number).map((value) => {
        const channel = value / 255; return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const light = luminance(style.backgroundColor); const dark = luminance(style.color);
    return { background: style.backgroundColor, foreground: style.color, opacity: Number(style.opacity), accent,
      contrast: (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05) };
  });
  const enabled = await colors();
  expect(enabled.background).toBe(enabled.accent);
  expect(enabled.contrast).toBeGreaterThanOrEqual(4.5);
  expect(enabled.opacity).toBe(1);
  await button.hover();
  const hovered = await colors();
  expect(hovered.background).toBe(enabled.accent);
  expect(hovered.foreground).toBe(enabled.foreground);
  expect(hovered.contrast).toBeGreaterThanOrEqual(4.5);
  await button.focus(); await expect(button).toBeFocused();
  await launcher.screenshot({ path: testInfo.outputPath("launcher-enabled.png") });
  await project.fill("");
  await expect(button).toBeDisabled();
  const disabled = await colors();
  expect(disabled.background).toBe(enabled.accent);
  expect(disabled.opacity).toBeLessThan(enabled.opacity);
  await launcher.screenshot({ path: testInfo.outputPath("launcher-disabled.png") });
});

test("local HTML and relative assets render in a sandbox with no Cockpit or Node API", async ({ cockpit }, testInfo) => {
  const { directory, page } = cockpit;
  const file = join(directory, "sample page.html");
  await writeFile(join(directory, "style.css"), "body{color:rgb(12, 34, 56)}");
  await writeFile(file, "<link rel='stylesheet' href='style.css'><h1>Actual HTML</h1><button onclick='this.textContent=\"Clicked\"'>Try</button>");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Actual HTML");
  expect(await cockpit.guest(id, "[typeof window.cockpit,typeof require,getComputedStyle(document.body).color]")).toEqual(["undefined", "undefined", "rgb(12, 34, 56)"]);
  await cockpit.guest(id, "document.querySelector('button').click()");
  expect(await guestText(cockpit, id)).toContain("Clicked");
  expect(await cockpit.app.evaluate(({ ipcMain, webContents }, id) => {
    const guest = webContents.getAllWebContents().find((contents) => contents.getURL().includes(id))!;
    try { ipcMain.emit("cockpit:pty-write", { sender: guest, senderFrame: guest.mainFrame }, { sessionId: "fake", data: "blocked" }); return false; }
    catch { return true; }
  }, id)).toBe(true);
  await expect(page.getByRole("alert")).toHaveCount(0);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("native-preview.png"), Buffer.from(png, "base64"));
});

test("visual comparison keeps the saved appearance and highlights changes without an AI request", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "visual-review.html");
  const html = (color: string, title: string): string => `<style>body{margin:0;padding:32px;background:#fff;color:#183c2c;font:16px sans-serif}h1{font-size:30px}section{height:130px;background:${color};padding:24px;color:white}</style><h1>${title}</h1><section>Review this banner and the space around it.</section><p>The remaining page stays the same.</p>`;
  await writeFile(file, html("#245536", "Original design"));
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Original design");
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await writeFile(file, html("#254da0", "Updated design"));
  await expect.poll(() => guestText(cockpit, id)).toContain("Updated design");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "画像", exact: true }).click();
  const tabId = (await cockpit.snapshot()).tabId;
  const wrongTab = await cockpit.page.evaluate((targetId) => window.cockpit!.preview!.request({ action: "capture", tabId: "other-tab", targetId }), id);
  expect(wrongTab.ok).toBe(false);
  await expect.poll(() => cockpit.page.evaluate(async ({ tabId, targetId }) => (await window.cockpit!.preview!.request({ action: "capture", tabId, targetId })).ok, { tabId, targetId: id })).toBe(false);
  await expect(dialog.getByAltText("変更前のプレビュー")).toBeVisible();
  await expect(dialog.getByAltText("変更後のプレビュー")).toBeVisible();
  await expect.poll(() => dialog.getByTestId("visual-diff-region").count()).toBeGreaterThan(0);
  await dialog.getByRole("button",{name:"次の差分"}).click();
  await expect(dialog.locator(".visual-diff-region[data-current]")).toHaveCount(2);
  const images = await dialog.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")));
  expect(images[0] === images[1]).toBe(false);
  await dialog.screenshot({ path: testInfo.outputPath("visual-comparison-desktop.png") });
  await dialog.getByLabel("変更箇所を強調", { exact: true }).uncheck();
  await expect(dialog.getByTestId("visual-diff-region")).toHaveCount(0);
  await dialog.getByLabel("変更箇所を強調", { exact: true }).check();
  await expect.poll(() => dialog.getByTestId("visual-diff-region").count()).toBeGreaterThan(0);
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("visual-comparison-390.png") });
  await cockpit.page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
});

test("Markdown comparisons work and changed viewport sizes never produce misleading highlights", async ({ cockpit }) => {
  const file = join(cockpit.directory, "sample-agreement.md");
  await writeFile(file, "# Sample agreement\n\nDelivery: 30 days.\n\nOther terms stay the same.");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("30 days");
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await writeFile(file, "# Sample agreement\n\nDelivery: 45 days.\n\nOther terms stay the same.");
  await expect.poll(() => guestText(cockpit, id)).toContain("45 days");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("visual-comparison")).toBeVisible();
  await cockpit.page.getByTestId("visual-comparison").getByRole("button", { name: "画像", exact: true }).click();
  await expect.poll(() => cockpit.page.getByTestId("visual-diff-region").count()).toBeGreaterThan(0);
  await cockpit.page.getByRole("button", { name: "比較を閉じる", exact: true }).click();
  await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 960));
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("visual-comparison")).toBeVisible();
  await cockpit.page.getByTestId("visual-comparison").getByRole("button", { name: "画像", exact: true }).click();
  await expect(cockpit.page.getByLabel("変更箇所を強調", { exact: true })).toBeDisabled();
  await expect(cockpit.page.getByTestId("visual-diff-region")).toHaveCount(0);
});

test("saving a baseline in a narrow window does not change the preview size or invent differences", async ({ cockpit }) => {
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  const file = join(cockpit.directory, "unchanged.html"); await writeFile(file, "<h1>Unchanged page</h1><p>Same layout and content.</p>");
  const id = await cockpit.add(file); await expect.poll(() => guestText(cockpit, id)).toContain("Unchanged page");
  const dimensions = await cockpit.guest(id, "[innerWidth,innerHeight]");
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  expect(await cockpit.guest(id, "[innerWidth,innerHeight]")).toEqual(dimensions);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison"); await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "画像", exact: true }).click();
  await expect(dialog.getByLabel("変更箇所を強調", { exact: true })).toBeEnabled();
  await expect(dialog.getByTestId("visual-diff-region")).toHaveCount(0);
});

test("SVG stroke-only changes are included in page highlights", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "ring-review.html");
  const html = (color: string): string => `<style>body{margin:0;padding:24px;background:white}svg{width:240px;height:240px}circle{fill:none;stroke:${color};stroke-width:9}</style><svg viewBox='0 0 240 240'><circle cx='120' cy='120' r='100'/></svg><p>Unchanged content</p>`;
  await writeFile(file, html("#d9f279"));
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await writeFile(file, html("#bce3ff"));
  await expect.poll(() => cockpit.guest(id, "getComputedStyle(document.querySelector('circle')).stroke")).toBe("rgb(188, 227, 255)");
  const tabId = (await cockpit.snapshot()).tabId;
  const result = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId, baseline: false }), { tabId, targetId: id });
  expect(result.ok && result.capture?.page?.changedElements).toBe(1);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  let png = "";
  await expect.poll(async () => {
    try {
      png = await cockpit.app.evaluate(async ({ BrowserWindow }) => {
        const views = BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x);
        return (await (views[1] as Electron.WebContentsView).webContents.capturePage()).toPNG().toString("base64");
      }); return png.length;
    } catch { return 0; }
  }).toBeGreaterThan(100);
  await writeFile(testInfo.outputPath("svg-ring-highlight.png"), Buffer.from(png, "base64"));
});

test("file updates retain the first automatic baseline without a manual save", async ({ cockpit }) => {
  const file = join(cockpit.directory, "automatic-review.html");
  await writeFile(file, "<h1>First automatic version</h1><p>Initial page</p>");
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await writeFile(file, "<h1>Second automatic version</h1><p>Edited page</p>");
  await expect.poll(() => guestText(cockpit, id)).toContain("Second automatic version");
  await writeFile(file, "<h1>Third automatic version</h1><p>Edited page again</p>");
  await expect.poll(() => guestText(cockpit, id)).toContain("Third automatic version");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  const archives = await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x).map((view) => (view as Electron.WebContentsView).webContents.getURL()));
  expect(await readFile(fileURLToPath(archives[0]), "utf8")).toContain("First automatic version");
  expect(await readFile(fileURLToPath(archives[1]), "utf8")).toContain("Third automatic version");
});

test("localhost DOM updates keep the automatic baseline and a manual save can replace it", async ({ cockpit }) => {
  cockpit.setHtml("<h1>Original development version</h1>");
  await cockpit.add(cockpit.url);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  const update = (text: string) => cockpit.app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((wc) => wc.getURL() === input.url)!;
    await guest.executeJavaScript(`document.querySelector('h1').textContent=${JSON.stringify(input.text)}`);
  }, { url: cockpit.url, text });
  const beforeText = async () => {
    const url = await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x).map((view) => (view as Electron.WebContentsView).webContents.getURL())[0]);
    return readFile(fileURLToPath(url), "utf8");
  };
  await update("First development update");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  expect(await beforeText()).toContain("Original development version");
  await cockpit.page.getByRole("button", { name: "比較を閉じる", exact: true }).click();
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await update("Second development update");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  expect(await beforeText()).toContain("First development update");
});

test("version history deduplicates, keeps three generations, compares selected versions and releases closed views", async ({ cockpit }, testInfo) => {
  test.setTimeout(60_000);
  const file = join(cockpit.directory, "version-history.html");
  const html = (version: number) => `<style>body{background:white;padding:20px;font:20px sans-serif}</style><h1>Version ${version}</h1><p>Review saved appearances.</p>`;
  await writeFile(file, html(1));
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  const tabId = (await cockpit.snapshot()).tabId;
  const history = () => cockpit.page.evaluate(async ({ tabId, targetId }) => {
    const result = await window.cockpit!.preview!.request({ action: "history", tabId, targetId });
    return result.ok ? result.versions ?? [] : [];
  }, { tabId, targetId: id });
  const first = (await history())[0];
  const compare = async () => {
    await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
    await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  };
  const close = () => cockpit.page.getByRole("button", { name: "比較を閉じる", exact: true }).click();
  const archivePaths = () => cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x).map((view) => (view as Electron.WebContentsView).webContents.getURL()));
  await writeFile(file, html(2)); await expect.poll(() => guestText(cockpit, id)).toContain("Version 2");
  await compare();
  const originalPath = fileURLToPath((await archivePaths())[0]);
  await close(); await compare();
  expect(await history()).toHaveLength(2);
  await close();
  await expect.poll(async () => (await archivePaths()).length).toBe(0);
  await writeFile(file, html(3)); await expect.poll(() => guestText(cockpit, id)).toContain("Version 3");
  await compare();
  const versions = await history(); expect(versions).toHaveLength(3);
  await cockpit.page.getByLabel("左の版", { exact: true }).selectOption(versions[1].id);
  await expect(cockpit.page.getByLabel("左の版", { exact: true })).toHaveValue(versions[1].id);
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  expect(await readFile(fileURLToPath((await archivePaths())[0]), "utf8")).toContain("Version 2");
  expect(await readFile(fileURLToPath((await archivePaths())[1]), "utf8")).toContain("Version 3");
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  expect(await cockpit.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await cockpit.page.getByTestId("visual-comparison").screenshot({ path: testInfo.outputPath("history-390.png") });
  await close();
  await writeFile(file, html(4)); await expect.poll(() => guestText(cockpit, id)).toContain("Version 4");
  await compare();
  const remaining = await history(); expect(remaining).toHaveLength(3);
  expect(remaining.map((version) => version.sequence)).toEqual([2, 3, 4]);
  await expect(cockpit.page.getByLabel("左の版", { exact: true }).getByRole("option")).toHaveCount(3);
  const rejected = await cockpit.page.evaluate(({ tabId, targetId, beforeId, afterId }) => window.cockpit!.preview!.request({ action: "compare-versions", tabId, targetId, beforeId, afterId }), { tabId, targetId: id, beforeId: first.id, afterId: remaining[2].id });
  expect(rejected.ok).toBe(false);
  await expect.poll(async () => { try { await access(originalPath); return true; } catch { return false; } }).toBe(false);
  const files = await readdir(dirname(fileURLToPath((await archivePaths())[0])));
  expect(files.filter((name) => name.endsWith(".mhtml"))).toHaveLength(3);
  expect(files.filter((name) => name.startsWith("page-") && name.endsWith(".png"))).toHaveLength(3);
});

test("page highlights exclude unchanged content displaced by a new paragraph", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "flow-review.html");
  const html = (added: string): string => `<style>body{font:18px sans-serif}p{background:#eee;padding:12px}</style><h1>Unchanged heading</h1>${added}<p>First unchanged paragraph</p><p>Second unchanged paragraph</p><p>Third unchanged paragraph</p>`;
  await writeFile(file, html(""));
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await writeFile(file, html("<p>Only this paragraph was added. It takes space and shifts the rest of the page.</p>"));
  await expect.poll(() => guestText(cockpit, id)).toContain("Only this paragraph");
  const result = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId, baseline: false }), { tabId: (await cockpit.snapshot()).tabId, targetId: id });
  expect(result.ok && result.capture?.page?.changedElements).toBe(1);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  let captures: string[] = [];
  await expect.poll(async () => {
    try {
      captures = await cockpit.app.evaluate(async ({ BrowserWindow }) => {
        const views = BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x);
        return Promise.all(views.map(async (view) => (await (view as Electron.WebContentsView).webContents.capturePage()).toPNG().toString("base64")));
      });
      return captures.length === 2 && captures.every((png) => png.length > 100);
    } catch { return false; }
  }).toBe(true);
  for (const [index, png] of captures.entries()) await writeFile(testInfo.outputPath(`paragraph-diff-${index}.png`), Buffer.from(png, "base64"));
});

test("an image link with a spaced path opens automatically after startup documents", async ({ cockpit }) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  await mkdir(join(cockpit.directory, "output"));
  await writeFile(join(cockpit.directory, "README.md"), "# Instructions");
  await writeFile(join(cockpit.directory, "output", "earlier.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>');
  await writeFile(join(cockpit.directory, "output", "cover image.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="green"/></svg>');
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data: "Reading README.md\r\nCreated: output/earlier.svg\r\n![Generated cover](output/cover%20image.svg)\r\n" });
  await expect(cockpit.page.getByRole("tab", { name: "cover image.svg", exact: true })).toHaveAttribute("aria-selected", "true");
  const image = (await cockpit.snapshot()).targets[0];
  await expect.poll(async () => { try { return await cockpit.guest(image.id, "document.querySelector('img')?.naturalWidth"); } catch { return 0; } }).toBe(320);
  expect((await cockpit.snapshot()).targets.map((target) => target.name)).toEqual(["cover image.svg"]);
});

for (const wrapped of [false, true]) test(`explicit file delivery opens spaced Japanese Markdown${wrapped ? " across streamed wrapped lines" : " without quotes"}`, async ({ cockpit }, testInfo) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  const relative = "clients/20261029_Sample Leaf Japan/01_編集元/記事取込/確認依頼_20261029.md";
  const file = join(cockpit.directory, relative);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "# 記事の確認依頼\n\n生成した文書をここで確認できます。", "utf8");
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  const send = async (data: string): Promise<void> => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
  await send("記事の確認内容をまとめました。\r\n\r\n");
  if (wrapped) {
    await send("ファイル: \u001b[36mclients/20261029_Sample Leaf\u001b[0m\r\n");
    expect((await cockpit.snapshot()).targets).toEqual([]);
    await send(" Japan/01_編集元/記事取込/確認依頼_");
    expect((await cockpit.snapshot()).targets).toEqual([]);
    await send("20261029.md\r\n\r\nあなた待ち\r\n");
  } else await send(`ファイル: ${relative}\r\n`);
  await expect(cockpit.page.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(cockpit.page.getByRole("tab", { name: "確認依頼_20261029.md", exact: true })).toHaveAttribute("aria-selected", "true");
  const target = (await cockpit.snapshot()).targets[0];
  expect(target.source.replaceAll("\\", "/")).toBe(file.replaceAll("\\", "/"));
  await expect.poll(() => guestText(cockpit, target.id)).toContain("生成した文書をここで確認できます。");
  await expect(cockpit.page.getByText("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。", { exact: true })).toHaveCount(0);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("delivered-markdown.png"), Buffer.from(png, "base64"));
});

for (const format of ["markdown", "rendered", "osc-wrapped", "dismissed", "claude-image", "claude-image-home"] as const) test(`delivered image opens beside a manually selected document: ${format}`, async ({ cockpit }, testInfo) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  await mkdir(join(cockpit.directory, "proof"));
  const relative = "proof/reported-file-preview.png", file = join(cockpit.directory, relative);
  await writeFile(file, await pngFixture(cockpit.app));
  const context = join(cockpit.directory, "AGENTS.md");
  await writeFile(context, "# Currently selected instructions", "utf8");
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  const send = async (data: string): Promise<void> => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
  await cockpit.add(context);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await send(`Reading ${relative}\r\n`);
  await cockpit.page.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
  await expect(cockpit.page.getByRole("button", { name: relative, exact: true })).toBeVisible();
  await expect(cockpit.page.getByRole("tab", { name: "AGENTS.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await cockpit.page.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
  const escape = String.fromCharCode(27), bell = String.fromCharCode(7);
  const output = format === "markdown" ? `[目視した表示画像](${relative})\r\n`
    : format === "claude-image" || format === "claude-image-home" ? `› [image] ${format === "claude-image-home" ? `~/${relativePath(dirname(cockpit.directory), file).replaceAll("\\", "/")}` : relative} (258.1KB)\r\n`
    : format === "osc-wrapped" ? `${escape}]8;;file:///${file.replaceAll("\\", "/").replace(/^\//u, "")}${bell}目視した表示画像\r\n (${relative})${escape}]8;;${bell}\r\n`
    : "  目視した表示画像 (proof/reported-file-\r\n  preview.png)\r\n";
  if (format === "dismissed") {
    await cockpit.page.getByRole("button", { name: "AGENTS.mdを閉じる", exact: true }).click();
    await expect.poll(async () => (await cockpit.snapshot()).targets.length).toBe(0);
    await cockpit.page.getByTestId("preview-toggle").click();
  }
  await send(output.slice(0, 20));
  await send(output.slice(20) + (format === "dismissed" ? "proof/missing.png\r\n" : ""));
  if (format === "dismissed") {
    await expect(cockpit.page.getByText("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。", { exact: true })).toHaveCount(1);
    await expect(cockpit.page.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
    expect((await cockpit.snapshot()).targets).toEqual([]);
    return;
  }
  await expect(cockpit.page.getByRole("tab", { name: "reported-file-preview.png", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(cockpit.page.getByRole("tab", { name: "AGENTS.md", exact: true })).toHaveAttribute("aria-selected", "false");
  await expect(cockpit.page.getByRole("button", { name: "基準を保存", exact: true })).toBeEnabled();
  const target = (await cockpit.snapshot()).targets.find((target) => target.name === "reported-file-preview.png")!;
  await expect.poll(async () => {
    try { return await cockpit.guest(target.id, "[document.querySelector('img')?.naturalWidth,document.querySelector('img')?.naturalHeight]"); }
    catch { return null; }
  }).toEqual([320, 200]);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }, id) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().includes(id)) as Electron.WebContentsView;
    if (view.getBounds().width < 100) throw new Error("Native preview is not presented");
    return (await view.webContents.capturePage()).toPNG().toString("base64");
  }, target.id);
  await writeFile(testInfo.outputPath("delivered-image.png"), Buffer.from(png, "base64"));
});

test("reported Claude image delivery opens the original image without deploying", async ({ cockpit }, testInfo) => {
  const file = process.env.COCKPIT_DELIVERED_IMAGE_FILE, directory = process.env.COCKPIT_DELIVERED_IMAGE_CWD;
  test.skip(!file || !directory, "Requires an explicitly supplied read-only reported image");
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(directory!);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async id => (await window.cockpit!.getBootstrap()).workspace.sessions.some(session => session.id === id), sessionId)).toBe(true);
  const source = `~\\${relativePath(homedir(), file!).replaceAll("/", "\\")}`;
  await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data: `› [image] ${source} (258.1KB)\r\n` });
  const relative=relativePath(directory!,file!);
  if(relative.startsWith("..") || relative.includes(":")){
    const choice=cockpit.page.getByRole("button",{name:/作業フォルダ外のファイルを開く/u});
    await expect(terminal.locator(".xterm-rows")).toContainText(basename(file!));
    await cockpit.page.getByRole("button",{name:"画面の資料を開く"}).click();
    await expect(choice).toContainText(file!);
    expect((await cockpit.snapshot()).targets).toEqual([]);
    await choice.click();
  }
  await expect(cockpit.page.getByRole("tab", { name: basename(file!), exact: true })).toHaveAttribute("aria-selected", "true");
  const target = (await cockpit.snapshot()).targets.find(target => target.name === basename(file!))!;
  const size = await cockpit.app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), file!);
  await expect.poll(async () => { try { return await cockpit.guest(target.id, "[document.querySelector('img')?.naturalWidth, document.querySelector('img')?.naturalHeight]"); } catch { return null; } }).toEqual([size.width, size.height]);
  let png = "";
  await expect.poll(async () => {
    const capture = await cockpit.app.evaluate(async ({ BrowserWindow }, id) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().includes(id)) as Electron.WebContentsView;
    if (view.getBounds().width < 100) throw Error("Reported image is not presented");
    const image = await view.webContents.capturePage(), pixels = image.toBitmap();
    let colorfulPixels = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const channels = [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
      if (Math.max(...channels) > 80 && Math.max(...channels) - Math.min(...channels) > 35) colorfulPixels++;
    }
    return { png: image.toPNG().toString("base64"), colorfulPixels };
    }, target.id);
    png = capture.png;
    return capture.colorfulPixels;
  }).toBeGreaterThan(1000);
  await writeFile(testInfo.outputPath("reported-original-image.png"), Buffer.from(png, "base64"));
});

test("generated PDF and image output follow automatically while manual selection stays selected", async ({ cockpit }) => {
  test.setTimeout(45_000);
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  await writeFile(join(cockpit.directory, "result.md"), "# First result");
  const content = "BT /F1 24 Tf 45 740 Td (Generated PDF artifact) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n"; const offsets: number[] = [];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  await writeFile(join(cockpit.directory, "generated.pdf"), pdf);
  for (const name of ["first.svg", "second.svg"]) await writeFile(join(cockpit.directory, name), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="green"/></svg>');
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  const send = async (data: string): Promise<void> => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
  await send("Reading first.svg\r\nRead generated.pdf\r\n");
  await cockpit.page.getByTestId("preview-toggle").click();
  await expect(cockpit.page.getByRole("button", { name: "first.svg", exact: true })).toBeVisible();
  expect((await cockpit.snapshot()).targets).toEqual([]);
  // A user choosing a document keeps control until they dismiss the picker.
  const picker=cockpit.page.getByRole("dialog",{name:"ファイル・URLを追加"});
  await expect(picker).toBeVisible();
  await send("Created result.md\r\n");
  await expect(cockpit.page.getByTestId("preview-candidates")).toContainText("3");
  expect((await cockpit.snapshot()).targets).toEqual([]);
  await picker.getByRole("button",{name:"閉じる",exact:true}).click();
  await expect(cockpit.page.getByRole("tab", { name: "result.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await send("Created first.svg\r\n");
  await expect(cockpit.page.getByRole("tab", { name: "first.svg", exact: true })).toHaveAttribute("aria-selected", "true");
  await send("Saved generated.pdf\r\n");
  await expect(cockpit.page.getByRole("tab", { name: "generated.pdf", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => cockpit.app.evaluate(async ({ webContents }) => {
    const document = webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"));
    const frame = document?.mainFrame.framesInSubtree.find((frame) => frame.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    return frame ? frame.executeJavaScript("Boolean(document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('embed'))") : false;
  })).toBe(true);
  await cockpit.page.getByRole("tab", { name: "result.md", exact: true }).click();
  await send("Created second.svg\r\n");
  await cockpit.page.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
  await expect(cockpit.page.getByRole("button", { name: /second\.svg/u })).toBeVisible();
  await expect(cockpit.page.getByRole("tab", { name: "result.md", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("legacy context selections yield to images and explicit context choices survive reload", async ({ cockpit }) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  await writeFile(join(cockpit.directory, "README.md"), "# Instructions");
  for (const name of ["generated.svg", "later.svg"]) await writeFile(join(cockpit.directory, name), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"/>');
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await cockpit.add(join(cockpit.directory, "README.md"));
  const tabId = (await cockpit.snapshot()).tabId;
  await expect.poll(async () => {
    const workspace = JSON.parse(await readFile(join(cockpit.directory, "session.json"), "utf8")) as { sessions: Array<{ id: string }> };
    return workspace.sessions.some((session) => session.id === sessionId);
  }).toBe(true);
  // Before this change, automatic and manual legacy selections had no separate flag.
  await cockpit.page.evaluate((tabId) => window.localStorage.removeItem(`cockpit.previewManualSelection.${tabId}`), tabId);
  await cockpit.page.reload();
  await expect(cockpit.page.getByRole("tab", { name: "README.md", exact: true })).toHaveAttribute("aria-selected", "true");
  const send = async (data: string): Promise<void> => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
  await send("Generated generated.svg\r\n");
  await expect(cockpit.page.getByRole("tab", { name: "generated.svg", exact: true })).toHaveAttribute("aria-selected", "true");
  expect((await cockpit.snapshot()).targets).toHaveLength(2);
  await cockpit.page.getByRole("tab", { name: "README.md", exact: true }).click();
  await expect.poll(() => cockpit.page.evaluate((tabId) => window.localStorage.getItem(`cockpit.previewManualSelection.${tabId}`), tabId)).toBe("true");
  await cockpit.page.reload();
  await expect(cockpit.page.getByRole("tab", { name: "README.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await send("Generated later.svg\r\n");
  await cockpit.page.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
  await expect(cockpit.page.getByRole("button", { name: "later.svg", exact: true })).toBeVisible();
  await expect(cockpit.page.getByRole("tab", { name: "README.md", exact: true })).toHaveAttribute("aria-selected", "true");
});

const correctnessCases = [
  { name: "unchanged page", before: '<p id="keep">UNCHANGED</p>', after: '<p id="keep">UNCHANGED</p>', left: [], right: [] },
  { name: "text replacement with reflow", before: '<p id="edit">OLD_TEXT</p><p id="keep">UNCHANGED</p>', after: '<p id="edit">NEW_TEXT with a longer sentence that wraps across the available space and shifts the unchanged paragraph below it.</p><p id="keep">UNCHANGED</p>', left: ["edit"], right: ["edit"] },
  { name: "preformatted whitespace", before: '<pre id="edit">A  B\nC</pre>', after: '<pre id="edit">A    B\nC</pre>', left: ["edit"], right: ["edit"] },
  { name: "Japanese full width space", before: '<p id="edit">甲　乙</p>', after: '<p id="edit">甲 乙</p>', left: ["edit"], right: ["edit"] },
  { name: "change beyond the start of a long paragraph", before: `<p id="edit">${"word ".repeat(400)}OLD_END</p>`, after: `<p id="edit">${"word ".repeat(400)}NEW_END</p>`, left: ["edit"], right: ["edit"] },
  { name: "SVG geometry only", before: '<svg width="120" height="100"><circle id="shape" cx="60" cy="50" r="20" fill="green"/></svg>', after: '<svg width="120" height="100"><circle id="shape" cx="60" cy="50" r="30" fill="green"/></svg>', left: ["shape"], right: ["shape"] },
  { name: "paragraph insertion", before: '<p id="keep">UNCHANGED</p>', after: '<p id="added">ADDED_TEXT</p><p id="keep">UNCHANGED</p>', left: [], right: ["added"] },
  { name: "insertion that creates a scrollbar", before: '<p id="keep">UNCHANGED</p>', after: '<section id="added" style="height:1500px;background:#ddd">ADDED_TEXT</section><p id="keep">UNCHANGED</p>', left: [], right: ["added"] },
  { name: "paragraph deletion", before: '<p id="removed">REMOVED_TEXT</p><p id="keep">UNCHANGED</p>', after: '<p id="keep">UNCHANGED</p>', left: ["removed"], right: [] },
  { name: "CSS width only", before: '<div id="box" style="width:120px;height:40px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', after: '<div id="box" style="width:200px;height:40px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', left: ["box"], right: ["box"] },
  { name: "CSS height only", before: '<div id="box" style="width:120px;height:40px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', after: '<div id="box" style="width:120px;height:80px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', left: ["box"], right: ["box"] },
  { name: "CSS position only", before: '<div id="box" style="position:relative;left:0px;width:120px;height:40px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', after: '<div id="box" style="position:relative;left:30px;width:120px;height:40px;background:#ddd">BOX</div><p id="keep">UNCHANGED</p>', left: ["box"], right: ["box"] },
  { name: "table cell replacement", before: '<table><tr><td id="edit">OLD_CELL</td><td id="keep">UNCHANGED</td></tr></table>', after: '<table><tr><td id="edit">NEW_CELL</td><td id="keep">UNCHANGED</td></tr></table>', left: ["edit"], right: ["edit"] },
  { name: "paragraph reorder", before: '<p id="a">FIRST</p><p id="b">SECOND</p><p id="c">THIRD</p>', after: '<p id="c">THIRD</p><p id="a">FIRST</p><p id="b">SECOND</p>', left: ["c"], right: ["c"] },
];

for (const scenario of correctnessCases) test(`comparison correctness: ${scenario.name}`, async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "known-changes.html");
  const html = (body: string): string => `<style>body{font:18px sans-serif;background:white;color:black}p{margin:12px 0}table{border-collapse:collapse}td{padding:8px}</style>${body}`;
  await writeFile(file, html(scenario.before));
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  const normalized = await cockpit.guest(id, `({before:new DOMParser().parseFromString(${JSON.stringify(html(scenario.before))},'text/html').body.innerHTML,after:new DOMParser().parseFromString(${JSON.stringify(html(scenario.after))},'text/html').body.innerHTML})`) as { before: string; after: string };
  if (scenario.before !== scenario.after) {
    const revision = (await cockpit.snapshot()).targets[0].revision;
    await writeFile(file, html(scenario.after));
    await expect.poll(async () => (await cockpit.snapshot()).targets[0].revision).toBeGreaterThan(revision);
    await expect.poll(() => cockpit.guest(id, "document.body.innerHTML")).toBe(normalized.after);
  }
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  const sides = await cockpit.app.evaluate(async ({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x);
    return Promise.all(views.map(async (view) => {
      const inspector = (view as Electron.WebContentsView).webContents.debugger;
      inspector.attach("1.3");
      try {
        // Inspect the rendered archive without enabling its disabled JavaScript.
        interface Node { nodeId: number; nodeName: string; nodeType: number; attributes?: string[]; children?: Node[] }
        await inspector.sendCommand("DOM.enable"); await inspector.sendCommand("CSS.enable");
        const document = await inspector.sendCommand("DOM.getDocument", { depth: -1 }) as { root: Node };
        const flatten = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(flatten)];
        const body = flatten(document.root).find((node) => node.nodeName === "BODY")!;
        const html = await inspector.sendCommand("DOM.getOuterHTML", { nodeId: body.nodeId }) as { outerHTML: string };
        const outlined: string[] = [];
        for (const node of flatten(body).filter((node) => node.nodeType === 1)) {
          const css = await inspector.sendCommand("CSS.getComputedStyleForNode", { nodeId: node.nodeId }) as { computedStyle: Array<{ name: string; value: string }> };
          if (css.computedStyle.some((style) => style.name === "outline-color" && style.value === "rgb(245, 166, 35)") && css.computedStyle.some((style) => style.name === "outline-width" && style.value === "2px")) {
            const index = node.attributes?.indexOf("id") ?? -1; outlined.push(index >= 0 ? node.attributes![index + 1] : "");
          }
        }
        return { html: html.outerHTML, outlined };
      } finally { inspector.detach(); }
    }));
  });
  expect(sides).toHaveLength(2);
  expect(sides[0].html).toContain(normalized.before);
  expect(sides[1].html).toContain(normalized.after);
  expect(sides[0].outlined).toEqual(scenario.left);
  expect(sides[1].outlined).toEqual(scenario.right);
  await writeFile(testInfo.outputPath("expected-and-observed.json"), JSON.stringify({ expected: scenario, observed: sides }, null, 2), "utf8");
});

test("relative artifacts automatically open from each CLI directory and never replace the selected preview", async ({ cockpit }) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  for (const label of ["a", "b"]) {
    const root = join(cockpit.directory, `project-${label}`);
    await mkdir(join(root, "preview"), { recursive: true }); await mkdir(join(root, "output"), { recursive: true });
    await mkdir(join(root, "src", "electron"), { recursive: true });
    await writeFile(join(root, "preview", "index.html"), `<h1>Project ${label}</h1>`);
    await writeFile(join(root, "output", "report.pdf"), "%PDF-1.4\nfixture");
    await writeFile(join(root, "src", "electron", "preview-files.ts"), "export {};");
    if (label === "b") await cockpit.page.getByRole("button", { name: "新規タブ", exact: true }).click();
    const launcher = cockpit.page.getByTestId("launcher").filter({ visible: true });
    await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(root);
    await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
    await launcher.getByRole("button", { name: /Start Session/u }).click();
    const terminal = cockpit.page.getByTestId(/^terminal-/u).filter({ visible: true }); await expect(terminal).toBeVisible();
    const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
    await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
    const send = async (data: string): Promise<void> => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
    await send("Created: preview/in"); await send("dex.html\r\noutput/report.pdf\r\nsrc/electron/preview-files.ts\r\n");
    const active = cockpit.page.locator("[data-active-tab-panel]");
    await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(active.getByRole("tab", { name: "preview · /", exact: true })).toBeVisible();
    const tabId = (await active.getAttribute("data-tab-panel-id"))!;
    const result = await cockpit.page.evaluate((tabId) => window.cockpit!.preview!.request({ action: "list", tabId }), tabId);
    expect(result.ok && result.value.targets[0].source).toBe(join(root, "preview", "index.html"));
    expect(result.ok && result.value.targets[0].siteRoot).toBe(join(root, "preview"));
    await send("Next file: output/report.pdf\r\nMissing: output/missing.pdf\r\n");
    await active.getByRole("button", { name: "プレビュー対象を追加", exact: true }).click();
    await expect(active.getByText("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。", { exact: true })).toBeVisible();
    await expect(active.getByRole("tab", { name: "preview · /", exact: true })).toHaveAttribute("aria-selected", "true");
    const wrongTab = await cockpit.page.evaluate((sessionId) => window.cockpit!.preview!.request({ action: "discover", tabId: "other-tab", sessionId, paths: ["preview/index.html"] }), sessionId);
    expect(wrongTab.ok && wrongTab.discovery?.files).toEqual([]);
    await active.getByRole("button", { name: "閉じる", exact: true }).click();
  }
});

test("project context output is skipped so the first generated artifact opens instead", async ({ cockpit },info) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  const root = join(cockpit.directory, "project");
  await mkdir(join(root, "output"), { recursive: true });
  for (const name of ["AGENTS.md", "Claude.md", "DESIGN.md", "README.md", "SKILL.md"]) await writeFile(join(root, name), "# Project instructions");
  await writeFile(join(root, "notes.txt"), "Read <b>literally</b>");
  await writeFile(join(root, "output", "result.html"), "<h1>Generated result</h1>");
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(root);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u).filter({ visible: true }); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), {
    sessionId, data: "Reading: AGENTS.md\r\nClaude.md\r\nDESIGN.md\r\nREADME.md\r\nSKILL.md\r\nCreated: output/result.html\r\n",
  });
  const active = cockpit.page.locator("[data-active-tab-panel]");
  await expect(active.getByRole("tab", { name: "result.html", exact: true })).toBeVisible();
  const snapshot = await cockpit.snapshot();
  expect(snapshot.targets.map((target) => target.source)).toEqual([join(root, "output", "result.html")]);
  await active.getByTestId("preview-toggle").click();
  await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), {
    sessionId, data: "Reading notes.txt\r\n",
  });
  await expect(active.getByTestId("preview-candidates")).toContainText("6");
  await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded","false");
  await active.getByTestId("preview-candidates").click();
  const chooser=active.locator(".preview-chooser");
  await expect(chooser.getByText("README.md",{exact:true})).toBeVisible();
  await cockpit.page.screenshot({path:info.outputPath("candidates.png")});
  await chooser.getByText("notes.txt",{exact:true}).click();
  await expect(active.getByRole("tab",{name:"notes.txt",exact:true})).toHaveAttribute("aria-selected","true");
  const note=(await cockpit.snapshot()).targets.find(item=>item.name==="notes.txt")!;
  await expect.poll(()=>guestText(cockpit,note.id)).toContain("Read <b>literally</b>");
});

test("project context documents remain available through manual preview", async ({ cockpit }) => {
  const source = join(cockpit.directory, "AGENTS.md");
  await writeFile(source, "# Project instructions\nOpen this document only when chosen.");
  const id = await cockpit.add(source);
  await expect.poll(() => guestText(cockpit, id)).toContain("Project instructions");
});

test("submitted context requests select the document and can reopen a dismissed preview", async ({ cockpit }) => {
  // Rejected PTY writes must not trigger a preview. Use a real isolated shell
  // with comment-only input so the request is accepted without running a CLI.
  test.setTimeout(60000);
  const command=process.platform==="darwin"?"shell":"powershell";
  const prefix=command==="shell"?": ":"# ";
  const root = join(cockpit.directory, "project"); await mkdir(root, { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "# Requested agent instructions");
  await writeFile(join(root, "DESIGN.md"), "# Requested design review");
  await writeFile(join(root, "result.html"), "<h1>Generated result</h1>");
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(root);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByTestId(`cli-option-${command}`).check();
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u).filter({ visible: true }); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(() => cockpit.page.evaluate(async (id) => (await window.cockpit!.getBootstrap()).workspace.sessions.some((session) => session.id === id), sessionId)).toBe(true);
  const active = cockpit.page.locator("[data-active-tab-panel]");
  await expect.poll(async () => (await readFile(join(cockpit.directory, "diagnostic.log"), "utf8")).includes('"bootstrapWritten":true'),{timeout:20000}).toBe(true);
  const output = (data: string) => cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data });
  const input = (data: string) => cockpit.page.evaluate(async (payload) => {
    window.cockpit!.writeSession(payload);
    await window.cockpit!.getBootstrap();
  }, { sessionId, data });
  // Even an imperative sentence in CLI output is not a submitted user request.
  await output("Startup instructions: Please review AGENTS.md\r\nCreated: result.html\r\n");
  await expect(active.getByRole("tab", { name: "result.html", exact: true })).toHaveAttribute("aria-selected", "true");
  const prompt = "AGENTS.mdを確認して";
  await input(prefix+prompt);
  await expect(active.getByRole("tab", { name: "result.html", exact: true })).toHaveAttribute("aria-selected", "true");
  await input("\r");
  await expect(active.getByRole("tab", { name: "AGENTS.md", exact: true })).toHaveAttribute("aria-selected", "true");
  const target = (await cockpit.snapshot()).targets.find((item) => item.name === "AGENTS.md")!;
  await expect.poll(() => guestText(cockpit, target.id)).toContain("Requested agent instructions");
  await writeFile(join(root, "AGENTS.md"), "# Updated agent instructions");
  await expect.poll(() => guestText(cockpit, target.id)).toContain("Updated agent instructions");
  await active.getByRole("button", { name: "プレビューを閉じる", exact: true }).click();
  await input(prefix+"AGENTS.mdは開かないで\r");
  await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
  await input(prefix+"AGENTS.mdを治して\r");
  await expect(active.getByRole("tab", { name: "AGENTS.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
  await active.getByRole("button", { name: "プレビューを閉じる", exact: true }).click();
  await input(prefix+"Please edit DESIGN.md\r");
  await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(active.getByRole("tab", { name: "DESIGN.md", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await readFile(join(cockpit.directory, "diagnostic.log"), "utf8")).not.toContain(prompt);
  expect(await readFile(join(cockpit.directory, "session.json"), "utf8")).not.toContain(prompt);
});

test("responsive HTML uses real CSS viewport sizes, preserves input and maps clicks through the scaled view", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "responsive.html");
  await writeFile(file, '<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#fff;color:#153d2a}h1{font:32px sans-serif}.phone{display:none}@media(max-width:600px){.phone{display:block}.desktop{display:none}}button{display:block;margin-top:24px;padding:16px}</style><h1>Responsive studio</h1><p class="desktop">Desktop navigation</p><p class="phone">Phone menu</p><input id="draft" value="Keep my input"><button onclick="this.textContent=\'Clicked at phone width\'">Try this button</button>');
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Responsive studio");
  await cockpit.guest(id, "document.querySelector('#draft').value='My unfinished edit'");
  await cockpit.page.getByRole("button", { name: "PC", exact: true }).click();
  await expect.poll(() => cockpit.guest(id, "[innerWidth,innerHeight,matchMedia('(max-width:600px)').matches]")).toEqual([1440, 900, false]);
  const capture = async (name: string): Promise<void> => {
    const png = await cockpit.app.evaluate(async ({ webContents }, id) => (await webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!.capturePage()).toPNG().toString("base64"), id);
    await writeFile(testInfo.outputPath(name), Buffer.from(png, "base64"));
  };
  await capture("desktop-1440.png");
  await cockpit.page.getByRole("button", { name: "スマホ", exact: true }).click();
  await expect.poll(() => cockpit.guest(id, "[innerWidth,innerHeight,matchMedia('(max-width:600px)').matches]")).toEqual([390, 844, true]);
  expect(await cockpit.guest(id, "document.querySelector('#draft').value")).toBe("My unfinished edit");
  expect(await cockpit.guest(id, "getComputedStyle(document.querySelector('.phone')).display")).toBe("block");
  await cockpit.app.evaluate(async ({ BrowserWindow }, id) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find((view) => 'webContents' in view && (view as Electron.WebContentsView).webContents.getURL().includes(id)) as Electron.WebContentsView;
    const point = await view.webContents.executeJavaScript("(()=>{const r=document.querySelector('button').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()") as {x:number;y:number};
    const bounds = view.getBounds(); const scale = Math.min(bounds.width / 390, bounds.height / 844);
    const coordinates = { x: Math.round(point.x * scale), y: Math.round(point.y * scale) };
    view.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...coordinates });
    view.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...coordinates });
  }, id);
  await expect.poll(() => guestText(cockpit, id)).toContain("Clicked at phone width");
  await capture("phone-390.png");
});

test("saved pages retain full before and after documents, scroll and highlight with matched widths", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "complete-review.html");
  const html = (name: string, color: string): string => `<style>body{margin:0;padding:24px;background:white;color:#123;font:24px sans-serif}section{height:1500px;background:${color}}</style><h1>${name} top</h1><section>Long page</section><h2>${name} bottom</h2><script>window.activeScript=true</script>`;
  await writeFile(file, html("Original", "#d9f279"));
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Original top");
  await cockpit.page.getByRole("button", { name: "PC", exact: true }).click();
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await writeFile(file, html("Updated", "#bce3ff"));
  await expect.poll(() => guestText(cockpit, id)).toContain("Updated top");
  await cockpit.page.getByRole("button", { name: "自動", exact: true }).click();
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByRole("button", { name: "ページ全体", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  await expect(dialog.getByLabel("変更箇所を強調", { exact: true })).toBeEnabled();
  await expect(dialog.getByText("変更した要素を囲んでいます。左右のページをスクロールできます。", { exact: true })).toBeVisible();
  const archives = await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
    .filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml"))
    .map((view) => ({ id: (view as Electron.WebContentsView).webContents.id, url: (view as Electron.WebContentsView).webContents.getURL(), x: view.getBounds().x }))
    .sort((left, right) => left.x - right.x));
  expect(archives).toHaveLength(2);
  expect(await readFile(fileURLToPath(archives[0].url), "utf8")).toContain("Original bottom");
  expect(await readFile(fileURLToPath(archives[1].url), "utf8")).toContain("Updated bottom");
  const capture = async (index: number): Promise<string> => {
    let image = "";
    await expect.poll(async () => {
      try { image = await cockpit.app.evaluate(async ({ webContents }, id) => (await webContents.fromId(id)!.capturePage()).toPNG().toString("base64"), archives[index].id); return image.length; }
      catch { return 0; }
    }).toBeGreaterThan(100);
    return image;
  };
  await writeFile(testInfo.outputPath("page-before-top.png"), Buffer.from(await capture(0), "base64"));
  const first = await capture(1);
  await writeFile(testInfo.outputPath("page-after-top.png"), Buffer.from(first, "base64"));
  await cockpit.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.sendInputEvent({ type: "mouseWheel", x: 100, y: 100, deltaX: 0, deltaY: -1800, canScroll: true }), archives[1].id);
  await expect.poll(() => capture(1)).not.toBe(first);
  await cockpit.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.scrollToBottom(), archives[1].id);
  let last = ""; let stable = 0;
  await expect.poll(async () => { const image = await capture(1); stable = image === last ? stable + 1 : 0; last = image; return stable; }).toBeGreaterThan(0);
  await writeFile(testInfo.outputPath("page-after-bottom.png"), Buffer.from(await capture(1), "base64"));
  await dialog.getByLabel("変更箇所を強調", { exact: true }).uncheck();
  await dialog.getByLabel("変更箇所を強調", { exact: true }).check();
  const tabId = (await cockpit.snapshot()).tabId;
  const foreign = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "review-pages", tabId, targetId, before: { x: 0, y: 0, width: 100, height: 100 }, after: { x: 0, y: 0, width: 100, height: 100 }, highlight: true }), { tabId: `${tabId}-other`, targetId: id });
  expect(foreign.ok).toBe(false);
  await cockpit.app.evaluate(({ webContents }, id) => {
    webContents.fromId(id)!.focus();
    webContents.fromId(id)!.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  }, archives[1].id);
  await expect(dialog).toHaveCount(0);
  await expect(cockpit.page.getByRole("button", { name: "自動", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("complete-page comparisons keep both native pages inside a narrow window", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "narrow-review.html");
  await writeFile(file, "<h1>Original narrow page</h1><p>Page content.</p>");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Original narrow page");
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await writeFile(file, "<h1>Updated narrow page</h1><p>Page content.</p>");
  await expect.poll(() => guestText(cockpit, id)).toContain("Updated narrow page");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  await expect.poll(() => cockpit.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]; const [width, height] = window.getContentSize();
    const boxes = window.contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).map((view) => view.getBounds());
    return boxes.length === 2 && boxes.every((box) => box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 && box.x + box.width <= width && box.y + box.height <= height);
  })).toBe(true);
  expect(await cockpit.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await cockpit.page.getByTestId("visual-comparison").screenshot({ path: testInfo.outputPath("page-comparison-390.png") });
});

test("localhost refresh retains the chosen viewport and highlights the changed page", async ({ cockpit }) => {
  const html = (title: string, color: string): string => `<style>body{margin:0;padding:30px;font:20px sans-serif;background:white;color:#193c2a}section{height:180px;background:${color}}</style><h1>${title}</h1><section>Comparison area</section>`;
  cockpit.setHtml(html("Original localhost page", "#d9f279"));
  await cockpit.add(cockpit.url);
  const contents = async (script: string): Promise<unknown> => cockpit.app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((wc) => wc.getURL() === input.url);
    return guest?.executeJavaScript(input.script);
  }, { url: cockpit.url, script });
  await cockpit.page.getByRole("button", { name: "PC", exact: true }).click();
  await expect.poll(() => contents("[innerWidth,innerHeight]")).toEqual([1440, 900]);
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  cockpit.setHtml(html("Updated localhost page", "#bce3ff"));
  await cockpit.page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect.poll(() => contents("document.body.innerText")).toContain("Updated localhost page");
  await expect.poll(() => contents("[innerWidth,innerHeight]")).toEqual([1440, 900]);
  await cockpit.page.getByRole("button", { name: "自動", exact: true }).click();
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await dialog.getByRole("button", { name: "画像", exact: true }).click();
  await expect(dialog.getByLabel("変更箇所を強調", { exact: true })).toBeEnabled();
  await expect.poll(() => dialog.getByTestId("visual-diff-region").count()).toBeGreaterThan(0);
});

test("localhost supports tablet rotation, custom dimensions and returning to automatic width", async ({ cockpit }) => {
  await cockpit.add(cockpit.url);
  const dimensions = async (): Promise<unknown> => cockpit.app.evaluate(async ({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
    return wc?.executeJavaScript("[innerWidth,innerHeight]");
  }, cockpit.url);
  await cockpit.page.getByRole("button", { name: "タブレット", exact: true }).click();
  await expect.poll(dimensions).toEqual([768, 1024]);
  await cockpit.page.getByRole("button", { name: "縦横を入れ替える", exact: true }).click();
  await expect.poll(dimensions).toEqual([1024, 768]);
  await cockpit.page.getByLabel("プレビュー幅（px）").fill("375");
  await cockpit.page.getByLabel("プレビュー高さ（px）").fill("812");
  await cockpit.page.getByRole("button", { name: "適用", exact: true }).click();
  await expect.poll(dimensions).toEqual([375, 812]);
  await cockpit.page.getByRole("button", { name: "自動", exact: true }).click();
  const box = await cockpit.page.getByTestId("preview-surface").boundingBox();
  await expect.poll(dimensions).toEqual([Math.floor(box!.width), Math.floor(box!.height)]);
});

test("responsive sizes stay with each target, survive reload and fit in a 390px Cockpit window", async ({ cockpit }, testInfo) => {
  await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  const file = join(cockpit.directory, "responsive.html"); const other = join(cockpit.directory, "other.html");
  await writeFile(file, "<h1>Phone target</h1>"); await writeFile(other, "<h1>Desktop target</h1>");
  const id = await cockpit.add(file);
  await cockpit.page.getByRole("button", { name: "スマホ", exact: true }).click();
  await cockpit.add(other);
  await expect(cockpit.page.getByRole("button", { name: "自動", exact: true })).toHaveAttribute("aria-pressed", "true");
  await cockpit.page.getByRole("tab", { name: "responsive.html", exact: true }).click();
  await expect(cockpit.page.getByRole("button", { name: "スマホ", exact: true })).toHaveAttribute("aria-pressed", "true");
  await cockpit.page.reload();
  await expect(cockpit.page.getByRole("button", { name: "スマホ", exact: true })).toHaveAttribute("aria-pressed", "true");
  const desktopPng = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("responsive-controls-1440.png"), Buffer.from(desktopPng, "base64"));
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  const switchButton = cockpit.page.locator(".preview-view-switch").getByRole("button", { name: "プレビュー", exact: true });
  await switchButton.click();
  await expect.poll(() => cockpit.guest(id, "[innerWidth,innerHeight]")).toEqual([390, 844]);
  expect(await cockpit.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const controls = cockpit.page.getByTestId("preview-viewport-controls");
  expect(await controls.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("responsive-controls-390.png"), Buffer.from(png, "base64"));
  await expect(cockpit.page.getByRole("alert")).toHaveCount(0);
});

test("Markdown escapes HTML, updates on save and recovers after an atomic file replacement", async ({ cockpit }) => {
  const file = join(cockpit.directory, "article.md");
  await writeFile(file, "# First heading\n<script>window.bad=true</script>");
  const id = await cockpit.add(file);
  await expect.poll(() => guestText(cockpit, id)).toContain("First heading");
  expect(await cockpit.guest(id, "typeof window.bad")).toBe("undefined");
  const replacement = join(cockpit.directory, "article.next.md");
  await writeFile(replacement, "# Updated heading\n**Saved content**"); await rename(replacement, file);
  await expect.poll(() => guestText(cockpit, id)).toContain("Updated heading");
  expect((await cockpit.snapshot()).targets[0].revision).toBeGreaterThan(1);
});

test("Markdown comparison ignores one leading space before a heading without marking later paragraphs", async ({ cockpit }) => {
  const file = join(cockpit.directory, "leading-space.md");
  const body = "# Document title\n\nFirst unchanged paragraph.\n\nSecond unchanged paragraph.\n";
  await writeFile(file, body, "utf8");
  const id = await cockpit.add(file);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  const revision = (await cockpit.snapshot()).targets[0].revision;
  await writeFile(file, " " + body, "utf8");
  await expect.poll(async () => (await cockpit.snapshot()).targets[0].revision).toBeGreaterThan(revision);
  await expect.poll(() => cockpit.guest(id, "document.querySelector('h1')?.textContent")).toBe("Document title");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  await expect(cockpit.page.getByText("変更した要素はありません。左右のページをスクロールできます。", { exact: true })).toBeVisible();
});

test("SVG loads as an image, blocks scripts and preserves the selected target on another file update", async ({ cockpit }) => {
  const markdown = join(cockpit.directory, "article.md"); const image = join(cockpit.directory, "cover.svg");
  await writeFile(markdown, "# Article");
  await writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><script>window.bad=true</script><rect width="320" height="240" fill="green"/></svg>');
  await cockpit.add(markdown); const id = await cockpit.add(image);
  await expect.poll(async () => { try { return await cockpit.guest(id, "document.querySelector('img')?.naturalWidth"); } catch { return 0; } }).toBe(320);
  expect(await cockpit.guest(id, "typeof window.bad")).toBe("undefined");
  await writeFile(markdown, "# A new article");
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.kind === "markdown")?.updated).toBe(true);
  await expect(cockpit.page.getByRole("tab", { name: "cover.svg", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("localhost loads, rejects external URLs and prevents redirects outside the local origin", async ({ cockpit }) => {
  const id = await cockpit.add(cockpit.url);
  await expect.poll(() => cockpit.app.evaluate(async ({ webContents }, url) => {
    const view = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
    return view ? view.executeJavaScript("document.body.innerText") : "";
  }, cockpit.url)).toContain("Local development app");
  const tabId = (await cockpit.snapshot()).tabId;
  const invalid = await cockpit.page.evaluate((tabId) => window.cockpit!.preview!.request({ action: "add", tabId, source: "https://example.com" }), tabId);
  expect(invalid.ok).toBe(false);
  const ownership = await cockpit.page.evaluate((id) => window.cockpit!.preview!.request({ action: "refresh", tabId: "other-tab", targetId: id }), id);
  expect(ownership).toEqual({ ok: false, error: "invalid" });
  await cockpit.add(`${cockpit.url}redirect`);
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.source.endsWith("redirect"))?.error).toBe("missing");
});

test("PDF updates are explicit and the original can be regenerated while the old version remains cached", async ({ cockpit }, testInfo) => {
  // The built-in PDF viewer receives a real immutable file response.
  const file = join(cockpit.directory, "overview.pdf");
  const content = "BT /F1 24 Tf 45 740 Td (Actual PDF preview) Tj /F1 12 Tf 0 -40 Td (Immutable file version, page 1 of 1.) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n"; const offsets: number[] = [];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  await writeFile(file, pdf);
  const id = await cockpit.add(file);
  await expect.poll(async () => (await cockpit.snapshot()).targets[0]?.revision).toBe(1);
  await expect.poll(async () => cockpit.app.evaluate(({ webContents }) => webContents.getAllWebContents().some((wc) => wc.getURL().includes(".pdf") && !wc.isLoading()))).toBe(true);
  await expect.poll(async () => cockpit.app.evaluate(async ({ webContents }) => {
    const document = webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"));
    const frame = document?.mainFrame.framesInSubtree.find((frame) => frame.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    return frame ? frame.executeJavaScript("Boolean(document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('embed'))") : false;
  })).toBe(true);
  const guestPng = await cockpit.app.evaluate(async ({ webContents }) => (await webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"))!.capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("pdf-guest.png"), Buffer.from(guestPng, "base64"));
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("native-pdf.png"), Buffer.from(png, "base64"));
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  const first = await readFile(file, "utf8"); await writeFile(file, first.replace("Actual PDF preview", "Edited PDF preview") + "\n% regenerated\n");
  await expect.poll(async () => (await cockpit.snapshot()).targets[0]?.updated).toBe(true);
  expect((await cockpit.snapshot()).targets[0].revision).toBe(1);
  await cockpit.page.getByRole("button", { name: "新しい版を表示", exact: true }).click();
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === id)?.revision).toBe(2);
  await expect.poll(async () => cockpit.app.evaluate(({ webContents }) => webContents.getAllWebContents().some((wc) => wc.getURL().includes(".pdf") && !wc.isLoading()))).toBe(true);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const comparison = cockpit.page.getByTestId("visual-comparison");
  await expect(comparison).toBeVisible();
  await expect.poll(() => comparison.getByTestId("visual-diff-region").count()).toBeGreaterThan(0);
  await comparison.screenshot({ path: testInfo.outputPath("pdf-visual-comparison.png") });
});

test("detected localhost URLs automatically open for every CLI and respect an explicit close", async ({ cockpit }, testInfo) => {
  await cockpit.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn", (_event, request: SpawnSessionRequest) => ({ session: { ...request, status: "idle", startedAt: Date.now(), shouldRestore: true } }));
  });
  for (const command of ["claude", "codex", process.platform === "darwin" ? "shell" : "powershell"]) {
    if (command !== "claude") await cockpit.page.getByRole("button", { name: "新規タブ", exact: true }).click();
    const launcher = cockpit.page.getByTestId("launcher").filter({ visible: true });
    await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
    await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
    await launcher.getByTestId(`cli-option-${command}`).focus();
    await cockpit.page.keyboard.press("Space");
    await expect(launcher.getByTestId(`cli-option-${command}`)).toBeChecked();
    await launcher.getByRole("button", { name: /Start Session/u }).click();
    const terminal = cockpit.page.getByTestId(/^terminal-/u).filter({ visible: true });
    await expect(terminal).toBeVisible();
    const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
    await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data: `Local: ${cockpit.url}\r\n` });
    const active = cockpit.page.locator("[data-active-tab-panel]");
    await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(active.getByRole("tab", { name: new URL(cockpit.url).host, exact: true })).toBeVisible();
    await expect.poll(() => cockpit.app.evaluate(async ({ webContents }, url) => {
      const view = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
      return view ? view.executeJavaScript("document.body.innerText") : "";
    }, cockpit.url)).toContain("Local development app");
    if (command === "claude") {
      const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
      await writeFile(testInfo.outputPath("automatic-preview-desktop.png"), Buffer.from(png, "base64"));
    }
    // A narrow Mac display can switch to Preview and hide the retained terminal.
    const input = cockpit.page.getByTestId(`terminal-${sessionId}`).locator("textarea");
    const node = await input.elementHandle();
    await active.getByRole("button", { name: "プレビューを閉じる", exact: true }).click();
    expect(await node!.evaluate((element) => element.isConnected)).toBe(true);
    // Empty the target list so a remaining target cannot mask an unwanted reopen.
    const tabId = (await active.getAttribute("data-tab-panel-id"))!;
    await cockpit.page.evaluate((tabId) => window.cockpit!.preview!.request({ action: "clear", tabId }), tabId);
    if (command === "powershell" || command === "shell") {
      await cockpit.page.reload();
      await expect(cockpit.page.getByTestId(`terminal-${sessionId}`)).toBeVisible();
      await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
    }
    await cockpit.app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data", payload), { sessionId, data: `Next: ${cockpit.url}after-close\r\noutput/missing.html\r\n` });
    await expect(active.getByText("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。", { exact: true })).toHaveCount(1);
    await expect(active.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
    const result = await cockpit.page.evaluate((tabId) => window.cockpit!.preview!.request({ action: "list", tabId }), tabId);
    expect(result.ok && result.value.targets).toEqual([]);
  }
});

test("real shell output opens a native preview without preview actions on desktop and phone", async ({ cockpit }, testInfo) => {
  const output = await cockpit.page.evaluateHandle(() => {
    const output = { text: "" };
    window.cockpit!.onPtyData((event) => { output.text = (output.text + event.data).slice(-16384); });
    return output;
  });
  const launcher = cockpit.page.getByTestId("launcher");
  const command = process.platform === "darwin" ? "shell" : "powershell";
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByTestId(`cli-option-${command}`).focus();
  await cockpit.page.keyboard.press("Space");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u);
  await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(async () => (await readFile(join(cockpit.directory, "diagnostic.log"), "utf8")).includes('"bootstrapWritten":true')).toBe(true);
  await cockpit.page.evaluate(({ sessionId, command }) => window.cockpit!.writeSession({ sessionId,
    data: command === "shell" ? "printf '\\nCOCKPIT_PREVIEW_SHELL_READY\\n'\r" : "Write-Output 'COCKPIT_PREVIEW_SHELL_READY'\r",
  }), { sessionId, command });
  await expect.poll(() => output.evaluate((state) => /COCKPIT_PREVIEW_SHELL_READY\r?\n/u.test(state.text))).toBe(true);
  const input = terminal.locator("textarea");
  await input.pressSequentially(command === "shell" ? `printf 'Local: %s\\n' '${cockpit.url}'` : `Write-Output 'Local: ${cockpit.url}'`, { delay: 20 });
  await input.press("Enter");
  await expect(cockpit.page.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(cockpit.page.getByRole("tab", { name: new URL(cockpit.url).host, exact: true })).toBeVisible();
  await expect.poll(async () => (await cockpit.snapshot()).targets.map((target) => target.source)).toEqual([cockpit.url]);
  await expect.poll(() => cockpit.app.evaluate(async ({ webContents }, url) => {
    const view = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
    return view ? view.executeJavaScript("document.body.innerText") : "";
  }, cockpit.url)).toContain("Local development app");
  await cockpit.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844);
  });
  await expect(cockpit.page.getByRole("region", { name: "プレビュー", exact: true })).toBeVisible();
  expect(await cockpit.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("automatic-preview-phone.png"), Buffer.from(png, "base64"));
});

test("a real shell file delivery opens wrapped unquoted Markdown with spaces", async ({ cockpit }, testInfo) => {
  test.setTimeout(45_000);
  const relative = "clients/20261029_Sample Leaf Japan/01_編集元/記事取込/確認依頼_20261029.md";
  const script = join(cockpit.directory, "deliver-markdown.cjs");
  const received = await cockpit.page.evaluateHandle(() => {
    const state = { text: "" }; window.cockpit!.onPtyData(event => { state.text = (state.text + event.data).slice(-65536); }); return state;
  });
  const output = `ファイル: clients/20261029_Sample Leaf\r\n Japan/01_編集元/記事取込/確認依頼_20261029.md\r\n`;
  await writeFile(script, `const fs=require('node:fs'),path=require('node:path');const file=path.join(__dirname,${JSON.stringify(relative)});fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,${JSON.stringify("# 文書の確認\n\n実際のPTY出力から開いた文書です。")},'utf8');process.stdout.write(${JSON.stringify(output)});`, "utf8");
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByTestId(`cli-option-${process.platform === "darwin" ? "shell" : "powershell"}`).focus();
  await cockpit.page.keyboard.press("Space");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(async () => (await readFile(join(cockpit.directory, "diagnostic.log"), "utf8")).includes('"bootstrapWritten":true')).toBe(true);
  const quoted = process.platform === "win32" ? `'${script.replaceAll("'", "''")}'` : `'${script.replaceAll("'", "'\\''")}'`;
  await cockpit.page.evaluate((input) => window.cockpit!.writeSession(input), { sessionId, data: `node ${quoted}\r` });
  try {
    await expect(cockpit.page.getByRole("tab", { name: "確認依頼_20261029.md", exact: true })).toHaveAttribute("aria-selected", "true");
    const target = (await cockpit.snapshot()).targets[0];
    expect(target.source.replaceAll("\\", "/")).toBe(join(cockpit.directory, relative).replaceAll("\\", "/"));
    await expect.poll(() => guestText(cockpit, target.id)).toContain("実際のPTY出力から開いた文書です。");
    await expect.poll(async () => (await cockpit.snapshot()).targets.find(item => item.id === target.id)?.error).toBeUndefined();
    let guestPng = "";
    await expect.poll(async () => {
      const captured = await cockpit.app.evaluate(async ({ BrowserWindow }, id) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().includes(id)) as Electron.WebContentsView;
        if (view.getBounds().width < 100 || view.getBounds().height < 100) return { png: "", painted: false };
        const image = await view.webContents.capturePage(), pixels = image.toBitmap();
        let paper = 0, ink = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (pixels[offset] > 240 && pixels[offset + 1] > 240 && pixels[offset + 2] > 240) paper++;
          if (pixels[offset] < 80 && pixels[offset + 1] < 80 && pixels[offset + 2] < 80) ink++;
        }
        return { png: image.toPNG().toString("base64"), painted: paper > 3000 && ink > 30 };
      }, target.id);
      guestPng = captured.png;
      return captured.painted;
    }).toBe(true);
    await writeFile(testInfo.outputPath("real-pty-delivered-markdown-guest.png"), Buffer.from(guestPng, "base64"));
    await expect(cockpit.page.getByText("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。", { exact: true })).toHaveCount(0);
    const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
    await writeFile(testInfo.outputPath("real-pty-delivered-markdown.png"), Buffer.from(png, "base64"));
  } finally {
    await writeFile(testInfo.outputPath("terminal-output.log"), (await received.jsonValue()).text, "utf8");
    await writeFile(testInfo.outputPath("shell-diagnosis.json"), JSON.stringify({ artifactExists: await access(join(cockpit.directory, relative)).then(() => true, () => false) }), "utf8");
    await received.dispose();
  }
});

test("a real shell generates PDF and PNG files and opens them from Japanese completion output", async ({ cockpit }) => {
  test.setTimeout(45_000);
  const png = await cockpit.app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(8 * 8 * 4, 255), { width: 8, height: 8 }).toPNG().toString("base64"));
  const pdfContent = "BT /F1 24 Tf 45 740 Td (Shell generated PDF) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", `<< /Length ${pdfContent.length} >>\nstream\n${pdfContent}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n"; const offsets: number[] = [];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const script = join(cockpit.directory, "generate-fixture.cjs");
  await writeFile(script, `const fs=require('node:fs'),path=require('node:path');const image=process.argv[2]==='image';const name=image?'generated cover.png':'generated report.pdf';const file=path.join(__dirname,name);fs.writeFileSync(file,Buffer.from(image?${JSON.stringify(png)}:${JSON.stringify(Buffer.from(pdf).toString("base64"))},'base64'));console.log((image?'画像を保存しました: ':'PDFを書き出しました: ')+JSON.stringify(file));`, "utf8");
  const command = process.platform === "darwin" ? "shell" : "powershell";
  const launcher = cockpit.page.getByTestId("launcher");
  await launcher.getByRole("combobox", { name: "プロジェクト" }).fill(cockpit.directory);
  await launcher.getByRole("combobox", { name: "プロジェクト" }).press("Escape");
  await launcher.getByTestId(`cli-option-${command}`).focus(); await cockpit.page.keyboard.press("Space");
  await launcher.getByRole("button", { name: /Start Session/u }).click();
  const terminal = cockpit.page.getByTestId(/^terminal-/u); await expect(terminal).toBeVisible();
  const sessionId = (await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(async () => (await readFile(join(cockpit.directory, "diagnostic.log"), "utf8")).includes('"bootstrapWritten":true')).toBe(true);
  const quoted = process.platform === "win32" ? `'${script.replaceAll("'", "''")}'` : `'${script.replaceAll("'", "'\\''")}'`;
  const generate = async (kind: string): Promise<void> => cockpit.page.evaluate(({ sessionId, data }) => window.cockpit!.writeSession({ sessionId, data }), { sessionId, data: `node ${quoted} ${kind}\r` });
  await generate("pdf");
  await expect(cockpit.page.getByRole("tab", { name: "generated report.pdf", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => cockpit.app.evaluate(async ({ webContents }) => {
    const document = webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"));
    const frame = document?.mainFrame.framesInSubtree.find((frame) => frame.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    return frame ? frame.executeJavaScript("Boolean(document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('embed'))") : false;
  })).toBe(true);
  await generate("image");
  await expect(cockpit.page.getByRole("tab", { name: "generated cover.png", exact: true })).toHaveAttribute("aria-selected", "true");
  const image = (await cockpit.snapshot()).targets.find((target) => target.name === "generated cover.png")!;
  await expect.poll(async () => { try { return await cockpit.guest(image.id, "document.querySelector('img')?.naturalWidth"); } catch { return 0; } }).toBe(8);
});

test("MP4 plays in Electron, pauses when closed, keeps position and applies updates paused", async ({ cockpit }) => {
  const file = join(cockpit.directory, "movie.mp4");
  // Synthetic 6 s green H.264 video with 440 Hz AAC audio. Same codecs on every runner.
  await copyFile(resolve("tests/e2e/green-tone.mp4"), file);
  const id = await cockpit.add(file);
  await expect.poll(async () => { try { return await cockpit.guest(id, "document.querySelector('video')?.readyState"); } catch { return 0; } }).toBeGreaterThanOrEqual(2);
  await cockpit.guest(id, "document.querySelector('video').muted=true;document.querySelector('video').play()");
  await expect.poll(() => cockpit.guest(id, "document.querySelector('video').currentTime")).toBeGreaterThan(0);
  await cockpit.app.evaluate(async ({ BrowserWindow, webContents }, id) => {
    const view = webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!;
    // macOS completes its native fullscreen animation after the HTML promise.
    const entered = process.platform === "darwin"
      ? new Promise<void>((done) => BrowserWindow.getAllWindows()[0].once("enter-full-screen", () => done()))
      : Promise.resolve();
    await view.executeJavaScript("document.querySelector('video').requestFullscreen()", true);
    await entered;
  }, id);
  await expect.poll(() => cockpit.guest(id, "document.fullscreenElement?.tagName")).toBe("VIDEO");
  await cockpit.app.evaluate(async ({ BrowserWindow, webContents }, id) => {
    const view = webContents.getAllWebContents().find((wc) => wc.getURL().includes(id))!;
    const left = process.platform === "darwin"
      ? new Promise<void>((done) => BrowserWindow.getAllWindows()[0].once("leave-full-screen", () => done()))
      : Promise.resolve();
    await view.executeJavaScript("document.exitFullscreen()");
    await left;
  }, id);
  await expect.poll(() => cockpit.guest(id, "Boolean(document.fullscreenElement)")).toBe(false);
  await cockpit.page.getByRole("button", { name: "プレビューを閉じる", exact: true }).click();
  await expect.poll(() => cockpit.guest(id, "document.querySelector('video').paused")).toBe(true);
  await cockpit.page.getByTestId("preview-toggle").click();
  expect(await cockpit.guest(id, "document.querySelector('video').paused")).toBe(true);
  await cockpit.guest(id, "document.querySelector('video').currentTime=2");
  const bytes = await readFile(file); await writeFile(file, bytes);
  await expect.poll(async () => (await cockpit.snapshot()).targets[0].updated).toBe(true);
  await cockpit.page.getByRole("button", { name: "新しい版を表示", exact: true }).click();
  await expect.poll(() => cockpit.guest(id, "Math.round(document.querySelector('video').currentTime)")).toBe(2);
  expect(await cockpit.guest(id, "document.querySelector('video').paused")).toBe(true);
});

test("file picker, close-state persistence and narrow AI switching work without restarting the CLI", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "picked.md"); await writeFile(file, "# Picked file");
  await cockpit.app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, file);
  await cockpit.page.getByTestId("preview-toggle").click();
  await cockpit.page.getByRole("button", { name: "ファイルを選ぶ", exact: true }).click();
  await expect(cockpit.page.getByRole("tab", { name: "picked.md", exact: true })).toBeVisible();
  await cockpit.app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(390, 520); window.setContentSize(390, 844); });
  await expect(cockpit.page.getByRole("button", { name: "AI", exact: true })).toBeVisible();
  await cockpit.page.getByRole("button", { name: "AI", exact: true }).click();
  await expect(cockpit.page.getByTestId("launcher")).toBeVisible();
  await cockpit.page.locator(".preview-view-switch").getByRole("button", { name: "プレビュー", exact: true }).click();
  expect(await cockpit.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const png = await cockpit.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(testInfo.outputPath("native-preview-390.png"), Buffer.from(png, "base64"));
  await cockpit.page.getByRole("button", { name: "プレビューを閉じる", exact: true }).click();
  await cockpit.page.reload();
  await expect(cockpit.page.getByTestId("preview-toggle")).toHaveAttribute("aria-expanded", "false");
  await cockpit.page.getByTestId("preview-toggle").click();
  await expect(cockpit.page.getByRole("tab", { name: "picked.md", exact: true })).toBeVisible();
});

test("comparison correctness: identical PNG has no pixel differences", async ({ cockpit }) => {
  const file = join(cockpit.directory, "unchanged.png"); await writeFile(file, await pngFixture(cockpit.app));
  const id = await cockpit.add(file);
  await expect.poll(async () => { try { return await cockpit.guest(id, "document.querySelector('img')?.naturalWidth"); } catch { return 0; } }).toBe(320);
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByText("強調する差分はありません。", { exact: true })).toBeVisible();
  const images = await dialog.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")!));
  expect((await pixelBounds(cockpit.app, images[0], images[1])).pixels).toBe(0);
  await expect(dialog.getByTestId("visual-diff-region")).toHaveCount(0);
});

test("image wheel zoom preserves the pointer, fit and ordinary scrolling",async({cockpit})=>{
  const file=join(cockpit.directory,"zoom.png");
  await writeFile(file,await pngFixture(cockpit.app));
  const id=await cockpit.add(file);
  const read=(script:string)=>cockpit.guest(id,script);
  await expect.poll(()=>read("document.images[0]?.naturalWidth").catch(()=>0)).toBe(320);
  const wheel=async(deltaY:number,modified:boolean)=>cockpit.app.evaluate(({webContents},args)=>{
    const view=webContents.getAllWebContents().find(c=>c.getURL().includes(args.id))!;
    view.sendInputEvent({type:"mouseWheel",x:110,y:130,deltaX:0,deltaY:args.deltaY,canScroll:true,modifiers:args.modified?["control"]:[]});
  },{id,deltaY,modified});
  const width=()=>read("document.images[0].width");
  await read("document.getElementById('actual').click()");
  expect(await width()).toBe(320);
  await wheel(120,true);
  await expect.poll(width).toBeGreaterThan(320);
  await wheel(-120,true);
  await expect.poll(width).toBe(320);
  await read("for(let i=0;i<10;i++)document.getElementById('in').click();scrollTo(130,145)");
  const point="(()=>{const r=document.images[0].getBoundingClientRect();return [(110-r.left)/r.width,(130-r.top)/r.height]})()";
  const before=await read(point) as number[];
  const enlarged=await width() as number;
  await wheel(120,true);
  await expect.poll(width).toBeGreaterThan(enlarged);
  const after=await read(point) as number[];
  expect(after[0]).toBeCloseTo(before[0],2);
  expect(after[1]).toBeCloseTo(before[1],2);
  const y=await read("scrollY") as number, size=await width();
  await wheel(-120,false);
  await expect.poll(()=>read("scrollY")).toBeGreaterThan(y);
  expect(await width()).toBe(size);
  await read("document.getElementById('contain').click()");
  expect(await read("[scrollX,scrollY,document.images[0].dataset.zoom]")).toEqual([0,0,"0"]);
});

test("image warning clears when the same file comes back",async({cockpit})=>{
  const file=join(cockpit.directory,"restored.png");
  await writeFile(file,await pngFixture(cockpit.app));
  const id=await cockpit.add(file);
  await expect.poll(()=>cockpit.guest(id,"document.images[0]?.naturalWidth").catch(()=>0)).toBe(320);
  const warning=cockpit.page.locator(".preview-native-error");
  await rename(file,file+".away");
  try {await expect(warning).toBeVisible();}
  finally {await rename(file+".away",file);}
  await expect(warning).toHaveCount(0);
  await expect(cockpit.page.getByRole("button",{name:"基準を保存",exact:true})).toBeEnabled();
});

test("image comparison ignores changes to viewer controls and restores them after capture", async ({ cockpit }) => {
  const file = join(cockpit.directory, "viewer-controls.png"); await writeFile(file, await pngFixture(cockpit.app));
  const id = await cockpit.add(file);
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await cockpit.guest(id, "document.getElementById('fit').style.backgroundColor='rgb(255,0,0)'");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByText("強調する差分はありません。", { exact: true })).toBeVisible();
  const images = await dialog.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")!));
  expect((await pixelBounds(cockpit.app, images[0], images[1])).pixels).toBe(0);
  expect(await cockpit.guest(id, "getComputedStyle(document.getElementById('fit')).visibility")).toBe("visible");
});

test("comparison correctness: PNG highlights only a known 32px patch and keeps before on the left", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "patch.png"); await writeFile(file, await pngFixture(cockpit.app));
  const id = await cockpit.add(file), tabId = (await cockpit.snapshot()).tabId;
  await expect.poll(async () => { try { return await cockpit.guest(id, "document.querySelector('img')?.naturalWidth"); } catch { return 0; } }).toBe(320);
  await expect(cockpit.page.getByRole("button", { name: "基準を保存", exact: true })).toBeEnabled();
  // naturalWidth is known before the fit-to-window pass paints the image.
  await expect.poll(()=>cockpit.guest(id,"document.querySelector('img').getBoundingClientRect().width")).toBe(320);
  const box = await cockpit.guest(id, "(()=>{const r=document.querySelector('img').getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,viewport:innerWidth}})()") as { x: number; y: number; width: number; height: number; viewport: number };
  const reference = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId }), { tabId, targetId: id });
  if (!reference.ok || !reference.capture) throw new Error("Missing original PNG capture");
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await writeFile(file, await pngFixture(cockpit.app, true));
  await expect.poll(async () => (await cockpit.snapshot()).targets[0].revision).toBe(2);
  await expect.poll(() => cockpit.guest(id, "location.search.includes('v=2')&&document.querySelector('img').complete")).toBe(true);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison"); await expect(dialog).toBeVisible();
  const images = await dialog.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")!));
  expect((await pixelBounds(cockpit.app, reference.capture.image, images[0])).pixels).toBe(0);
  const observed = await pixelBounds(cockpit.app, images[0], images[1]); expect(observed.box).not.toBeNull();
  const scale = observed.size.width / box.viewport;
  const expected = { x: (box.x + box.width * 64 / 320) * scale, y: (box.y + box.height * 48 / 200) * scale, width: box.width * 32 / 320 * scale, height: box.height * 32 / 200 * scale };
  await writeFile(testInfo.outputPath("patch-oracle.json"), JSON.stringify({ expected, observed, box, before: reference.capture.viewport }, null, 2), "utf8");
  for (const [index, image] of images.entries()) await writeFile(testInfo.outputPath(`patch-${index === 0 ? "before" : "after"}.png`), Buffer.from(image.split(",")[1], "base64"));
  for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(observed.box![key] - expected[key])).toBeLessThanOrEqual(2);
  const regions = await dialog.locator(".visual-comparison-side").first().getByTestId("visual-diff-region").evaluateAll((nodes) => nodes.map((node) => {
    const style = (node as HTMLElement).style; return { x: parseFloat(style.left), y: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) };
  }));
  expect(regions).toHaveLength(1);
  const region = { x: regions[0].x / 100 * observed.size.width, y: regions[0].y / 100 * observed.size.height, width: regions[0].width / 100 * observed.size.width, height: regions[0].height / 100 * observed.size.height };
  expect(region.x).toBeLessThanOrEqual(observed.box!.x); expect(region.y).toBeLessThanOrEqual(observed.box!.y);
  expect(region.x + region.width).toBeGreaterThanOrEqual(observed.box!.x + observed.box!.width);
  expect(region.y + region.height).toBeGreaterThanOrEqual(observed.box!.y + observed.box!.height);
  expect(region.width).toBeLessThanOrEqual(observed.box!.width + 32); expect(region.height).toBeLessThanOrEqual(observed.box!.height + 32);
  await writeFile(testInfo.outputPath("patch-oracle.json"), JSON.stringify({ expected, observed, region }, null, 2), "utf8");
  await dialog.screenshot({ path: testInfo.outputPath("known-patch-comparison.png") });
});

test("comparison readiness: an undecodable image cannot become a baseline", async ({ cockpit }) => {
  const file = join(cockpit.directory, "broken.png"); await writeFile(file, "not a decodable PNG image", "utf8");
  const id = await cockpit.add(file), tabId = (await cockpit.snapshot()).tabId;
  await expect.poll(async () => { try { return await cockpit.guest(id, "document.querySelector('img')?.complete"); } catch { return false; } }).toBe(true);
  expect(await cockpit.guest(id, "document.querySelector('img').naturalWidth")).toBe(0);
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === id)?.error).toBe("unsupported");
  const errors = await cockpit.page.evaluateHandle(({ tabId, targetId }) => {
    const state = { cleared: 0 };
    window.cockpit!.preview!.onChanged((snapshot) => {
      if (snapshot.tabId === tabId && snapshot.targets.some((target) => target.id === targetId && !target.error)) state.cleared++;
    });
    return state;
  }, { tabId, targetId: id });
  // An independent file change is an observable barrier for the file watcher.
  // Merely finding the corrupt image on disk must not clear its decode failure.
  const clock = join(cockpit.directory, "watch-clock.md"); await writeFile(clock, "before", "utf8");
  const added = await cockpit.page.evaluate(({ tabId, source }) => window.cockpit!.preview!.request({ action: "add", tabId, source }), { tabId, source: clock });
  if (!added.ok) throw new Error("Missing file watcher barrier");
  const clockId = added.value.targets.find((target) => target.source === clock)?.id;
  await writeFile(clock, "after", "utf8");
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === clockId)?.updated).toBe(true);
  expect((await cockpit.snapshot()).targets.find((target) => target.id === id)?.error).toBe("unsupported");
  const bounds = await cockpit.page.getByTestId("preview-surface").evaluate((node) => {
    const box = node.getBoundingClientRect(); return { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
  });
  await cockpit.page.evaluate(({ tabId, targetId, bounds }) => window.cockpit!.preview!.request({ action: "present", tabId, targetId, bounds }), { tabId, targetId: id, bounds });
  expect(await errors.evaluate((state) => state.cleared)).toBe(0);
  const result = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId, baseline: true }), { tabId, targetId: id });
  expect(result.ok).toBe(false);
  const revision = (await cockpit.snapshot()).targets.find((target) => target.id === id)!.revision;
  await writeFile(file, await pngFixture(cockpit.app));
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === id)?.revision).toBeGreaterThan(revision);
  await expect(cockpit.page.getByRole("button", { name: "基準を保存", exact: true })).toBeEnabled();
  const recovered = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId, baseline: true }), { tabId, targetId: id });
  expect(recovered.ok).toBe(true);
  // Teardown must also quit cleanly with a failed image still selected.
  await writeFile(file, "not a decodable PNG image again", "utf8");
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === id)?.error).toBe("unsupported");
});

test("comparison correctness: identical PDF has no document differences", async ({ cockpit }) => {
  const file = join(cockpit.directory, "same.pdf"); await writeFile(file, pdfFixture("SAME_DOCUMENT"));
  await cockpit.add(file);
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByText("強調する差分はありません。", { exact: true })).toBeVisible();
  await expect(dialog.getByTestId("visual-diff-region")).toHaveCount(0);
});

test("comparison correctness: regenerated PDF keeps original bytes and displays new bytes on the right", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "changed.pdf"); await writeFile(file, pdfFixture("OLD_DOCUMENT"));
  const id = await cockpit.add(file), tabId = (await cockpit.snapshot()).tabId;
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  const reference = await cockpit.page.evaluate(({ tabId, targetId }) => window.cockpit!.preview!.request({ action: "capture", tabId, targetId }), { tabId, targetId: id });
  if (!reference.ok || !reference.capture) throw new Error("Missing original PDF capture");
  const oldUrl = await cockpit.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"))!.getURL());
  const oldPath = fileURLToPath(new URL(oldUrl));
  await writeFile(file, pdfFixture("NEW_DOCUMENT"));
  await expect.poll(async () => (await cockpit.snapshot()).targets[0].updated).toBe(true);
  expect(await readFile(oldPath, "utf8")).toContain("OLD_DOCUMENT");
  await cockpit.page.getByRole("button", { name: "新しい版を表示", exact: true }).click();
  await expect.poll(async () => (await cockpit.snapshot()).targets[0].revision).toBe(2);
  await expect.poll(() => cockpit.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"))!.getURL())).not.toBe(oldUrl);
  const newUrl = await cockpit.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"))!.getURL());
  expect(await readFile(fileURLToPath(new URL(newUrl)), "utf8")).toContain("NEW_DOCUMENT");
  expect(await readFile(oldPath, "utf8")).not.toContain("NEW_DOCUMENT");
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByText("変化した範囲を色で囲んでいます。", { exact: true })).toBeVisible();
  const images = await dialog.locator("img").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src")!));
  const ignored = (reference.capture.pdf?.ignoredTop ?? 0) / reference.capture.height;
  expect((await pixelBounds(cockpit.app, reference.capture.image, images[0], ignored)).pixels).toBe(0);
  const observed = await pixelBounds(cockpit.app, images[0], images[1], ignored);
  expect(observed.pixels).toBeGreaterThan(0); expect(observed.box).not.toBeNull();
  expect(observed.box!.width * observed.box!.height).toBeLessThan(observed.size.width * observed.size.height / 4);
  await writeFile(testInfo.outputPath("pdf-oracle.json"), JSON.stringify(observed, null, 2), "utf8");
  await dialog.screenshot({ path: testInfo.outputPath("pdf-version-comparison.png") });
});

test("comparison correctness: separate artifacts retain their own before and after versions", async ({ cockpit }) => {
  test.setTimeout(60_000);
  const a = join(cockpit.directory, "a.html"), b = join(cockpit.directory, "b.html");
  await writeFile(a, "<p>A_OLD</p>"); await writeFile(b, "<p>B_OLD</p>");
  const aId = await cockpit.add(a);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await cockpit.add(b);
  await expect(cockpit.page.getByText("基準を自動保存しました", { exact: true })).toBeVisible();
  await writeFile(a, "<p>A_NEW</p>");
  await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === aId)?.updated).toBe(true);
  await cockpit.page.getByRole("tab", { name: /^a\.html/u }).click();
  await expect.poll(() => guestText(cockpit, aId)).toContain("A_NEW");
  const archives = async (): Promise<string[]> => {
    const paths = await cockpit.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL().endsWith(".mhtml")).sort((left, right) => left.getBounds().x - right.getBounds().x).map((view) => (view as Electron.WebContentsView).webContents.getURL()));
    return Promise.all(paths.map(async (path) => (await readFile(fileURLToPath(path), "utf8")).replace(/=\r?\n/gu, "")));
  };
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  const aPages = await archives(); expect(aPages[0]).toContain("A_OLD"); expect(aPages[1]).toContain("A_NEW");
  expect(aPages.join("")).not.toContain("B_OLD");
  await cockpit.page.getByRole("button", { name: "比較を閉じる", exact: true }).click();
  await cockpit.page.getByRole("tab", { name: "b.html", exact: true }).click();
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  await expect(cockpit.page.getByTestId("comparison-pages")).toHaveAttribute("data-ready", "true");
  await expect(cockpit.page.getByText("変更した要素はありません。左右のページをスクロールできます。", { exact: true })).toBeVisible();
  const bPages = await archives(); expect(bPages).toHaveLength(2);
  for (const page of bPages) { expect(page).toContain("B_OLD"); expect(page).not.toContain("A_OLD"); expect(page).not.toContain("A_NEW"); }
});

test("comparison correctness: different PDF pages disable misleading highlights", async ({ cockpit }, testInfo) => {
  const file = join(cockpit.directory, "two-pages.pdf"); await writeFile(file, pdfFixture("PAGE_ONE", "PAGE_TWO"));
  await cockpit.add(file);
  await cockpit.page.getByRole("button", { name: "基準を保存", exact: true }).click();
  await expect(cockpit.page.getByText("基準を保存しました", { exact: true })).toBeVisible();
  const pageNumber = () => cockpit.app.evaluate(async ({ webContents }) => {
    const document = webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"));
    const frame = document?.mainFrame.framesInSubtree.find((frame) => frame.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    return frame?.executeJavaScript("document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar')?.pageNo");
  });
  await expect.poll(pageNumber).toBe(1);
  await cockpit.app.evaluate(async ({ webContents }) => {
    const document = webContents.getAllWebContents().find((wc) => wc.getURL().includes(".pdf"))!;
    const frame = document.mainFrame.framesInSubtree.find((frame) => frame.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"))!;
    await frame.executeJavaScript("(()=>{const selector=document.querySelector('pdf-viewer').shadowRoot.querySelector('viewer-toolbar').shadowRoot.querySelector('viewer-page-selector');const input=selector.shadowRoot.querySelector('input');input.value='2';input.dispatchEvent(new Event('change',{bubbles:true,composed:true}))})()");
  });
  await expect.poll(pageNumber).toBe(2);
  await cockpit.page.getByRole("button", { name: "変更を比較", exact: true }).click();
  const dialog = cockpit.page.getByTestId("visual-comparison");
  await expect(dialog.getByText("同じ表示条件で比較できないため、強調表示はオフです。", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("変更箇所を強調", { exact: true })).toBeDisabled();
  await expect(dialog.getByTestId("visual-diff-region")).toHaveCount(0);
  await dialog.screenshot({ path: testInfo.outputPath("different-pages-no-highlights.png") });
});

test("comparison readiness: concurrent presentations wait for the same unfinished load", async ({ cockpit }) => {
  const pending = new Set<ServerResponse>(); let released = false;
  let received!: () => void; const requested = new Promise<void>((resolve) => { received = resolve; });
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    if (released) { response.end("<h1>Released document</h1>"); return; }
    pending.add(response); response.on("close", () => pending.delete(response)); received();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing controlled server port");
    const id = await cockpit.add(`http://127.0.0.1:${address.port}/`), tabId = (await cockpit.snapshot()).tabId;
    await requested;
    const bounds = await cockpit.page.getByTestId("preview-surface").evaluate((node) => {
      const box = node.getBoundingClientRect(); return { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
    });
    const state = await cockpit.page.evaluateHandle(({ tabId, targetId, bounds }) => {
      const state = { completed: 0, failed: false };
      for (let index = 0; index < 2; index++) void window.cockpit!.preview!.request({ action: "present", tabId, targetId, bounds }).then((result) => { state.completed++; state.failed ||= !result.ok; });
      return state;
    }, { tabId, targetId: id, bounds });
    // An unrelated IPC round trip proves queued immediate replies were delivered.
    await cockpit.page.evaluate((tabId) => window.cockpit!.preview!.request({ action: "list", tabId }), tabId);
    expect(await state.evaluate((state) => state.completed)).toBe(0);
    released = true; for (const response of pending) response.end("<h1>Released document</h1>");
    await expect.poll(() => state.evaluate((state) => state.completed)).toBe(2);
    expect(await state.evaluate((state) => state.failed)).toBe(false);
    await expect.poll(() => cockpit.app.evaluate(async ({ webContents }, url) => {
      const view = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
      return view ? view.executeJavaScript("document.body.innerText") : "";
    }, `http://127.0.0.1:${address.port}/`)).toContain("Released document");
  } finally {
    released = true; for (const response of pending) response.end("<h1>Released document</h1>");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

for (const superseded of ["completed", "failed"] as const) test(`comparison readiness: refresh during loading (${superseded}) presents the new response before becoming ready`, async ({ cockpit }) => {
  let first: ServerResponse | undefined, requests = 0;
  let received!: () => void; const requested = new Promise<void>((resolve) => { received = resolve; });
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html"); response.setHeader("Cache-Control", "no-store");
    if (++requests === 1) { first = response; received(); }
    else response.end("<h1>NEW_RESPONSE_AFTER_REFRESH</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing refresh fixture port");
    const url = `http://127.0.0.1:${address.port}/`;
    const id = await cockpit.add(url), tabId = (await cockpit.snapshot()).tabId;
    await requested;
    const refresh = await cockpit.page.evaluateHandle(({ tabId, targetId }) => {
      const state = { completed: false, ok: false };
      void window.cockpit!.preview!.request({ action: "refresh", tabId, targetId }).then((result) => { state.completed = true; state.ok = result.ok; });
      return state;
    }, { tabId, targetId: id });
    await expect.poll(async () => (await cockpit.snapshot()).targets.find((target) => target.id === id)?.revision).toBe(1);
    if (superseded === "failed") first!.destroy();
    else first!.end("<h1>OLD_RESPONSE_BEFORE_REFRESH</h1>");
    await expect.poll(() => refresh.jsonValue()).toEqual({ completed: true, ok: true });
    await expect.poll(async () => cockpit.app.evaluate(async ({ webContents }, url) => {
      const view = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
      return view ? view.executeJavaScript("document.body.innerText") : "";
    }, url)).toBe("NEW_RESPONSE_AFTER_REFRESH");
    expect(requests).toBeGreaterThanOrEqual(2);
  } finally {
    if (first && !first.writableEnded && !first.destroyed) first.end("<h1>Release pending fixture</h1>");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("find, pin and reopen a recent local document",async({cockpit})=>{
  const file=join(cockpit.directory,"notes.md");
  await writeFile(file,"# Note\n\n"+"Sample\n\n".repeat(180)+"UniqueNeedle");
  const id=await cockpit.add(file);
  await expect.poll(()=>guestText(cockpit,id)).toContain("UniqueNeedle");
  const page=cockpit.page;
  await expect(page.getByRole("button",{name:"パスまたはURLをコピー"})).toBeVisible();
  const pin=page.getByRole("button",{name:"自動切り替えを止める"});
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"資料内を検索"}).click();
  const find=page.getByRole("textbox",{name:"資料内を検索"});
  await find.fill("UniqueNeedle");
  await find.press("Enter");
  await expect.poll(()=>cockpit.guest(id,"window.scrollY")).toBeGreaterThan(100);
  await find.press("Escape");
  await page.getByRole("button",{name:"notes.mdを閉じる"}).click();
  await page.getByRole("button",{name:"プレビュー対象を追加"}).click();
  await page.getByRole("button",{name:"notes.md",exact:true}).click();
  await expect(page.getByRole("tab",{name:"notes.md"})).toBeVisible();
});

test("artifact library and cross-tab pin reuse the source view",async({cockpit},info)=>{
  test.setTimeout(100000);
  const {page,app}=cockpit;
  await ensureSplitViewport(page);
  await page.locator('[data-tour-target="settings"]').click();
  await page.getByTestId("ui-modern").click();
  await page.keyboard.press("Escape");
  const file=join(cockpit.directory,"result.md");
  await writeFile(file,"# CrossTabFixture");
  const id=await cockpit.add(file);
  await expect.poll(()=>guestText(cockpit,id)).toContain("CrossTabFixture");
  await page.getByRole("button",{name:"ほかのタブでも表示"}).click();
  await page.keyboard.press(process.platform==="darwin"?"Meta+Shift+t":"Control+Shift+t");
  const active=page.locator("[data-active-tab-panel]");
  await expect(active.getByTestId("shared-surface")).toBeVisible();
  await expect.poll(()=>app.evaluate(({BrowserWindow},source)=>BrowserWindow.getAllWindows()[0].contentView.children.some(v=>
    "webContents" in v && (v as Electron.WebContentsView).webContents.getURL().includes(source)),id)).toBe(true);
  await active.getByRole("button",{name:"プレビューを閉じる"}).click();
  await active.getByTestId("artifacts-open").click();
  const keep=active.getByLabel("開いた資料の履歴をこのPCに残す");
  await expect(keep).not.toBeChecked();
  await keep.check();
  await active.getByLabel("資料名・パス・作業名").fill("result.md");
  await expect(active.locator(".artifact-list button")).toHaveCount(1);
  await page.screenshot({path:info.outputPath("artifacts.png")});
  await active.locator(".artifact-list button").click();
  await expect(active.locator(".preview-location code")).toContainText("result.md");
  await expect(active.locator(".artifact-list")).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>window.localStorage.getItem("cockpit.preview.visits.v1"))).toContain("result.md");
  await active.getByTestId("artifacts-open").click();
  await active.getByText(/資料の履歴/u).filter({hasNotText:"このPC"}).first().click();
  await expect(active.locator(".artifact-list details button")).toContainText("result.md");
  await keep.uncheck();
  expect(await page.evaluate(()=>window.localStorage.getItem("cockpit.preview.visits.v1"))).toBeNull();
});

test("on demand desktop and phone snapshots restore the original size",async({cockpit})=>{
  test.setTimeout(75000);
  const {page}=cockpit;
  await page.locator('[data-tour-target="settings"]').click();
  await page.getByTestId("ui-modern").click();
  await page.keyboard.press("Escape");
  await cockpit.add(cockpit.url);
  const button=page.getByRole("button",{name:"PCとスマホを比較"});
  await expect(button).toBeEnabled({timeout:15000});
  await button.click();
  const dialog=page.getByTestId("visual-comparison");
  await expect(dialog).toBeVisible({timeout:15000});
  await expect(dialog).toContainText("1440 × 900");
  await expect(dialog).toContainText("390 × 844");
  await dialog.getByRole("button",{name:"比較を閉じる"}).click();
  await expect(page.getByRole("button",{name:"自動",exact:true})).toHaveAttribute("aria-pressed","true");
});

test("PDF search jumps to the page containing the match",async({cockpit})=>{
  const path=join(cockpit.directory,"search.pdf");
  await writeFile(path,pdfFixture("FirstPage","NeedleOnSecondPage"));
  await cockpit.add(path);
  const current=()=>cockpit.app.evaluate(async({webContents})=>{
    const contents=webContents.getAllWebContents().find(wc=>wc.getURL().includes(".pdf"));
    const frame=contents?.mainFrame.framesInSubtree.find(f=>f.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    return frame?.executeJavaScript("document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar')?.pageNo");
  });
  await expect.poll(current).toBe(1);
  await cockpit.page.getByRole("button",{name:"資料内を検索"}).click();
  const field=cockpit.page.getByRole("textbox",{name:"資料内を検索"});
  await field.fill("NeedleOnSecondPage");
  await field.press("Enter");
  await expect.poll(current).toBe(2);
  await cockpit.page.getByRole("button",{name:"search.pdfを閉じる"}).click();
  await expect.poll(async()=>(await cockpit.snapshot()).targets.length).toBe(0);
  await cockpit.add(path);
  await expect.poll(current,{timeout:15000}).toBe(2);
});

test("review markup attaches only to an explicitly selected draft without sending",async({cockpit},info)=>{
  test.setTimeout(90000);
  const {page,app,directory}=cockpit;
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  await expect(page.getByTestId(/^terminal-/u)).toBeVisible();
  const file=join(directory,"提案.png");
  const original=await pngFixture(app);
  await writeFile(file,original);
  await cockpit.add(file);
  await page.getByTestId("review-open").click();
  const editor=page.getByRole("dialog",{name:"赤入れ・修正依頼"});
  const canvas=editor.locator("canvas");
  await expect(canvas).toBeVisible();
  const box=(await canvas.boundingBox())!;
  await page.mouse.move(box.x+box.width*.25,box.y+box.height*.3);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.7,box.y+box.height*.65,{steps:5});
  await page.mouse.up();
  await editor.getByLabel("指摘 1").fill("余白を広げる");
  await editor.getByRole("button",{name:"矢印"}).click();
  await canvas.click();
  await expect(editor.getByLabel("指摘 2")).toBeVisible();
  await editor.getByRole("button",{name:"元に戻す"}).click();
  await expect(editor.getByLabel("指摘 2")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await editor.getByRole("button",{name:"編集に戻る"}).click();
  await editor.screenshot({path:info.outputPath("review.png")});
  await editor.getByRole("button",{name:"端末に貼り付ける"}).click();
  await expect(editor.getByRole("alert")).toBeVisible();
  await editor.getByRole("button",{name:"下書きに追記"}).click();
  const draft=page.getByTestId("desk").locator(".session-draft");
  await expect(draft).toHaveValue(/1\. 余白を広げる/u);
  const text=await draft.inputValue();
  expect(text).toContain(file);
  const imagePath=JSON.parse(text.split("確認用画像 ")[1].split("\n")[0]) as string;
  const image=await readFile(imagePath);
  expect(image.subarray(1,4).toString()).toBe("PNG");
  expect((await readFile(file)).equals(original)).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByTestId("review-open").click();
  await editor.getByLabel("全体への指示").fill("本文を修正");
  await editor.getByRole("button",{name:"下書きに追記"}).click();
  await expect(draft).toHaveValue(/余白を広げる[\s\S]+本文を修正/u);
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"指摘と見比べる"}).click();
  await expect(page.getByTestId("visual-comparison")).toBeVisible();
  await page.getByLabel("本文を修正").check();
  await page.getByRole("button",{name:"比較を閉じる"}).click();

  const sessionId=(await page.getByTestId(/^terminal-/u).getAttribute("data-testid"))!.slice("terminal-".length);
  await app.evaluate(({ipcMain,BrowserWindow},sessionId)=>{
    const writes:{sessionId:string;data:string}[]=[];
    ipcMain.removeAllListeners("cockpit:pty-write");
    ipcMain.on("cockpit:pty-write",(_ev,data)=>writes.push(data));
    Reflect.set(ipcMain,"testReviewWrites",writes);
    BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data",{sessionId,
      data:"\x1b[?2004h\x1b[2J\x1b[999;1H❯ \r\nReady\r\n",bootstrapWritten:true});
  },sessionId);
  const html=join(directory,"お見積書.html");
  await writeFile(html,`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:8%;font:16px/1.75 "Yu Gothic UI";color:#12334a;background:#faf9f5}b{color:#296963;font-size:13px}h1{font-size:30px;font-weight:500;margin-top:9px}p{padding:13px 0;display:flex;justify-content:space-between;border-bottom:1px solid #adc1be}strong{display:block;padding:20px;background:#154b46;color:white}small{display:block;margin-top:25px}</style><b>見積書 &nbsp;/&nbsp; 2026年度</b><h1>ウェブサイト運用費</h1><p>サイト保守 &nbsp;12か月<span>120,000 円</span></p><p>月次レポート<span>55,000 円</span></p><strong>初年度合計 &emsp; 175,000 円</strong><small>※ 月次レポートは公開翌月から開始します。</small>`);
  await cockpit.add(html);
  await page.getByTestId("review-open").click();
  await expect(canvas).toBeVisible();
  const b=(await canvas.boundingBox())!;
  await page.mouse.move(b.x+b.width*.06,b.y+b.height*.46);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width*.94,b.y+b.height*.59,{steps:4});
  await page.mouse.up();
  await editor.getByLabel("指摘 1").fill("月額と11か月分の内訳を追記");
  await editor.getByLabel("全体への指示").fill("合計金額は変更せず、初年度の費用だと分かるようにしてください。");
  await editor.screenshot({path:info.outputPath("estimate.png")});
  // The terminal deliberately refuses to paste within 800 ms of output.
  // A packaged build can finish the entire annotation flow in under 600 ms.
  await page.waitForTimeout(1000);
  await editor.getByRole("button",{name:"端末に貼り付ける"}).click();
  await expect(editor).toHaveCount(0);
  const writes=await app.evaluate(({ipcMain})=>Reflect.get(ipcMain,"testReviewWrites") as {sessionId:string;data:string}[]);
  const paste=writes.filter(item=>item.data.includes("内訳を追記"));
  expect(paste).toHaveLength(1);
  expect(paste[0].sessionId).toBe(sessionId);
  expect(paste[0].data.endsWith("\x1b[201~")).toBe(true);
  expect(writes.some(item=>item.data==="\r")).toBe(false);
});

test("Office desktop saves edits only to new copies and reopens them",async({cockpit})=>{
  test.skip(process.platform!=="win32" || !process.env.COCKPIT_EDIT_FIXTURES,"Requires trusted manual edit fixtures");
  test.setTimeout(240000);
  const {app,page}=cockpit;
  for(const [ext,selector,change,expected] of [
    ["xlsx","td[data-ref=B1]","6000","66000"],
    ["docx","article [data-edit]","新見出し","新見出し"],
    ["pptx","pre [data-edit]","新提案","新提案"]
  ]){
    const file=join(cockpit.directory,"確認."+ext),copy=join(cockpit.directory,"edited."+ext);
    const original=await readFile(join(process.env.COCKPIT_EDIT_FIXTURES!,"確認."+ext));
    await writeFile(file,original);
    const id=await cockpit.add(file);
    const read=(script:string)=>cockpit.guest(id,script);
    await expect.poll(()=>read(`!!document.querySelector('${selector}')`).catch(()=>false),{timeout:15000}).toBe(true);
    if(ext==="xlsx"){
      await read("document.querySelector('[data-ref=C3]').dispatchEvent(new MouseEvent('dblclick'))");
      expect(await read("document.querySelector('dialog').open")).toBe(false);
    }
    await read(`document.querySelector('${selector}').dispatchEvent(new MouseEvent('dblclick'));document.querySelector('dialog input').value='${change}';document.querySelector('dialog button').click()`);
    expect(await read("window.getOfficeChanges().length")).toBe(1);
    if(ext==="docx"){
      await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target})},file);
      await page.getByRole("button",{name:"編集したコピーを保存"}).click();
      await expect(page.getByText(/^コピーを保存できません/u)).toBeVisible({timeout:65000});
      expect((await readFile(file)).equals(original)).toBe(true);
      expect(await read("window.getOfficeChanges().length")).toBe(1);
    }
    await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target})},copy);
    await page.getByRole("button",{name:"編集したコピーを保存"}).click();
    await expect.poll(()=>read("document.querySelector('footer').textContent"),{timeout:65000}).toBe("保存しました");
    expect((await readFile(file)).equals(original)).toBe(true);
    const next=await cockpit.add(copy);
    const check=ext==="xlsx"?"document.querySelector('[data-ref=C3]')?.textContent":"document.querySelector('main')?.textContent";
    await expect.poll(()=>cockpit.guest(next,check).catch(()=>""),{timeout:15000}).toContain(expected);
  }
});

test("Office desktop reads cells, document text and slides without PDF",async({cockpit})=>{
  test.skip(process.platform!=="win32" || !process.env.COCKPIT_OFFICE_FIXTURES,"Requires local Office and trusted test files");
  test.setTimeout(240000);
  for(const ext of ["xlsx","docx","pptx"]){
    const name="確認."+ext;
    const file=join(cockpit.directory,name),original=await readFile(join(process.env.COCKPIT_OFFICE_FIXTURES!,name));
    await writeFile(file,original);
    const id=await cockpit.add(file);
    const read=(script:string)=>cockpit.guest(id,script);
    expect((await cockpit.snapshot()).targets.find(item=>item.id===id)?.kind).toBe("office");
    await expect.poll(()=>read("[document.querySelector('main')?.childElementCount||0,document.body.innerText.slice(0,130)]").catch(()=>[]),{timeout:12000}).toEqual([expect.any(Number),expect.stringContaining(ext==="xlsx"?"計算":ext==="docx"?"表の確認":"提案1")]);
    if(ext==="xlsx"){
      expect(await read("document.querySelector('nav').textContent")).not.toContain("hidden");
      await read("document.querySelector('nav button:last-child').click();document.querySelector('[data-ref=B2]').click()");
      expect(await read("[document.querySelector('input').value,document.querySelector('td.active').textContent]")).toEqual(["=1+2","3"]);
    }else if(ext==="docx"){
      expect(await read("document.querySelector('article').innerText")).toContain("表の確認");
      expect(await read("document.querySelector('article script')===null")).toBe(true);
    }else{
      await read("document.querySelector('nav button:last-child').click()");
      await expect.poll(()=>read("document.images[0].naturalWidth")).toBe(1500);
      expect(await read("document.querySelector('pre').innerText")).toContain("提案2");
    }
    expect((await readFile(file)).equals(original)).toBe(true);
  }
});

test("Office desktop previews only explicit files as PDF",async({cockpit})=>{
  test.skip(process.platform!=="win32" || !process.env.COCKPIT_OFFICE_FIXTURES,"Requires local Office and trusted test files");
  test.setTimeout(210000);
  const {app,page,directory,snapshot}=cockpit;
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  await page.evaluate(()=>window.localStorage.setItem("cockpit.disableWebgl","1"));
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  const terminal=page.getByTestId(/^terminal-/u);
  await expect(terminal).toBeVisible();
  const sessionId=(await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(()=>page.evaluate(async id=>(await window.cockpit!.getBootstrap()).workspace.sessions.some(s=>s.id===id),sessionId)).toBe(true);
  // Verify the Windows handoff without opening a real document on the user's desktop.
  await app.evaluate(({shell})=>{
    const opened:string[]=[];
    Reflect.set(shell,"officeTestPaths",opened);
    shell.openPath=async path=>{opened.push(path);return "";};
  });
  const opened=()=>app.evaluate(({shell})=>Reflect.get(shell,"officeTestPaths") as string[]);
  const expected:string[]=[];
  for(const ext of ["docx","xlsx","pptx"]){
    const name="確認."+ext;
    const file=join(directory,name);
    const original=await readFile(join(process.env.COCKPIT_OFFICE_FIXTURES!,name));
    await writeFile(file,original);
    await app.evaluate(({BrowserWindow},payload)=>BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data",payload),{sessionId,data:"\x1b[2J\x1b[H  "+name+"\r\n"});
    const row=terminal.locator(".xterm-rows > div").filter({hasText:name}).first();
    await expect(row).toBeVisible();
    const box=(await row.boundingBox())!;
    await page.mouse.dblclick(box.x+30,box.y+box.height/2);
    const choice=page.locator(".office-options").getByRole("button",{name:/印刷表示（PDF）/u});
    await expect(page.locator(".office-options")).toContainText(name);
    expect((await snapshot()).targets.some(t=>t.name===name)).toBe(false);
    await choice.click();
    await expect(page.getByRole("tab",{name:name+" · PDF",exact:true})).toHaveAttribute("aria-selected","true",{timeout:65000});
    const item=(await snapshot()).targets.find(t=>t.name===name+" · PDF")!;
    expect(item.kind).toBe("pdf");
    await expect.poll(()=>app.evaluate(async({webContents})=>{
      const pdf=webContents.getAllWebContents().filter(w=>w.getURL().startsWith("file:") && w.getURL().includes(".pdf#view="));
      return Promise.all(pdf.map(w=>w.executeJavaScript("document.contentType")));
    }),{timeout:15000}).toEqual(Array((await snapshot()).targets.length).fill("application/pdf"));
    if(ext==="xlsx"){
      const sheet=page.getByLabel("シート",{exact:true});
      await expect(sheet).toBeVisible();
      expect(item.sheets).not.toContain("hidden");
      const name=item.sheets!.at(-1)!;
      await sheet.selectOption(name);
      await expect.poll(async()=>(await snapshot()).targets.find(t=>t.id===item.id)?.sheet,{timeout:60000}).toBe(name);
      await expect(sheet).toBeEnabled();
      await page.getByLabel("セル範囲",{exact:true}).fill("A1:B2");
      await page.getByRole("button",{name:"範囲を表示"}).click();
      await expect(page.locator(".excel-formulas")).toContainText("A1:B2",{timeout:65000});
      await page.locator(".excel-formulas summary").click();
      await expect(page.locator(".excel-formulas")).toContainText("B2 =1+2");
      await expect(sheet).toBeEnabled();
    }
    expect((await readFile(file)).equals(original)).toBe(true);
    expected.push(file);
    await page.getByRole("button",{name:"原本を開く",exact:true}).click();
    await expect.poll(opened).toEqual(expected);
    if(ext==="pptx"){
      await writeFile(file,Buffer.concat([original,Buffer.from("changed")]));
      const tabId=(await snapshot()).tabId;
      const result=await page.evaluate(({tabId,targetId})=>window.cockpit!.preview!.request({
        action:"open-office",tabId,targetId,
      }),{tabId,targetId:item.id});
      expect(result.ok).toBe(false);
      expect(await opened()).toEqual(expected);
    }
  }
});

test("Codex article and video links open from both hard-wrapped rows", async ({cockpit})=>{
  test.setTimeout(90000);
  const {app,page,directory}=cockpit;
  await ensureSplitViewport(page);
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  await page.evaluate(()=>window.localStorage.setItem("cockpit.disableWebgl","1"));
  const folder=join(directory,"products","cli-cockpit","07_作業記録","20261221-作業一覧ツアーとDEMO1");
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,"DEMO1-preview.html"),"<h1>Article</h1>");
  await copyFile(resolve("tests/e2e/green-tone.mp4"),join(folder,"input-destination.mp4"));
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await page.keyboard.press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  const terminal=page.getByTestId(/^terminal-/u);
  await expect(terminal).toBeVisible();
  const sessionId=(await terminal.getAttribute("data-testid"))!.slice(9);
  const clicks=await page.evaluateHandle(()=>{
    const paths:string[]=[];
    window.addEventListener("cockpit-preview-file",event=>paths.push((event as globalThis.CustomEvent<{path:string}>).detail.path));
    return paths;
  });
  const data="\x1b[2J\x1b[H  記事の確認版を開く (products/cli-cockpit/07_作業記録/20261221-作業一覧ツアーと\r\n  DEMO1/DEMO1-preview.html)\r\n  新作のRemotion動画を見る (products/cli-cockpit/07_作業記録/20261221-作業一覧ツ\r\n  アーとDEMO1/input-destination.mp4)";
  const send=()=>app.evaluate(({BrowserWindow},payload)=>BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data",payload),{sessionId,data});
  await send();
  for(const [label,cell,name,count] of [
    ["記事の確認版",30,"DEMO1-preview.html",1],["アーとDEMO1",4,"input-destination.mp4",1],
    ["DEMO1-preview.html",7,"DEMO1-preview.html",1],["新作のRemotion",32,"input-destination.mp4",1],
    ["記事の確認版",4,"DEMO1-preview.html",2],["アーとDEMO1",15,"input-destination.mp4",2]
  ] as const){
    const line=terminal.locator(".xterm-rows > div").filter({hasText:label}).first();
    await expect(line).toBeVisible();
    const b=(await line.boundingBox())!;
    const x=b.x+cell*8,y=b.y+b.height/2;
    await page.mouse.move(5,5);
    await page.mouse.move(x,y);
    await expect(terminal.locator(".xterm-screen")).toHaveClass(/xterm-cursor-pointer/u);
    await page.mouse.click(x,y,{clickCount:count});
    await expect.poll(()=>clicks.evaluate(paths=>paths.at(-1))).toBe("products/cli-cockpit/07_作業記録/20261221-作業一覧ツアーとDEMO1/"+name);
    await expect(page.getByRole("tab",{name,exact:true})).toHaveAttribute("aria-selected","true");
  }
  expect((await cockpit.snapshot()).targets.map(t=>t.source).sort()).toEqual([join(folder,"DEMO1-preview.html"),join(folder,"input-destination.mp4")].sort());
});

test("double click opens the chosen wrapped document and screen picker follows the terminal", async ({cockpit},info)=>{
  test.setTimeout(90000);
  const {app,page,directory}=cockpit;
  await ensureSplitViewport(page);
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  await page.evaluate(()=>window.localStorage.setItem("cockpit.disableWebgl","1"));
  await mkdir(join(directory,"output"));
  const old=join(directory,"old.html");
  await writeFile(old,"<h1>Old</h1>");
  await writeFile(join(directory,"output","提案書 2026.html"),"<h1>Proposal</h1>");
  await writeFile(join(directory,"output","費用.pdf"),pdfFixture("Costs"));
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  const terminal=page.getByTestId(/^terminal-/u);
  await expect(terminal).toBeVisible();
  const sessionId=(await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await expect.poll(()=>page.evaluate(async id=>(await window.cockpit!.getBootstrap()).workspace.sessions.some(s=>s.id===id),sessionId)).toBe(true);
  const send=async(data:string)=>app.evaluate(({BrowserWindow},payload)=>BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data",payload),{sessionId,data});
  await cockpit.add(old);
  await send("\x1b[2J\x1b[H① 提案書（68ページ）\r\n  (output/提\r\n  案書 2026.html)\r\n\r\n② 費用の相談（1ページ）\r\n  (output/費\r\n  用.pdf)\r\n普通の文章");
  const dbl=async(text:string)=>{
    const row=terminal.locator(".xterm-rows > div").filter({hasText:text}).first();
    await expect(row).toBeVisible();
    const b=(await row.boundingBox())!;
    await page.mouse.dblclick(b.x+30,b.y+b.height/2);
  };
  const selected=(name:string)=>expect(page.getByRole("tab",{name,exact:true})).toHaveAttribute("aria-selected","true");
  await dbl("普通の文章");
  await selected("old.html");
  await dbl("① 提案書");
  await selected("提案書 2026.html");
  await dbl("用.pdf");
  await selected("費用.pdf");
  await page.getByRole("button",{name:"画面の資料を開く"}).click();
  const options=page.locator(".screen-file-options strong");
  await expect(options).toHaveCount(2);
  await expect(options.filter({hasText:"費用の相談"})).toBeVisible();
  await page.screenshot({path:info.outputPath("choose.png")});
  await options.filter({hasText:"提案書"}).click();
  await selected("提案書 2026.html");
  if (process.platform === "win32") {
    const prefix = "DEMO1下書き_修正依頼を漏らさない";
    const suffix = "仕組み_20261223";
    const folder = join(directory, "営業・広報", "07_作業記録");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, prefix + suffix + ".html"), "<h1>Wrapped</h1>");
    await writeFile(join(folder, prefix + suffix + ".md"), "# Wrapped");
    await writeFile(join(directory, suffix + ".html"), "<h1>Wrong file</h1>");
    const head = join(folder, prefix);
    await send("\x1b[2J\x1b[H  " + head + "\r\n  " + suffix + ".html\r\n\r\n  " + head + "\r\n  " + suffix + ".md");
    await dbl(suffix + ".html");
    await selected(prefix + suffix + ".html");
    await expect(page.getByRole("tab", { name: suffix + ".html", exact: true })).toHaveCount(0);
    await dbl(suffix + ".md");
    await selected(prefix + suffix + ".md");
    await send("\x1b[2J\x1b[H  "+prefix+suffix+".html");
    await dbl(prefix+suffix+".html");
    await selected(prefix + suffix + ".html");
    await writeFile(join(directory,prefix+suffix+".html"),"<h1>Second file</h1>");
    await page.getByRole("tab",{name:prefix+suffix+".md",exact:true}).click();
    await dbl(prefix+suffix+".html");
    await expect(options).toHaveCount(2);
    await page.getByRole("dialog",{name:"ファイル・URLを追加"}).getByRole("button",{name:"閉じる"}).click();
    await send("\x1b[2J\x1b[H  " + head + "\r\n  " + suffix + ".html\r\n\r\n  " + head + "\r\n  " + suffix + ".md");
    await dbl(head.slice(0, 8));
    await selected(prefix + suffix + ".html");
    await page.getByRole("button", { name: "画面の資料を開く" }).click();
    await expect(options).toHaveCount(2);
    await options.filter({ hasText: prefix + suffix + ".md" }).click();
    await selected(prefix + suffix + ".md");
    await page.getByRole("tab", { name: "提案書 2026.html", exact: true }).click();
  }
  const external=info.outputPath("scratchpad","future-me","compare_v2.jpg");
  await mkdir(dirname(external),{recursive:true});
  const png=await pngFixture(app);
  await writeFile(external,Buffer.from(await app.evaluate(({nativeImage},data)=>
    nativeImage.createFromBuffer(Buffer.from(data,"base64")).toJPEG(90).toString("base64"),png.toString("base64")),"base64"));
  await send("\x1b[2J\x1b[H  "+external);
  const outside=page.getByRole("button",{name:/作業フォルダ外のファイルを開く/u});
  await expect(terminal.locator(".xterm-rows")).toContainText("compare_v2.jpg");
  await page.getByRole("button",{name:"画面の資料を開く"}).click();
  await expect(outside).toContainText(external);
  await expect(page.getByRole("tab",{name:"compare_v2.jpg"})).toHaveCount(0);
  await page.getByRole("dialog",{name:"ファイル・URLを追加"}).getByRole("button",{name:"閉じる"}).click();
  await selected("提案書 2026.html");
  // The path length depends on the output directory. Locate the actual glyphs
  // on either side of a soft wrap instead of requiring the basename in one row.
  const point=await terminal.locator(".xterm-rows").evaluate(rows=>{
    const walker=document.createTreeWalker(rows,window.NodeFilter.SHOW_TEXT);
    const nodes: (typeof walker.currentNode)[]=[];
    let line="";
    while(walker.nextNode()){
      const node=walker.currentNode;
      nodes.push(node);
      line+=node.textContent;
    }
    const name="compare_v2.jpg";
    const start=line.indexOf(name);
    if(start<0) throw new Error("Missing external image path");
    let offset=start+Math.floor(name.length/2);
    for(const node of nodes){
      const length=node.textContent?.length??0;
      if(offset>=length){ offset-=length;continue; }
      const range=document.createRange();
      range.setStart(node,offset);
      range.setEnd(node,offset+1);
      const rect=range.getBoundingClientRect();
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    }
    throw new Error("Missing terminal cell");
  });
  await page.mouse.dblclick(point.x,point.y);
  await expect(outside).toContainText(external);
  await outside.click();
  await selected("compare_v2.jpg");

  const images=join(directory,"scratchpad","clinic","img");
  await mkdir(images,{recursive:true});
  for(const name of ["4案の比較.jpg","案1_断面図の医院.jpg"]) await writeFile(join(images,name),await readFile(external));
  await send("\x1b[2J\x1b[H › [image] 4案の比較.jpg (3MB)\r\n › [image] 案1_断面図の医院.jpg (2.2MB)");
  await expect(terminal.locator(".xterm-rows")).toContainText("4案の比較.jpg");
  await page.getByRole("button",{name:"画面の資料を開く"}).click();
  await expect(options).toHaveCount(2);
  await options.filter({hasText:"4案の比較.jpg"}).click();
  await selected("4案の比較.jpg");
  await dbl("案1_断面図の医院.jpg");
  await selected("案1_断面図の医院.jpg");
  const webp=info.outputPath("home_calf_m.webp");
  const encoded=await page.evaluate(()=>document.createElement("canvas").toDataURL("image/webp").split(",")[1]);
  await writeFile(webp,Buffer.from(encoded,"base64"));
  await send("\x1b[2J\x1b[H  "+webp+"  │ https://example.invalid");
  await expect(terminal.locator(".xterm-rows")).toContainText("home_calf_m.webp");
  await page.getByRole("button",{name:"画面の資料を開く"}).click();
  await expect(outside).toContainText(webp);
  await outside.click();
  await selected("home_calf_m.webp");
  const webpId=(await cockpit.snapshot()).targets.find(item=>item.source===webp)!.id;
  await expect.poll(()=>cockpit.guest(webpId,"document.images[0]?.naturalWidth").catch(()=>0)).toBe(300);

  const toggle=page.getByTestId("preview-toggle");
  await toggle.click();
  await send("\x1b[2J\x1b[H(output/費用.pdf)");
  await expect(terminal.locator(".xterm-rows")).toContainText("費用.pdf");
  await toggle.click();
  await selected("費用.pdf");
});

test("release notes stay available after reading without interrupting startup", async ({cockpit},info)=>{
  const {page}=cockpit;
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const notes=page.getByRole("dialog",{name:"リリースノート"});
  await expect(notes).toHaveCount(0);
  await page.reload();
  await button("新機能").click();
  await expect(notes.getByText("会話から資料を開く")).toBeVisible();
  await expect(button("新機能")).toHaveCount(0);
  await page.screenshot({path:info.outputPath("notes.png")});
  await notes.getByRole("button",{name:"使い方とショートカット"}).click();
  await expect(page.getByText("表示が崩れたとき",{exact:true})).toBeVisible();
  await button("リリースノート").click();
  await expect(notes).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(notes).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("launcher")).toBeVisible();
  await expect(button("新機能")).toHaveCount(0);
  await button("設定").click();
  await button("リリースノート").click();
  await expect(notes).toBeVisible();
  await notes.getByRole("button",{name:"閉じる"}).click();
  await expect(notes).toHaveCount(0);
  await page.keyboard.press("F1");
  await button("リリースノート").click();
  await expect(notes).toBeVisible();
});

test("tabbed settings fit small windows and keep changes after closing",async({cockpit},info)=>{
  const {page}=cockpit;
  const gear=page.getByRole("button",{name:"設定",exact:true});
  const dialog=page.getByRole("dialog",{name:"設定",exact:true});
  const tab=(name:string)=>dialog.getByRole("tab",{name,exact:true});
  await page.setViewportSize({width:760,height:600});
  await gear.click();
  await expect(tab("画面表示")).toBeFocused();
  await page.getByTestId("ui-modern").click();
  await page.getByTestId("compact-sidebar").check();
  await page.screenshot({path:info.outputPath("settings.png")});
  await tab("画面表示").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("通知")).toHaveAttribute("aria-selected","true");
  await page.getByTestId("notify-master").uncheck();
  await expect(page.getByTestId("notify-idle")).toBeDisabled();
  await page.getByTestId("notify-master").check();
  await page.getByTestId("notify-idle").check();
  await tab("キー操作").click();
  await page.getByTestId("ctrl-c-toggle").check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(gear).toBeFocused();
  await page.setViewportSize({width:390,height:600});
  await gear.click();
  await expect(page.getByTestId("compact-sidebar")).toBeChecked();
  for(const name of ["画面表示","通知","キー操作","AIと起動","履歴と終了"]){
    await tab(name).click();
    await expect(dialog.getByRole("tabpanel",{name,exact:true})).toBeVisible();
    expect(await dialog.evaluate(d=>[d,...d.querySelectorAll("[role=tabpanel],[role=tablist],footer")].every(e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().bottom<=window.innerHeight))).toBe(true);
    if(name==="キー操作") await expect(page.getByTestId("ctrl-c-toggle")).toBeChecked();
    if(name==="AIと起動") await page.screenshot({path:info.outputPath("small.png")});
  }
  await expect(dialog.getByText(/超過分はすぐに消え/u)).toBeVisible();
  await dialog.getByRole("button",{name:"閉じる"}).click();
  await expect(dialog).toHaveCount(0);
  await gear.click();
  await page.mouse.click(3,3);
  await expect(dialog).toHaveCount(0);
});

test("font defaults from release notes persist and respect individual terminals",async({cockpit},info)=>{
  test.setTimeout(80000);
  const {app,page,directory}=cockpit;
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const settings=page.getByRole("dialog",{name:"設定",exact:true});
  const larger=button("文字を大きくする");
  await button("新機能").click();
  await button("AIと起動を開く").click();
  await expect(page.getByTestId("show-google")).toBeVisible();
  await button("リリースノート").click();
  await button("文字サイズを設定").click();
  await page.getByTestId("ui-modern").click();
  await larger.click();
  await larger.click();
  await expect(settings.locator(".font-sample")).toHaveCSS("font-size","15px");
  await page.screenshot({path:info.outputPath("font.png")});
  await page.keyboard.press("Escape");
  await expect.poll(async()=>page.evaluate(async()=>(await window.cockpit!.getBootstrap()).workspace.settings.terminalFontSize)).toBe(15);
  await page.reload();
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  const row=page.locator(".session-list .session-row").first();
  const menu=page.getByTestId("session-menu");
  const checkSize=async(size:string)=>{
    await row.click({button:"right"});
    await expect(menu.getByText(size,{exact:true})).toBeVisible();
  };
  await checkSize("15px");
  await menu.getByText("A+",{exact:true}).click();
  await page.keyboard.press("Escape");
  await button("設定").click();
  await button("13pxに戻す").click();
  await page.keyboard.press("Escape");
  await checkSize("16px");
  await menu.getByText("16px",{exact:true}).click();
  await expect(menu.getByText("13px",{exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  await button("設定").click();
  await larger.click();
  await page.keyboard.press("Escape");
  await checkSize("14px");
});

test("focus mode gives the PDF more height without losing the conversation or current page",async({cockpit},info)=>{
  test.setTimeout(85000);
  const {page,app,directory}=cockpit;
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  await button("設定").click();
  await page.getByTestId("ui-modern").click();
  await page.keyboard.press("Escape");
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  const terminal=page.getByTestId(/^terminal-/u);
  await expect(terminal).toBeVisible();
  const sessionId=(await terminal.getAttribute("data-testid"))!.slice("terminal-".length);
  await app.evaluate(({BrowserWindow},id)=>BrowserWindow.getAllWindows()[0].webContents.send("cockpit:pty-data",
    {sessionId:id,data:"資料を開きました。2ページ目を確認してください。\r\n"}),sessionId);
  const doc=join(directory,"report.pdf");
  await writeFile(doc,pdfFixture("FirstPage","NeedleOnSecondPage"));
  // Compare both modes from the same split layout at the actual window size.
  if (await page.locator(".preview-workspace.is-narrow").isVisible()) {
    await button("サイドバーを折りたたむ").click();
    await expect(page.locator(".preview-workspace.is-narrow")).toHaveCount(0);
  }
  await cockpit.add(doc);
  const current=()=>app.evaluate(async({webContents,BrowserWindow})=>{
    const contents=webContents.getAllWebContents().find(wc=>wc.getURL().includes(".pdf"));
    const frame=contents?.mainFrame.framesInSubtree.find(f=>f.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
    const view=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>"webContents" in v && v.webContents===contents);
    return {id:contents?.id,height:view?.getBounds().height??0,
      page:await frame?.executeJavaScript("document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar')?.pageNo")};
  });
  await expect.poll(async()=>(await current()).page).toBe(1);
  await button("資料内を検索").click();
  const field=page.getByRole("textbox",{name:"資料内を検索"});
  await field.fill("NeedleOnSecondPage");
  await field.press("Enter");
  await expect.poll(async()=>(await current()).page).toBe(2);
  await field.press("Escape");
  await expect(field).toBeHidden();
  const surface=page.getByTestId("preview-surface");
  const original=Math.floor((await surface.boundingBox())!.height);
  await expect.poll(async()=>(await current()).height).toBe(original);
  const before=await current();
  const focus=button("集中モード");
  await focus.click();
  for(const selector of [".sidebar",".session-toolbar",".tab-bar",".preview-workspace-toolbar",".preview-target-bar",".preview-location",".preview-comparison-actions",".preview-footer"]){
    await expect(page.locator(selector).first()).toBeHidden();
  }
  await expect(page.locator(".preview-cli")).toBeVisible();
  await expect.poll(async()=>(await current()).height).toBeGreaterThan(original+180);
  const focusedHeight=Math.floor((await surface.boundingBox())!.height);
  await expect.poll(async()=>(await current()).height).toBe(focusedHeight);
  const reading=await current();
  expect(reading).toMatchObject({page:2,id:before.id});
  await expect(terminal).toBeVisible();
  await writeFile(info.outputPath("reading-height.json"),JSON.stringify({before:original,after:reading.height,page:reading.page}));
  const image=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
  await writeFile(info.outputPath("reading.png"),Buffer.from(image,"base64"));
  await button("操作欄を表示").click();
  await expect(page.locator(".preview-target-bar")).toBeVisible();
  await expect(page.locator(".tab-bar")).toBeHidden();
  await button("操作欄を隠す").click();
  await focus.click();
  await expect(page.locator(".tab-bar")).toBeVisible();
  await expect.poll(current).toEqual(before);
  await button("プレビューを拡大").click();
  await expect(page.locator(".preview-cli")).toBeHidden();
  await expect(page.locator(".tab-bar")).toBeHidden();
  await expect.poll(async()=>(await current()).height).toBe(reading.height);
  await button("並べて表示に戻す").click();
  await expect(page.locator(".preview-cli")).toBeVisible();
  await expect.poll(current).toEqual(before);
});

test("practice tour never sends or changes a draft and reopens from Sessions",async({cockpit},info)=>{
  test.setTimeout(85000);
  const {page,app,directory}=cockpit;
  const tour=page.getByTestId("desk-tour");
  const button=(name:string)=>tour.getByRole("button",{name,exact:true});
  const start=page.getByRole("button",{name:"作業一覧を試す"});
  await expect(tour).toHaveCount(0);
  await page.getByRole("button",{name:"新機能"}).click();
  await start.click();
  await expect(tour).toBeVisible();
  await tour.screenshot({path:info.outputPath("tour-start.png")});
  await button("次へ").click();
  await tour.getByRole("textbox").fill("練習用の依頼");
  await button("次へ").click();
  await button("端末に貼り付ける").click();
  await expect(tour.getByRole("status")).toContainText("練習用の依頼");
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  await expect(start).toBeFocused();
  await page.getByRole("button",{name:"画面表示を開く"}).click();
  await page.getByTestId("ui-modern").click();
  await page.keyboard.press("Escape");
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler("cockpit:pty-spawn");
    ipcMain.handle("cockpit:pty-spawn",(_event,request:SpawnSessionRequest)=>({session:{...request,status:"idle",startedAt:Date.now(),shouldRestore:true}}));
  });
  const launcher=page.getByTestId("launcher");
  await launcher.getByRole("combobox",{name:"プロジェクト"}).fill(directory);
  await launcher.getByRole("combobox",{name:"プロジェクト"}).press("Escape");
  await launcher.getByRole("button",{name:/Start Session/u}).click();
  await expect(page.getByTestId(/^terminal-/u)).toBeVisible();
  await page.getByTestId("desk-open").click();
  const original=page.getByTestId("desk").locator(".session-draft");
  await original.fill("作業中の下書き");
  await start.click();
  await tour.getByRole("button",{name:/売上の分析/u}).click();
  await button("次へ").click();
  await expect(tour.getByRole("textbox")).not.toHaveValue("練習用の依頼");
  await button("次へ").click();
  await button("作業後の貼り付けを予約").click();
  await expect(tour.getByText("予約中（練習）")).toBeVisible();
  await tour.screenshot({path:info.outputPath("tour-queue.png")});
  await button("予約を解除").click();
  await button("次へ").click();
  await button("選んだ下書きに追記").click();
  await expect(tour.getByRole("status")).toContainText("先月と比べて");
  await button("戻る").click();
  await button("次へ").click();
  await button("ツアーを終了").click();
  await expect(original).toHaveValue("作業中の下書き");
  await expect(start).toBeFocused();
  await expect(page.getByTestId("desk").getByText("予約を解除")).toHaveCount(0);
});

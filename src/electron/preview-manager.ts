import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, realpath, readFile, rename, writeFile, rm } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { BaseWindow, clipboard, dialog, session, shell, WebContentsView, webContents } from "electron";

import { officeEdits, renderOffice, OfficePreviewError } from "./office-preview";
import { officeFile, localPreviewUrl, previewCaptureMetricsSchema, previewPdfMetricsSchema, previewSavedSchema, previewViewportSchema } from "../shared/preview";
import { attachmentPaths } from "./claude-attachments";
import { ContextPreviewInput } from "../shared/preview-context-input";
import { cacheGrant, createGrant, createPreviewCache, escapeHtml, fileResponse, grantDocument, PREVIEW_SCHEME, previewKind, resolvePreviewAsset, resolvePreviewCandidates, resolvePreviewSiteAsset, signature } from "./preview-files";
import { PreviewPageReview } from "./preview-page-review";
import { releasePreviewCache } from "./preview-cache";
import { captureFullPage, MAX_PAGE_PNG_BYTES, replaceScreenshotFile } from "./preview-screenshot";
import { freezePreviewAnimations } from "./preview-animation";
import { t } from "../shared/i18n";

import type { BrowserWindow, Rectangle } from "electron";
import type { PreviewCapture, PreviewRequest, PreviewResult, PreviewSnapshot, PreviewTarget, PreviewVersionComparison, PreviewViewport } from "../shared/preview";
import type { PreviewGrant } from "./preview-files";

interface TargetRecord {
  markups?: Set<string>;
  tabId: string;
  target: PreviewTarget;
  grant?: PreviewGrant;
  query?: string;
  view?: WebContentsView;
  pendingStamp?: string;
  hiddenAt?: number;
  loadedRevision?: number;
  loading?: boolean;
  loadPromise?: Promise<void>;
  scroll?: { x: number; y: number; time: number; zoom: number };
  fullscreen?: boolean;
  emulation?: string;
}

export class PreviewManager {
  private floating?: { record: TargetRecord; host: BaseWindow };
  private readonly positions = new Map<string, { scroll?: TargetRecord["scroll"]; pdf?: string }>();
  private readonly records = new Map<string, TargetRecord>();
  private readonly previewSession = session.fromPartition(`cockpit-preview-${randomUUID()}`);
  // Chromium blocks PDF extension modules in an in-memory partition. Keep only
  // the built-in PDF viewer in its own persistent partition, with no preload.
  private readonly pdfSession = session.fromPartition("persist:cockpit-preview-pdf");
  private window: BrowserWindow | null = null;
  private active: { id: string; tabId: string; bounds: Rectangle; viewport?: PreviewViewport } | null = null;
  private cacheDirectory = "";
  private officePending?: { tabId: string; cancelled: boolean };
  private pageReview?: PreviewPageReview;
  private pollTimer?: ReturnType<typeof setInterval>;
  private polling = false;
  private captureInProgress = false;
  private markupBytes = 0;
  private disposed = false;
  private saving: Promise<void> = Promise.resolve();
  private requestedOpening: Promise<void> = Promise.resolve();
  private pendingRequests = 0;
  private readonly contextInputs = new Map<string, ContextPreviewInput>();
  private readonly generatedCaches = new Set<string>();
  private readonly retiredCaches = new Set<string>();
  private readonly cacheVersions = new Map<string, string[]>();

  constructor(private readonly dataDirectory: string, private readonly changed: (snapshot: PreviewSnapshot) => void,
    private readonly sessionDirectory: (tabId: string, sessionId: string) => string | undefined = () => undefined,
    private readonly claudeId:(sessionId:string)=>string|undefined=()=>undefined) {}

  forgetInput(sessionId: string): void { this.contextInputs.delete(sessionId); }

  handleInput(tabId: string, sessionId: string, data: string): void {
    if (this.disposed || !this.sessionDirectory(tabId, sessionId)) return;
    if (!this.contextInputs.has(sessionId)) {
      if (this.contextInputs.size >= 128) this.contextInputs.delete(this.contextInputs.keys().next().value!);
      this.contextInputs.set(sessionId, new ContextPreviewInput());
    }
    const paths = this.contextInputs.get(sessionId)!.push(data);
    if (!paths.length || this.pendingRequests >= 16) return;
    this.pendingRequests++;
    this.requestedOpening = this.requestedOpening.then(async () => {
      if (this.disposed) return;
      const directory = this.sessionDirectory(tabId, sessionId);
      const discovery = await resolvePreviewCandidates(directory, paths, true);
      for (const file of discovery.files) {
        if (this.disposed || this.sessionDirectory(tabId, sessionId) !== directory) return;
        const result = await this.request({ action: "add", tabId, source: file.source, siteRoot: file.siteRoot });
        if (result.ok && !this.disposed) this.changed({ ...result.value, requestedOpen: true });
      }
    }).catch(() => undefined).finally(() => { this.pendingRequests--; });
  }

  async initialize(workspaceTabIds?: readonly string[]): Promise<void> {
    this.cacheDirectory = await createPreviewCache();
    this.pageReview = new PreviewPageReview(this.cacheDirectory);
    const fullscreenAllowed = (wc: Electron.WebContents | null, permission: string): boolean => permission === "fullscreen"
      && this.active !== null && this.records.get(this.active.id)?.view?.webContents.id === wc?.id;
    this.previewSession.setPermissionRequestHandler((wc, permission, callback) => callback(fullscreenAllowed(wc, permission)));
    this.previewSession.setPermissionCheckHandler((wc, permission) => fullscreenAllowed(wc, permission));
    this.previewSession.on("will-download", (event) => event.preventDefault());
    this.pdfSession.setPermissionRequestHandler((wc, permission, callback) => callback(fullscreenAllowed(wc, permission)));
    this.pdfSession.setPermissionCheckHandler((wc, permission) => fullscreenAllowed(wc, permission));
    this.pdfSession.on("will-download", (event) => event.preventDefault());
    this.pdfSession.webRequest.onBeforeRequest((details, callback) => {
      let fileUrl = details.url;
      try { const url = new URL(details.url); url.hash = ""; fileUrl = url.href; } catch { /* Other URLs are denied below. */ }
      const allowed = details.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/")
        || details.url.startsWith("chrome://resources/") || details.url.startsWith("chrome-untrusted://pdf-viewer/")
        || details.url.startsWith("blob:") || details.url.startsWith("data:") || details.url === "about:blank"
        || [...this.records.values()].some((record) => record.target.kind === "pdf" && record.grant?.cached && fileUrl === pathToFileURL(record.grant.cached).href);
      callback({ cancel: !allowed });
    });
    this.previewSession.protocol.handle(PREVIEW_SCHEME, (request) => this.respond(request));
    this.previewSession.webRequest.onBeforeRequest((details, callback) => {
      let allowed = false;
      try {
        const url = new URL(details.url);
        const record = this.records.get(url.hostname);
        if (url.protocol === `${PREVIEW_SCHEME}:`) allowed = Boolean(record);
        else if (url.protocol === "file:") allowed = [...this.records.values()].some((item) => item.target.kind === "pdf" && item.grant?.cached && url.href === pathToFileURL(item.grant.cached).href);
        else if (["data:", "blob:", "about:", "chrome-extension:"].includes(url.protocol)) allowed = true;
        else {
          const owner = [...this.records.values()].find((item) => item.view?.webContents.id === details.webContentsId);
          const source = owner ? localPreviewUrl(owner.target.source) : null;
          if (source) {
            if (url.protocol === "ws:" || url.protocol === "wss:") url.protocol = url.protocol === "ws:" ? "http:" : "https:";
            allowed = localPreviewUrl(url.href) !== null && url.origin === new URL(source).origin;
          }
        }
      } catch { /* Reject malformed URLs. */ }
      callback({ cancel: !allowed });
    });
    try {
      const parsed = previewSavedSchema.safeParse(JSON.parse(await readFile(join(this.dataDirectory, "preview.json"), "utf8")));
      const allowed = workspaceTabIds ? new Set(workspaceTabIds) : undefined;
      let removed = false;
      if (parsed.success) for (const tab of parsed.data) {
        if (allowed && !allowed.has(tab.tabId)) { removed = true; continue; }
        for (const item of tab.targets) {
          if (officeFile(item.source)) { removed = true; continue; }
          const kind = previewKind(item.source);
          if (kind && !this.records.has(item.id)) this.records.set(item.id, { tabId: tab.tabId,
            target: { ...item, name: this.targetName(item.source, item.siteRoot), kind, revision: 0, updated: false } });
        }
      }
      if (removed) { this.save(); await this.saving; }
    } catch { /* First launch or invalid saved preview state. */ }
    this.pollTimer = setInterval(() => { void this.poll(); }, 750);
    this.pollTimer.unref();
  }

  attach(window: BrowserWindow): void {
    this.window = window;
    this.pageReview?.attach(window);
    window.on("resize", () => { if (this.active) this.clampBounds(); });
    window.on("closed", () => { this.dispose(); });
  }

  snapshot(tabId: string): PreviewSnapshot {
    return { tabId, targets: [...this.records.values()].filter((item) => item.tabId === tabId).map((item) => ({ ...item.target })) };
  }
  private emit(record: TargetRecord): void { if (!this.disposed) this.changed(this.snapshot(record.tabId)); }
  private save(): void {
    const tabs = new Map<string, Array<{ id: string; source: string; siteRoot?: string }>>();
    for (const record of this.records.values()) {
      if (officeFile(record.target.source)) continue;
      const items = tabs.get(record.tabId) ?? [];
      items.push({ id: record.target.id, source: record.target.source, siteRoot: record.target.siteRoot }); tabs.set(record.tabId, items);
    }
    const contents = JSON.stringify([...tabs].map(([tabId, targets]) => ({ tabId, targets })));
    this.saving = this.saving.catch(() => undefined).then(async () => {
      const temporary = join(this.dataDirectory, `preview-${randomUUID()}.tmp`);
      try { await writeFile(temporary, contents, "utf8"); await rename(temporary, join(this.dataDirectory, "preview.json")); }
      catch { await rm(temporary, { force: true }).catch(() => undefined); }
    });
  }

  async request(request: PreviewRequest): Promise<PreviewResult> {
    try {
      if (this.disposed) return { ok: false, error: "failed" };
      if (request.action === "discover") {
        let directory=this.sessionDirectory(request.tabId,request.sessionId);
        // A newly mounted terminal can receive a click before the 300 ms workspace save.
        // Retry only that tab/session mapping, never substitute another working folder.
        if(request.manual && !directory){
          for(let retry=0;retry<6 && !directory;retry++){
            await new Promise<void>(resolve=>setTimeout(resolve,100));
            if(this.disposed) return {ok:false,error:"failed"};
            directory=this.sessionDirectory(request.tabId,request.sessionId);
          }
        }
        const id=request.manual && request.attachments?.length ? this.claudeId(request.sessionId) : undefined;
        const originals=id && directory ? await attachmentPaths(directory,id,request.paths.filter(path=>request.attachments?.includes(path))) : undefined;
        const paths=[...new Set(request.paths.flatMap(path=>originals?.has(path)?[...originals.get(path)!]:[path]))];
        const discovery=await resolvePreviewCandidates(directory,paths.slice(0,12),true,request.manual);
        for(let offset=12;offset<paths.length;offset+=12){
          const extra=await resolvePreviewCandidates(directory,paths.slice(offset,offset+12),true,request.manual);
          discovery.files.push(...extra.files);
          discovery.unresolved ||= extra.unresolved;
        }
        if(id && (this.claudeId(request.sessionId)!==id || this.sessionDirectory(request.tabId,request.sessionId)!==directory)) return {ok:false,error:"invalid"};
        return { ok: true, value: this.snapshot(request.tabId), discovery };
      } else if (request.action === "pick" || request.action === "pick-site") {
        if (!this.window) return { ok: false, error: "failed" };
        const defaultPath=request.sessionId ? this.sessionDirectory(request.tabId,request.sessionId) : undefined;
        const result = await dialog.showOpenDialog(this.window, request.action === "pick-site"
          ? { defaultPath, title: t("サイトのフォルダーを開く"), properties: ["openDirectory"] }
          : { defaultPath, properties: ["openFile"], filters: [{ name: "Preview", extensions: ["html", "htm", "md", "txt", "csv", "tsv", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "mp4", ...(process.platform === "win32" ? ["docx","xlsx","pptx"] : [])] }] });
        if (!result.canceled && result.filePaths[0]) return this.request({ action: "add", tabId: request.tabId, source: result.filePaths[0], officeConfirmed: officeFile(result.filePaths[0]) });
      } else if (request.action === "add") {
        const url = localPreviewUrl(request.source);
        if (/^\w+:\/\//u.test(request.source) && !url) return { ok: false, error: "invalid" };
        if (url && request.siteRoot) return { ok: false, error: "invalid" };
        const grant = url ? undefined : await createGrant(randomUUID(), request.source, request.siteRoot);
        const source = url ?? grant!.source;
        const office = !url && officeFile(source);
        if (office && (!request.officeConfirmed || !officeFile(request.source) || request.siteRoot)) return {ok:false,error:"invalid"};
        if(office && grant && request.printOffice) grant.kind="pdf";
        const key = (value?: string): string | undefined => process.platform === "win32" ? value?.toLowerCase() : value;
        const existing = [...this.records.values()].find((item) => item.tabId === request.tabId && (!office || item.target.kind===grant?.kind) && key(item.target.source) === key(source) && key(item.target.siteRoot) === key(grant?.siteRoot));
        let focusId = existing?.target.id;
        if (!existing) {
          if (this.snapshot(request.tabId).targets.length >= 20 || new Set([...this.records.values()].map((item) => item.tabId)).size >= 32 && ![...this.records.values()].some((item) => item.tabId === request.tabId)) return { ok: false, error: "failed" };
          const id = grant?.id ?? randomUUID();
          focusId = id;
          const record: TargetRecord = { tabId: request.tabId, target: { id, kind: grant?.kind ?? "web", name: this.targetName(source, grant?.siteRoot)+(office && request.printOffice?" · PDF":""), source, ...(grant?.siteRoot ? { siteRoot: grant.siteRoot } : {}), revision: 0, updated: false }, grant };
          // A conversion may take seconds. Do not expose a pending record to poll/show.
          if (office && grant) {
            if (this.officePending) return {ok:false,error:"office-busy"};
            const pending = {tabId:request.tabId,cancelled:false};
            this.officePending = pending;
            try { await cacheGrant(grant, this.cacheDirectory); }
            finally { this.officePending = undefined; }
            if (pending.cancelled || this.disposed || this.snapshot(request.tabId).targets.length >= 20) {
              if (grant.cached) await rm(grant.cached,{force:true});
              return {ok:false,error:"failed"};
            }
          }
          this.records.set(id, record);
          if (grant) await this.prepare(record, office);
          this.save(); this.emit(record);
        }
        return { ok: true, value: { ...this.snapshot(request.tabId), focusId } };
      } else if (request.action === "hide") {
        if (this.active?.tabId === request.tabId) this.hide();
      } else if (request.action === "clear") {
        if (this.floating?.record.tabId===request.tabId) this.dock();
        for(const key of this.positions.keys()) if(key.startsWith(request.tabId+"\n")) this.positions.delete(key);
        if (this.officePending?.tabId === request.tabId) this.officePending.cancelled = true;
        if (this.active?.tabId === request.tabId) this.hide();
        for (const [id, record] of this.records) if (record.tabId === request.tabId) {
          this.pageReview?.remove(id);
          if (record.view) { this.window?.contentView.removeChildView(record.view); record.view.webContents.close(); }
          for (const path of this.cacheVersions.get(id) ?? []) this.retiredCaches.add(path);
          this.cacheVersions.delete(id); this.records.delete(id);
        }
        this.save(); this.changed(this.snapshot(request.tabId));
      } else if (request.action !== "list") {
        const record = this.records.get(request.targetId);
        if (!record || record.tabId !== request.tabId) return { ok: false, error: "invalid" };
        if (request.action === "popout") {
          if (!this.window || !record.view || this.active?.id!==record.target.id || record.loading || this.captureInProgress || record.fullscreen) return {ok:false,error:"busy"};
          if (this.floating?.record===record) this.dock();
          else this.detachReader(record, record.view);
          return {ok:true,value:this.snapshot(request.tabId)};
        }
        if (request.action === "sheet") {
          if (!record.grant?.sheets || (request.sheet && !record.grant.sheets.includes(request.sheet))) return {ok:false,error:"invalid"};
          await this.prepare(record,false,request.sheet,request.range??"");
          if (this.active?.id===record.target.id) await this.load(record);
          return {ok:true,value:this.snapshot(request.tabId)};
        }
        if(request.action==="save-office-copy"){
          const grant=record.grant,view=record.view,revision=record.target.revision;
          if(!this.window || !grant || !view || grant.kind!=="office" || record.loading || record.target.updated ||
            !officeFile(grant.source) || (this.active?.id!==record.target.id && !record.target.detached))return {ok:false,error:"invalid"};
          const valid=async()=>this.records.get(record.target.id)===record && record.view===view &&
            record.target.revision===revision && !record.target.updated && await signature(grant.source)===grant.dependencies.get(grant.source);
          const payload=await view.webContents.executeJavaScript("window.getOfficeChanges?.()");
          const parsed=officeEdits.safeParse(payload);
          if(!parsed.success || !await valid())return {ok:false,error:"invalid"};
          const ext=extname(grant.source);
          const picked=await dialog.showSaveDialog(this.window,{
            title:t("コピーの保存先を選ぶ"),
            defaultPath:join(dirname(grant.source),basename(grant.source,ext)+"-edited"+ext),
            filters:[{name:ext.slice(1).toUpperCase(),extensions:[ext.slice(1)]}]
          });
          if(picked.canceled)return {ok:true,value:this.snapshot(record.tabId)};
          const dest=picked.filePath;
          if(!dest||extname(dest).toLowerCase()!==ext.toLowerCase()||!/^[a-z]:[\\/][^:]+$/iu.test(dest)||!await valid())return {ok:false,error:"invalid"};
          const tmp=join(this.cacheDirectory,randomUUID()+ext.toLowerCase());
          try {
            await renderOffice(grant.source,tmp,"","",false,parsed.data);
            if(!await valid() || JSON.stringify(await view.webContents.executeJavaScript("window.getOfficeChanges?.()"))!==JSON.stringify(payload))return {ok:false,error:"invalid"};
            await copyFile(tmp,dest,constants.COPYFILE_EXCL);
            await view.webContents.executeJavaScript("window.officeSaved?.()").catch(()=>undefined);
            return {ok:true,value:this.snapshot(record.tabId),officeSaved:dest};
          } finally {await rm(tmp,{force:true}).catch(()=>undefined)}
        }
        if (request.action === "open-office") {
          const file = record.grant?.source;
          if (!file || !officeFile(file) || !["pdf","office"].includes(record.target.kind) || !record.grant?.cached ||
            await realpath(file) !== file || await signature(file) !== record.grant.dependencies.get(file)) {
            return {ok:false,error:"invalid"};
          }
          if (await shell.openPath(file)) return {ok:false,error:"failed"};
          return {ok:true,value:this.snapshot(request.tabId)};
        }
        if (request.action === "read-markup") {
          if(!record.markups?.has(request.path) || await realpath(request.path)!==request.path) return {ok:false,error:"invalid"};
          const image=await readFile(request.path);
          return {ok:true,value:this.snapshot(request.tabId),markupImage:"data:image/png;base64,"+image.toString("base64")};
        }
        if (request.action === "markup") {
          if (record.target.revision !== request.revision || record.target.updated || record.target.error) return {ok:false,error:"invalid"};
          const bytes = Buffer.from(request.image.slice("data:image/png;base64,".length),"base64");
          if (bytes.length < 33 || bytes.subarray(0,8).toString("hex") !== "89504e470d0a1a0a" ||
              bytes.readUInt32BE(16)>1600 || bytes.readUInt32BE(20)>1600) return {ok:false,error:"invalid"};
          if (this.markupBytes + bytes.length > 64*1024*1024) return {ok:false,error:"too-large"};
          const markupPath=join(this.cacheDirectory,randomUUID()+".png");
          this.markupBytes+=bytes.length;
          try { await writeFile(markupPath,bytes,{flag:"wx",mode:0o600}); }
          catch (error) { this.markupBytes-=bytes.length; throw error; }
          this.generatedCaches.add(markupPath);
          (record.markups??=new Set()).add(markupPath);
          return {ok:true,value:this.snapshot(request.tabId),markupPath};
        }
        if (request.action === "reveal") {
          if (!record.grant) return { ok:false, error:"invalid" };
          shell.showItemInFolder(record.grant.source);
          return { ok:true, value:this.snapshot(request.tabId) };
        }
        if (request.action === "find") {
          const contents = record.view?.webContents;
          if (this.active?.id !== request.targetId || !contents || contents.isDestroyed()) return { ok:false, error:"invalid" };
          if (!request.text) contents.stopFindInPage("clearSelection");
          else contents.findInPage(request.text, { forward:request.forward, findNext:record.query !== request.text });
          record.query = request.text;
          return { ok:true, value:this.snapshot(request.tabId) };
        }
        if (request.action === "history") {
          return { ok: true, value: this.snapshot(request.tabId), versions: this.pageReview?.list(record.target.id) ?? [] };
        } else if (request.action === "compare-versions") {
          const comparison = await this.pageReview?.compare(record.target.id, request.beforeId, request.afterId);
          return comparison ? { ok: true, value: this.snapshot(request.tabId), comparison, versions: this.pageReview?.list(record.target.id) } : { ok: false, error: "invalid" };
        } else if (request.action === "review-pages") {
          this.hide();
          const shown = await this.pageReview?.present(record.target.id, [request.before, request.after], request.highlight);
          return shown ? { ok: true, value: this.snapshot(request.tabId) } : { ok: false, error: "failed" };
        } else if (request.action === "hide-review") {
          this.pageReview?.hide(record.target.id);
        } else if (request.action === "screenshot") {
          return this.screenshot(record, request.destination);
        } else if (request.action === "capture") {
          if (this.captureInProgress) return { ok: false, error: "busy" };
          if (record.target.kind === "video" || this.active?.id !== record.target.id || !record.view || record.loading || record.target.error) return { ok: false, error: "invalid" };
          this.captureInProgress = true;
          try {
          const wc = record.view.webContents;
          if (request.viewport && record.target.kind === "web") {
            const current: unknown = await wc.executeJavaScript("({width:innerWidth,height:innerHeight})");
            const actual = previewViewportSchema.safeParse(current);
            if (!this.active || this.active.id !== record.target.id) return { ok: false, error: "invalid" };
            if (!actual.success || actual.data.width !== request.viewport.width || actual.data.height !== request.viewport.height) {
              this.active.viewport = request.viewport; record.emulation = undefined; this.clampBounds();
            }
          }
          const position = request.position;
          let timeout: ReturnType<typeof setTimeout> | undefined;
          let captureStyle: string | undefined;
          let restoreAnimations: (() => Promise<void>) | undefined;
          try {
            if (["web", "markdown"].includes(record.target.kind)) restoreAnimations = await freezePreviewAnimations(wc);
            // Viewer controls are not part of the image being compared. Keep
            // their layout space but omit hover/focus styling from both captures.
            if (record.target.kind === "image") captureStyle = await wc.insertCSS("#fit{visibility:hidden!important}");
            const readMetrics = async (): Promise<{ root: unknown; pdf: unknown }> => {
              const root: unknown = await wc.executeJavaScript(`new Promise(resolve=>{${position ? `scrollTo(${position.x},${position.y});` : ""}requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({viewport:{width:Math.round(innerWidth),height:Math.round(innerHeight)},position:{x:Math.max(0,Math.round(scrollX)),y:Math.max(0,Math.round(scrollY))}})))})`);
              let pdf: unknown;
              if (record.target.kind === "pdf") {
                const deadline = Date.now() + 2400;
                const findViewer = () => wc.mainFrame.framesInSubtree.find((item) => item.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
                let frame = findViewer();
                while (!frame && Date.now() < deadline && !wc.isDestroyed() && this.active?.id === record.target.id) {
                  await new Promise<void>((resolve) => setTimeout(resolve, 25)); frame = findViewer();
                }
                pdf = await frame?.executeJavaScript(`new Promise(resolve=>{
                  const deadline=performance.now()+${Math.max(0, deadline - Date.now())};let last='',stable=0;
                  const read=()=>{const toolbar=document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar');
                    const value={toolbarBottom:Math.max(0,toolbar?.getBoundingClientRect().bottom||0),ready:toolbar?.loadProgress>=100,page:typeof toolbar?.pageNo==='number'&&toolbar.pageNo>=1?toolbar.pageNo:undefined,zoom:typeof toolbar?.viewportZoom==='number'?toolbar.viewportZoom:undefined};
                    const key=JSON.stringify(value);stable=key===last?stable+1:0;last=key;
                    if((value.page!==undefined&&value.zoom>0&&toolbar?.loadProgress>=100&&stable>=2)||performance.now()>deadline){resolve(value);return}
                    requestAnimationFrame(read)};read()})`).catch(() => undefined);
              }
              return { root, pdf };
            };
            const raw = await Promise.race([readMetrics(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Preview capture timeout")), 3000); })]);
            const metrics = previewCaptureMetricsSchema.safeParse(raw.root);
            const pdfMetrics = previewPdfMetricsSchema.safeParse(raw.pdf);
            if (!metrics.success || this.active?.id !== record.target.id || wc.isDestroyed()) return { ok: false, error: "failed" };
            if (record.target.kind === "pdf" && (!pdfMetrics.success || !pdfMetrics.data.ready)) return { ok: false, error: "failed" };
            let image = await wc.capturePage();
            const size = image.getSize();
            if (image.isEmpty() || size.width < 1 || size.height < 1) return { ok: false, error: "failed" };
            const scale = Math.min(1, 1600 / size.width, 1600 / size.height);
            if (scale < 1) image = image.resize({ width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)), quality: "best" });
            const imageSize = image.getSize(); const encoded = image.toPNG();
            if (encoded.length > 12 * 1024 * 1024 || this.active?.id !== record.target.id) return { ok: false, error: "failed" };
            const capture: PreviewCapture = { ...metrics.data, width: imageSize.width, height: imageSize.height,
              image: `data:image/png;base64,${encoded.toString("base64")}`, capturedAt: Date.now(),
              pdf: record.target.kind === "pdf" ? { page: pdfMetrics.success ? pdfMetrics.data.page : undefined, zoom: pdfMetrics.success ? pdfMetrics.data.zoom : undefined,
                ignoredTop: pdfMetrics.success ? Math.min(imageSize.height, Math.ceil(pdfMetrics.data.toolbarBottom / metrics.data.viewport.height * imageSize.height)) : 0 } : undefined };
            let comparison: PreviewVersionComparison | undefined;
            if (["web", "markdown"].includes(record.target.kind) && request.baseline !== undefined) {
              if (request.baseline) {
                capture.page = await this.pageReview?.baseline(record.target.id, wc, capture);
              } else {
                comparison = await this.pageReview?.current(record.target.id, wc, capture);
                capture.page = comparison?.after.page;
              }
            }
            return { ok: true, value: this.snapshot(request.tabId), capture, comparison, versions: this.pageReview?.list(record.target.id) };
          } finally {
            if (timeout) clearTimeout(timeout);
            await restoreAnimations?.();
            if (captureStyle && !wc.isDestroyed()) await wc.removeInsertedCSS(captureStyle).catch(() => undefined);
          }
          } finally { this.captureInProgress = false; }
        } else if (request.action === "remove") {
          if(this.floating?.record===record) this.dock();
          await this.rememberPosition(record);
          this.pageReview?.remove(record.target.id);
          if (this.active?.id === request.targetId) this.hide();
          if (record.view) { this.window?.contentView.removeChildView(record.view); record.view.webContents.close(); }
          for (const path of this.cacheVersions.get(request.targetId) ?? []) this.retiredCaches.add(path);
          this.cacheVersions.delete(request.targetId);
          this.records.delete(request.targetId); this.save(); this.emit(record);
        } else if (request.action === "refresh") {
          if (localPreviewUrl(record.target.source)) { record.target.revision++; record.target.error = undefined; }
          else await this.prepare(record);
          if (this.active?.id === record.target.id) await this.load(record);
          this.emit(record);
        } else {
          if (this.active?.id !== record.target.id) this.hide();
          record.hiddenAt = undefined;
          this.active = { id: record.target.id, tabId: record.tabId, bounds: request.bounds, viewport: record.target.kind === "web" ? request.viewport : undefined };
          if (record.target.revision === 0 && !localPreviewUrl(record.target.source)) await this.prepare(record);
          else if (record.target.updated && !["pdf", "video", "office"].includes(record.target.kind)) {
            await this.prepare(record);
            if (record.grant) for (const path of record.grant.dependencies.keys()) record.grant.dependencies.set(path, await signature(path));
          }
          await this.load(record);
          if (this.active?.id === record.target.id && record.view) {
            this.clampBounds(); record.view.setVisible(true); record.view.webContents.setAudioMuted(false);
          }
        }
      }
      return { ok: true, value: this.snapshot(request.tabId) };
    } catch (error) { return { ok: false, error: error instanceof OfficePreviewError ? error.reason : "missing" }; }
  }

  private async screenshot(record: TargetRecord, destination: "clipboard" | "file"): Promise<PreviewResult> {
    if (this.captureInProgress) return { ok: false, error: "busy" };
    if (!["web", "markdown"].includes(record.target.kind)) return { ok: false, error: "unsupported" };
    if (!this.window || !record.view || record.loading || record.target.error || this.active?.id !== record.target.id) return { ok: false, error: "invalid" };
    const wc = record.view.webContents, revision = record.target.revision;
    const current = (): boolean => !this.disposed && this.active?.id === record.target.id && this.active.tabId === record.tabId
      && this.records.get(record.target.id) === record && record.target.revision === revision && !record.loading && !wc.isDestroyed();
    this.captureInProgress = true;
    let temporary: string | undefined;
    try {
      const captured = await captureFullPage(wc, current, () => {
        record.emulation = undefined;
        if (!wc.isDestroyed() && this.active?.id === record.target.id && this.window && !this.window.isDestroyed()) this.clampBounds();
      });
      if (!captured.ok) return captured;
      if (!current()) return { ok: false, error: "invalid" };
      const size = captured.image.getSize();
      if (destination === "clipboard") {
        clipboard.writeImage(captured.image);
      } else {
        const name = Array.from(record.target.name, (character) => character.codePointAt(0)! < 32 ? "_" : character)
          .join("").replace(/[<>:"/\\|?*]/gu, "_").slice(0, 120).replace(/[. ]+$/u, "") || "preview";
        const picked = await dialog.showSaveDialog(this.window!, {
          title: t("ページ全体をPNGで保存"), defaultPath: `${name}-page.png`,
          filters: [{ name: "PNG", extensions: ["png"] }], properties: ["showOverwriteConfirmation"],
        });
        if (picked.canceled) return { ok: true, value: this.snapshot(record.tabId), screenshot: { ...size, destination, canceled: true } };
        if (!picked.filePath || !current()) return { ok: false, error: "invalid" };
        const png = captured.image.toPNG();
        if (png.length > MAX_PAGE_PNG_BYTES) return { ok: false, error: "too-large" };
        temporary = join(dirname(picked.filePath), `.cockpit-capture-${randomUUID()}.tmp`);
        await writeFile(temporary, png, { flag: "wx" });
        if (!current()) return { ok: false, error: "invalid" };
        if (!await replaceScreenshotFile(temporary, picked.filePath, current)) return { ok: false, error: "invalid" };
        temporary = undefined;
      }
      return { ok: true, value: this.snapshot(record.tabId), screenshot: { ...size, destination } };
    } catch { return { ok: false, error: "failed" }; }
    finally {
      if (temporary) await rm(temporary, { force: true }).catch(() => undefined);
      this.captureInProgress = false;
    }
  }

  private async prepare(record: TargetRecord, prepared = false, sheet?:string,range?:string): Promise<void> {
    try {
      if (!record.grant) record.grant = await createGrant(record.target.id, record.target.source, record.target.siteRoot);
      if (!prepared) await cacheGrant(record.grant, this.cacheDirectory, sheet,range);
      if(record.grant.sheets) {
        record.target.sheets=record.grant.sheets;
        record.target.range=record.grant.range;
        record.target.formulas=record.grant.formulas;
        record.target.sheet=record.grant.sheet;
      }
      if (record.grant.cached) {
        this.generatedCaches.add(record.grant.cached);
        if (this.records.get(record.target.id) !== record) {
          this.retiredCaches.add(record.grant.cached);
          return;
        }
        const versions = this.cacheVersions.get(record.target.id) ?? [];
        versions.push(record.grant.cached);
        while (versions.length > 2) this.retiredCaches.add(versions.shift()!);
        this.cacheVersions.set(record.target.id, versions);
      }
      record.target.revision = record.grant.revision;
      record.target.updated = false; record.target.error = undefined;
    } catch (error) {
      if (error instanceof OfficePreviewError) throw error;
      record.target.error = "missing";
    }
    this.emit(record);
  }
  private targetName(source: string, siteRoot?: string): string {
    const url = localPreviewUrl(source);
    if (url) { const parsed = new URL(url); return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`; }
    return siteRoot ? `${basename(siteRoot)} · /${relative(siteRoot, source).split(sep).join("/").replace(/index\.html$/iu, "")}` : basename(source);
  }
  private sitePath(grant: PreviewGrant): string {
    return `/${relative(grant.root, grant.source).split(sep).map(encodeURIComponent).join("/").replace(/index\.html$/iu, "")}`;
  }
  private async openSitePage(record: TargetRecord, value: string): Promise<void> {
    const grant = record.grant;
    if (!grant?.siteRoot || this.disposed) return;
    try {
      const url = new URL(value);
      if (url.protocol !== `${PREVIEW_SCHEME}:` || url.hostname !== record.target.id) return;
      const source = await resolvePreviewSiteAsset(grant, url.pathname);
      if (!source || ![".html", ".htm"].includes(extname(source).toLowerCase()) || this.disposed || !this.records.has(record.target.id)) return;
      const result = await this.request({ action: "add", tabId: record.tabId, source, siteRoot: grant.siteRoot });
      if (result.ok && !this.disposed) this.changed({ ...result.value, requestedOpen: true });
    } catch { /* A missing or escaped page never opens another application. */ }
  }
  // Reparent the existing sandboxed view instead of loading a duplicate.
  private detachReader(record: TargetRecord, view: WebContentsView): void {
    this.dock();
    const host = new BaseWindow({ title: record.target.name, width: 980, height: 800, minWidth: 320, minHeight: 240, show: false });
    const fit = () => {
      if (host.isDestroyed() || view.webContents.isDestroyed()) return;
      const [width,height] = host.getContentSize();
      view.setBounds({x:0,y:0,width,height});
    };
    this.floating={record,host};
    host.on("resize",fit);
    host.on("close",()=>{ if(this.floating?.host===host) this.dock(false); });
    try {
      if(record.emulation){view.webContents.disableDeviceEmulation();record.emulation=undefined;}
      this.window!.contentView.removeChildView(view);
      host.contentView.addChildView(view);
      record.target.detached=true;
      fit(); host.show(); this.emit(record);
    } catch(error){ this.dock(); throw error; }
  }

  private dock(close=true): void {
    if(!this.floating) return;
    const {record,host}=this.floating;
    this.floating=undefined;
    delete record.target.detached;
    const view=record.view;
    if(view && !host.isDestroyed()) host.contentView.removeChildView(view);
    if(view && !view.webContents.isDestroyed() && !this.disposed && this.window && !this.window.isDestroyed()){
      const active=this.active?.id===record.target.id;
      view.setVisible(active);
      view.webContents.setAudioMuted(!active);
      this.window.contentView.addChildView(view);
      if(active) this.clampBounds();
      else record.hiddenAt=Date.now();
      this.emit(record);
    }
    if(close && !host.isDestroyed()) host.close();
  }

  private async rememberPosition(record: TargetRecord): Promise<void> {
    const wc=record.view?.webContents;
    if(!record.grant || officeFile(record.target.source)) return;
    let pdf: string|undefined;
    let scroll=record.scroll;
    if(wc && !wc.isDestroyed()) {
      const read = async () => {
        if(record.target.kind==="pdf"){
          const viewer=wc.mainFrame.framesInSubtree.find(f=>f.url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/"));
          const position=await viewer?.executeJavaScript("(()=>{const t=document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar');return [t?.pageNo,t?.viewportZoom]})()");
          if(Array.isArray(position) && Number.isSafeInteger(position[0]) && position[0]>0 && Number.isFinite(position[1]) && position[1]>0)
            pdf="page="+position[0]+"&zoom="+Math.round(position[1]*100);
        } else {
          const state=await wc.executeJavaScript("({x:scrollX,y:scrollY,time:document.querySelector('video')?.currentTime||0,zoom:Number(document.getElementById('image')?.dataset.zoom)||0})");
          if(state && [state.x,state.y,state.time].every(Number.isFinite)) scroll=state;
        }
      };
      await Promise.race([read().catch(()=>undefined),new Promise(resolve=>setTimeout(resolve,250))]);
    }
    if(!pdf && !scroll) return;
    const key=record.tabId+"\n"+record.target.source;
    this.positions.delete(key);
    this.positions.set(key,{pdf,scroll});
    if(this.positions.size>40) this.positions.delete(this.positions.keys().next().value!);
  }

  private clampBounds(): void {
    if (!this.active || !this.window) return;
    const record = this.records.get(this.active.id);
    if (!record?.view || record.target.detached) return;
    const view = record.view;
    const [width, height] = this.window.getContentSize();
    if (record?.fullscreen) {
      view.setBounds({ x: 0, y: 0, width, height });
      if (record.emulation) { view.webContents.disableDeviceEmulation(); record.emulation = undefined; }
      return;
    }
    const box = this.active.bounds;
    const x = Math.max(0, Math.min(box.x, width - 1)); const y = Math.max(0, Math.min(box.y, height - 1));
    view.setBounds({ x, y, width: Math.max(1, Math.min(box.width, width - x)), height: Math.max(1, Math.min(box.height, height - y)) });
    const viewport = this.active.viewport;
    if (viewport) {
      const visible = view.getBounds();
      const scale = Math.min(1, visible.width / viewport.width, visible.height / viewport.height);
      const key = `${viewport.width}:${viewport.height}:${scale}`;
      if (record.emulation !== key) {
        view.webContents.enableDeviceEmulation({ screenPosition: "desktop", screenSize: viewport, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: viewport, scale });
        record.emulation = key;
      }
    } else if (record.emulation) { view.webContents.disableDeviceEmulation(); record.emulation = undefined; }
  }
  private hide(): void {
    const old = this.active ? this.records.get(this.active.id) : undefined;
    this.active = null;
    if (!old?.view || old.target.detached || old.view.webContents.isDestroyed()) return;
    if (old.query) { old.view.webContents.stopFindInPage("clearSelection"); old.query=undefined; }
    old.hiddenAt = Date.now();
    old.view.setVisible(false);
    old.view.webContents.setAudioMuted(true);
    void old.view.webContents.executeJavaScript(`(()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});document.querySelectorAll('video,audio').forEach(v=>v.pause());return {x:scrollX,y:scrollY,time:document.querySelector('video')?.currentTime||0,zoom:Number(document.getElementById('image')?.dataset.zoom)||0}})()`)
      .then((value: unknown) => { if (value && typeof value === "object" && "time" in value) old.scroll = value as TargetRecord["scroll"]; }).catch(() => undefined);
  }
  private load(record: TargetRecord): Promise<void> {
    if (record.loadPromise) return record.loadPromise;
    const operation = (async (): Promise<void> => {
      while (this.window && !this.disposed) {
        const revision = record.target.revision;
        await this.loadOne(record);
        if (record.target.revision === revision) break;
        // A refresh arriving during navigation belongs to a newer revision.
        // All joined callers must wait for that revision, including when the
        // superseded navigation failed after refresh cleared its old error.
        record.target.error = undefined;
      }
    })(); record.loadPromise = operation;
    const clear = (): void => { if (record.loadPromise === operation) record.loadPromise = undefined; };
    void operation.then(clear, clear);
    return operation;
  }

  private async loadOne(record: TargetRecord): Promise<void> {
    if (!this.window || record.loading || this.disposed) return;
    if (record.target.error) return;
    if (record.view && record.loadedRevision === record.target.revision) return;
    const revision = record.target.revision;
    record.loading = true;
    try {
      if (!record.view) {
        const view = new WebContentsView({ webPreferences: { session: record.target.kind === "pdf" ? this.pdfSession : this.previewSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, plugins: true, devTools: false, backgroundThrottling: true, navigateOnDragDrop: false } });
        record.view = view; view.setVisible(false);
        this.window.contentView.addChildView(view);
        view.webContents.setWindowOpenHandler(({ url }) => { void this.openSitePage(record, url); return { action: "deny" }; });
        const navigationAllowed = (url: string): boolean => {
          try {
            const candidate = new URL(url);
            if (record.target.kind === "pdf" && url.startsWith("chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/")) return true;
            if (record.target.kind === "pdf" && record.grant?.cached) {
              candidate.hash = "";
              if (candidate.href === pathToFileURL(record.grant.cached).href) return true;
            }
            const source = localPreviewUrl(record.target.source);
            if (source) return localPreviewUrl(url) !== null && candidate.origin === new URL(source).origin;
            return candidate.protocol === `${PREVIEW_SCHEME}:` && candidate.hostname === record.target.id;
          } catch { return false; }
        };
        view.webContents.on("will-navigate", (event, url) => {
          if (!navigationAllowed(url)) event.preventDefault();
          else if (record.grant?.siteRoot && new URL(url).pathname !== new URL(view.webContents.getURL()).pathname) {
            event.preventDefault(); void this.openSitePage(record, url);
          }
        });
        view.webContents.on("will-frame-navigate", (event) => { if (!navigationAllowed(event.url) && !event.url.startsWith("about:")) event.preventDefault(); });
        view.webContents.on("will-redirect", (event, url) => { if (!navigationAllowed(url)) event.preventDefault(); });
        view.webContents.on("will-attach-webview", (event) => event.preventDefault());
        view.webContents.on("enter-html-full-screen", () => { record.fullscreen = true; this.clampBounds(); });
        view.webContents.on("leave-html-full-screen", () => { record.fullscreen = false; this.clampBounds(); });
        view.webContents.on("render-process-gone", () => { if (record.view !== view) return; record.target.error = "unsupported"; this.emit(record); });
        view.webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
          if (record.view === view && isMainFrame && code !== -3) { record.target.error = "missing"; this.emit(record); }
        });
        view.webContents.on("did-finish-load", () => {
          if (record.view !== view) return;
          // Navigation can reset Chromium's emulation even when its key is unchanged.
          record.emulation = undefined;
          if (this.active?.id === record.target.id) this.clampBounds();
          this.emit(record);
          if (record.scroll) {
            const state = record.scroll;
            void view.webContents.executeJavaScript(`(()=>{if(${record.target.kind === 'image'} && typeof render==='function')render(${Number(state.zoom)||0});scrollTo(${Number(state.x) || 0},${Number(state.y) || 0});const v=document.querySelector('video');if(v){v.pause();const restore=()=>{v.currentTime=Math.min(${Number(state.time) || 0},v.duration||0);v.pause()};if(v.readyState>=1)restore();else v.addEventListener('loadedmetadata',restore,{once:true})}})()`).catch(() => undefined);
          }
          if (this.active?.id !== record.target.id && !record.target.detached) {
            view.setVisible(false); view.webContents.setAudioMuted(true);
            void view.webContents.executeJavaScript("document.querySelectorAll('video,audio').forEach(v=>v.pause())").catch(() => undefined);
          }
        });
      }
      if (record.view.webContents.getURL()) {
        const old = await record.view.webContents.executeJavaScript(`(()=>{const v=document.querySelector('video');if(v)v.pause();return {x:scrollX,y:scrollY,time:v?.currentTime||0,zoom:Number(document.getElementById('image')?.dataset.zoom)||0}})()`).catch(() => undefined) as TargetRecord["scroll"];
        if (old) record.scroll = old;
      }
      const key=record.tabId+"\n"+record.target.source;
      const remembered=this.positions.get(key);
      if(remembered){
        record.scroll??=remembered.scroll;
        this.positions.delete(key);
      }
      // Chromium's PDF extension does not reliably inject into a custom-scheme
      // document. Grant exactly this immutable PDF cache URL in the isolated session.
      const url = record.target.kind === "pdf" && record.grant?.cached ? `${pathToFileURL(record.grant.cached).href}#${remembered?.pdf??"view=FitH"}&navpanes=${/\.pptx$/iu.test(record.target.source)?1:0}`
        : localPreviewUrl(record.target.source) ?? `${PREVIEW_SCHEME}://${record.target.id}${record.grant?.siteRoot ? this.sitePath(record.grant) : `/${encodeURIComponent(basename(record.target.source))}`}?v=${record.target.revision}`;
      const focusedBeforeLoad = webContents.getFocusedWebContents();
      await record.view.webContents.loadURL(url);
      if (record.target.kind === "image") await record.view.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
        const image=document.querySelector('img');if(!image){reject(new Error('Image preview unavailable'));return}
        const timer=setTimeout(()=>reject(new Error('Image decode timeout')),3000);
        image.decode().then(()=>{clearTimeout(timer);if(image.naturalWidth)resolve(true);else reject(new Error('Image preview unavailable'))},error=>{clearTimeout(timer);reject(error)})
      })`);
      if (focusedBeforeLoad && focusedBeforeLoad !== record.view.webContents && !focusedBeforeLoad.isDestroyed()
        && webContents.getFocusedWebContents() === record.view.webContents) focusedBeforeLoad.focus();
      record.target.error = undefined; record.loadedRevision = revision;
    } catch { record.target.error = record.target.kind === "image" ? "unsupported" : "missing"; this.emit(record); }
    finally { record.loading = false; }
  }

  private async respond(request: globalThis.Request): Promise<globalThis.Response> {
    try {
      const url = new URL(request.url);
      const record = this.records.get(url.hostname);
      const grant = record?.grant;
      if (!grant || !grant.cached || !["GET", "HEAD"].includes(request.method)) return new globalThis.Response(null, { status: 403 });
      if (grant.siteRoot) {
        const asset = await resolvePreviewSiteAsset(grant, url.pathname);
        if (!asset) return new globalThis.Response(null, { status: 404 });
        if (!url.pathname.endsWith("/") && !extname(url.pathname) && basename(asset) === "index.html") {
          return new globalThis.Response(null, { status: 302, headers: { Location: `${url.pathname}/${url.search}` } });
        }
        if (grant.dependencies.size < 200) grant.dependencies.set(asset, await signature(asset));
        const response = await fileResponse(asset === grant.source ? grant.cached : asset, request);
        if ([".html", ".htm"].includes(extname(asset).toLowerCase())) response.headers.set("Content-Security-Policy", "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'");
        if (extname(asset).toLowerCase() === ".svg") response.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
        return response;
      }
      const mainPath = `/${encodeURIComponent(basename(grant.source))}`;
      const isMain = url.pathname === mainPath;
      if (isMain && !url.searchParams.has("asset")) {
        if (grant.kind === "pdf") return fileResponse(grant.cached, request, "application/pdf");
        if (grant.kind === "web") {
          const response = await fileResponse(grant.cached, request, "text/html; charset=utf-8");
          response.headers.set("Content-Security-Policy", "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'");
          return response;
        }
        return new globalThis.Response(await grantDocument(grant), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'" } });
      }
      if (grant.kind==="office") return new globalThis.Response(null,{status:404});
      const asset = isMain ? grant.cached : await resolvePreviewAsset(grant, url.pathname);
      if (!asset) return new globalThis.Response(escapeHtml("Asset unavailable"), { status: 403 });
      if (asset !== grant.cached && grant.dependencies.size < 200) grant.dependencies.set(asset, await signature(asset));
      const response = await fileResponse(asset, request);
      if (extname(asset).toLowerCase() === ".svg") response.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
      return response;
    } catch { return new globalThis.Response(null, { status: 404 }); }
  }

  // Retain the last two hidden static readers for quick switches. Never evict
  // web forms, PDF viewers, videos, active targets or an in-flight capture.
  private releaseHiddenReaders(): void {
    if (!this.window || this.captureInProgress || this.disposed) return;
    const now = Date.now();
    const hidden: TargetRecord[] = [];
    for (const record of this.records.values()) {
      if (record.hiddenAt === undefined || !record.view || record.loading || record.loadPromise ||
          record.fullscreen || record.target.detached || this.active?.id === record.target.id || !record.grant?.cached) continue;
      if (record.target.kind === "markdown" || record.target.kind === "image" ||
          (record.target.kind === "office" && !record.view.webContents.isDestroyed() && record.view.webContents.getTitle()==="reader")) hidden.push(record);
    }
    hidden.sort((a,b) => b.hiddenAt! - a.hiddenAt!);
    for (const [index, record] of hidden.entries()) {
      if (index < 2 && now - record.hiddenAt! < 60_000) continue;
      const view = record.view!;
      this.window.contentView.removeChildView(view);
      record.view = undefined;
      record.hiddenAt = undefined;
      record.loadedRevision = undefined;
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  }

  private pollCycle = 0;
  private async poll(): Promise<void> {
    if (this.polling || this.disposed) return;
    this.polling = true;
    try {
      this.releaseHiddenReaders();
      this.pollCycle = (this.pollCycle + 1) % 4;
      for (const record of this.records.values()) {
        if (!record.grant || record.loading) continue;
        const visible = () => this.active?.id === record.target.id || this.floating?.record === record;
        if (!visible() && this.pollCycle !== 1 && !record.pendingStamp) continue;
        const parts: string[] = [];
        let changed = false;
        try {
          for (const [path, previous] of record.grant.dependencies) { const current = await signature(path); parts.push(current); if (current !== previous) changed = true; }
          const fingerprint = parts.join("|");
          if (record.target.error === "missing" && !changed && record.loadedRevision === record.target.revision) {
            record.target.error = undefined;
            this.emit(record);
          } else if (record.target.error === "missing") { changed = true; }
          if (changed && record.pendingStamp === fingerprint) {
            const firstUpdate = !record.target.updated;
            record.target.updated = true;
            if (visible() && !["pdf", "video", "office"].includes(record.target.kind)) {
              await this.prepare(record);
              for (const path of record.grant.dependencies.keys()) record.grant.dependencies.set(path, await signature(path));
              await this.load(record);
            }
            if (firstUpdate || !record.target.updated) this.emit(record);
          }
          record.pendingStamp = changed ? fingerprint : undefined;
        } catch { if (record.target.error !== "missing") { record.target.error = "missing"; this.emit(record); } }
      }
      for (const path of this.retiredCaches) {
        try { await rm(path, { force: true }); this.retiredCaches.delete(path); this.generatedCaches.delete(path); }
        catch { /* A still-streaming version will be retried on the next poll. */ }
      }
    } finally { this.polling = false; }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dock();this.positions.clear();
    this.contextInputs.clear();
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.hide();
    this.pageReview?.dispose();
    for (const record of this.records.values()) if (record.view && !record.view.webContents.isDestroyed()) record.view.webContents.close();
    // Delete only the exact temporary files this instance created; no recursive filesystem operation.
    for (const path of this.generatedCaches) void rm(path, { force: true }).catch(() => undefined);
    void releasePreviewCache(this.cacheDirectory);
  }
}

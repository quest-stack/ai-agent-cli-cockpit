import { Copy, Pin, Search, Camera, Download, ExternalLink, FileImage, FileText, FolderOpen, Globe, Plus, RefreshCw, Video, X } from "lucide-react";
import { rememberVisit } from "./file-history";
import { ReviewContext } from "./review-context";
import { useContext, useCallback, useEffect, useRef, useState } from "react";

import { t } from "../../shared/i18n";
import { validExcelRange, officeFile, localPreviewUrl, previewFrame, previewViewportPresets, previewViewportSchema, previewViewportsSchema } from "../../shared/preview";
import { isPreviewContextFile, previewArtifactPaths, previewDeliveredPaths, previewPaths, previewUrls } from "../../shared/preview-paths";
import { cockpitApi } from "../bridge";
import { Artifacts,collections,type LibraryProps } from "./Artifacts";
import { ResponsivePreviewControls } from "./ResponsivePreviewControls";
import { compareCaptures, VisualComparison } from "./VisualComparison";

import type { PreviewCapture, PreviewFileCandidate, PreviewRequest, PreviewSnapshot, PreviewTarget, PreviewViewport } from "../../shared/preview";
import type { VisualComparisonData } from "./VisualComparison";

const icons = { web: Globe, markdown: FileText, image: FileImage, pdf: FileText, office: FileText, video: Video };

export function NativePreviewPanel({ tabName,pinned,pin,shared,currentSession, browse, onCount, tabId, visible, sessionIds, autoOpen, onAutoOpen, onRequestedOpen }: LibraryProps & { shared?:boolean;
  currentSession?:string; browse:number; onCount:(count:number)=>void;
  tabId: string; visible: boolean; sessionIds: string[]; autoOpen: boolean; onAutoOpen: () => void; onRequestedOpen: () => void;
}) {
  const review=useContext(ReviewContext);
  const [targets, setTargets] = useState<PreviewTarget[]>([]);
  const [selection, setSelection] = useState<string | null>(() => {
    try { return window.localStorage.getItem(`cockpit.previewSelection.${tabId}`); } catch { return null; }
  });
  const [chooser, setChooser] = useState(false);
  const [recent,setRecent] = useState<PreviewTarget[]>([]);
  const [locked,setLocked] = useState(false);
  const [finding,setFinding] = useState<string>();
  const [range,editRange]=useState("");
  const [source, setSource] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [presented, setPresented] = useState<string>();
  const [candidates, setCandidates] = useState<string[]>([]);
  const [fileCandidates, setFileCandidates] = useState<Array<PreviewFileCandidate & { automatic: boolean; delivered: boolean }>>([]);
  const [screenFiles,setScreenFiles]=useState<(PreviewFileCandidate & {title?:string})[]>();
  const openSequence=useRef(0);
  // Only use paths already resolved for this terminal. Revalidate on each
  // explicit request and never use the basename index for automatic delivery.
  const knownFiles = useRef(new Map<string, string[]>());
  const remember = (id:string, files:PreviewFileCandidate[])=>{
    const paths = new Set(knownFiles.current.get(id));
    for(const file of files) if(!file.outsideWorkspace){
      paths.delete(file.source); paths.add(file.source);
    }
    knownFiles.current.set(id,[...paths].slice(-11));
  };
  const [catalog,showCatalog]=useState(false);
  useEffect(()=>{
    if (!browse) return;
    setScreenFiles(undefined);
    setComparison(undefined);
    showCatalog(browse<0);setChooser(true);
  },[browse]);
  useEffect(()=>{
    if (!pin) return;
    collections.set(tabId,{title:tabName??tabId,targets,files:fileCandidates,recent});
    return ()=>{collections.delete(tabId);};
  },[tabId,tabName,targets,fileCandidates,recent,pin]);
  const availableFiles=fileCandidates.filter(file=>!targets.some(target=>target.source===file.source)).reverse();
  const availableUrls=candidates.filter(url=>!targets.some(target=>target.source===url));
  const count=availableFiles.length+availableUrls.length;
  useEffect(()=>onCount(count),[count,onCount]);
  const [unresolved, setUnresolved] = useState(false);
  const [viewports, setViewports] = useState<Record<string, PreviewViewport>>(() => {
    try {
      const parsed = previewViewportsSchema.safeParse(JSON.parse(window.localStorage.getItem(`cockpit.previewViewports.${tabId}`) ?? "{}"));
      return parsed.success ? parsed.data : {};
    } catch { return {}; }
  });
  const [scale, setScale] = useState(1);
  const [baselines, setBaselines] = useState<Record<string, PreviewCapture & { automatic?: boolean }>>({});
  const [lastReview,rememberReview]=useState<{id:string;path:string;notes:string[];before:Omit<PreviewCapture,"image">;sheet?:string;range?:string}>();
  const [comparison, setComparison] = useState<VisualComparisonData>();
  const [capturing, setCapturing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [officeSaving,setOfficeSaving]=useState(false);
  const [copyResult,setCopyResult]=useState<string>();
  const [exportNotice, setExportNotice] = useState<string>();
  const exportingRef = useRef(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const capturingRef = useRef(false);
  const baselineIds = useRef(new Set<string>());
  useEffect(()=>{ baselineIds.current=new Set(Object.keys(baselines)); },[baselines]);
  const autoBaselineRef = useRef<(id: string) => void>(() => undefined);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const currentIdRef = useRef<string | null>(null);
  const autoAdded = useRef(new Set<string>());
  const manualSelection = useRef(false);
  const initialSelection = useRef(selection);
  const restoringSelection = useRef(true);
  const autoPending = useRef(false);
  const autoOpenRef = useRef({ enabled: autoOpen, open: onAutoOpen });
  const requestedOpenRef = useRef(onRequestedOpen);
  const selected = targets.find((target) => target.id === selection) ?? targets[0];
  const selectedId = selected?.id;
  const carrying=pinned?.tabId===tabId && pinned.target.id===selectedId;
  useEffect(()=>{
    if(loaded && pinned?.tabId===tabId && pinned.target.id!==selectedId) pin?.(undefined);
  },[loaded,pinned,tabId,selectedId,pin]);
  const selectedRevision = selected?.revision;
  useEffect(()=>{editRange(selected?.range??"");},[selectedId,selected?.sheet,selected?.range]);
  const changeSheet=async(sheet:string,cells?:string)=>{
    if(!selected || busy) return;
    setBusy(true);setError(undefined);
    try{
      if(await request({action:"sheet",tabId,targetId:selected.id,sheet,range:cells})){
        setBaselines(old=>{const next={...old};delete next[selected.id];return next;});
        editRange(cells??"");
      }
    }finally{setBusy(false);}
  };
  const ready = presented === `${selectedId}:${selectedRevision}`;
  const lastVisit=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(!selected || !visible || !ready || selected.error || !pin || lastVisit.current===selected.id) return;
    lastVisit.current=selected.id;
    rememberVisit(tabName??tabId,selected);
  },[selected,visible,ready,pin,tabName,tabId]);
  const viewport = selected?.kind === "web" ? viewports[selected.id] : undefined;
  const canPresent = visible && !chooser && !comparison && Boolean(selected) && !busy;

  const pinSelection = useCallback((): void => {
    manualSelection.current = true;
    try { window.localStorage.setItem(`cockpit.previewManualSelection.${tabId}`, "true"); } catch { /* Keep in-memory choice. */ }
  }, [tabId]);

  const accept = useCallback((snapshot: PreviewSnapshot): void => {
    if (snapshot.tabId !== tabId) return;
    if (restoringSelection.current) {
      const restored = snapshot.targets.find((target) => target.id === initialSelection.current) ?? snapshot.targets[0];
      let pinned = false;
      try { pinned = window.localStorage.getItem(`cockpit.previewManualSelection.${tabId}`) === "true"; } catch { /* Infer legacy selection. */ }
      manualSelection.current = pinned || Boolean(restored && !isPreviewContextFile(restored.source));
      restoringSelection.current = false;
    }
    setTargets(snapshot.targets); setLoaded(true);
    if (snapshot.requestedOpen && snapshot.focusId) { pinSelection(); setSelection(snapshot.focusId); requestedOpenRef.current(); }
  }, [pinSelection, tabId]);
  const request = useCallback(async (input: PreviewRequest, automatic = false): Promise<boolean> => {
    try {
      const result = await cockpitApi.preview!.request(input);
      if (result.ok) {
        accept(result.value);
        if (input.action === "add" || input.action === "pick" || input.action === "pick-site") setError(undefined);
        if (result.value.focusId && (!automatic || !manualSelection.current)) setSelection(result.value.focusId);
        return true;
      } else setError(result.error === "office-unavailable" ? t("Windows版のWord・Excel・PowerPointのうち、このファイルに対応するアプリが必要です。") :
        result.error === "office-busy" ? t("変換中か、PowerPointが起動中です。しばらく待つか、PowerPointで作業を終えてからお試しください。") :
        result.error === "office-blocked" ? t("この資料は変換できません。保護されたファイル、外部参照、マクロ、50MBを超える資料などはOfficeで確認してください。") :
        result.error === "office-failed" ? t("この資料を表示できませんでした。原本がOfficeで開けるか確認してください。") :
        result.error === "unsupported" ? t("この形式はプレビューできません。") : t("開けませんでした。ファイルの場所やURLを確認してください。"));
    } catch { setError(t("プレビューを読み込めませんでした。もう一度お試しください。")); }
    return false;
  }, [accept]);

  useEffect(() => { autoOpenRef.current = { enabled: autoOpen, open: onAutoOpen }; }, [autoOpen, onAutoOpen]);
  useEffect(() => { requestedOpenRef.current = onRequestedOpen; }, [onRequestedOpen]);
  useEffect(() => {
    const remove = cockpitApi.preview!.onChanged(accept);
    void Promise.resolve().then(() => request({ action: "list", tabId }));
    return remove;
  }, [accept, request, tabId]);
  useEffect(() => {
    if (!selectedId) return;
    try { window.localStorage.setItem(`cockpit.previewSelection.${tabId}`, selectedId); } catch { /* Keep in-memory selection. */ }
    stripRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId, tabId]);
  useEffect(() => {
    try { window.localStorage.setItem(`cockpit.previewViewports.${tabId}`, JSON.stringify(viewports)); } catch { /* Keep in-memory sizes. */ }
  }, [tabId, viewports]);

  const sessionKey = sessionIds.join("|");
  useEffect(()=>{
    let cancelled=false;
    for(const id of knownFiles.current.keys()) if(!sessionKey.split("|").includes(id)) knownFiles.current.delete(id);
    const openFile=async(event:globalThis.Event)=>{
      const {sessionId,path,documents,explicit,attachment}=(event as globalThis.CustomEvent<{sessionId:string;path?:string;attachment?:boolean;documents?:{path:string;title?:string;attachment?:boolean}[];explicit?:boolean}>).detail;
      if(!sessionKey.split("|").includes(sessionId) || (!path && !explicit && locked)) return;
      const id=++openSequence.current;
      const current=()=>!cancelled && id===openSequence.current;
      requestedOpenRef.current();
      setComparison(undefined);setError(undefined);setScreenFiles(undefined);showCatalog(false);setChooser(false);
      setBusy(true);
      try {
        const list=path?[path]:documents?.map(doc=>doc.path)??[];
        const attachments=(path?(attachment?[path]:[]):documents?.filter(doc=>doc.attachment).map(doc=>doc.path)??[])
          .filter(name=>name.length<=255 && !/^(?:[\\/]|~[\\/])|:/u.test(name));
        const normalize=(name:string)=>cockpitApi.platform==="win32"?name.toLowerCase():name;
        const bare=new Set(list.filter(name=>!/[\\/:]/u.test(name)).map(normalize));
        for(const source of knownFiles.current.get(sessionId)??[]){
          const name=normalize(source.split(/[\\/]/u).at(-1)??"");
          if(bare.has(name) && !attachments.some(item=>normalize(item)===name)) list.push(source);
        }
        const matches=new Map<string,PreviewFileCandidate>();
        for(let start=0;start<list.length;start+=12){
          const result=await cockpitApi.preview!.request({action:"discover",tabId,sessionId,paths:list.slice(start,start+12),manual:true,...(attachments.length?{attachments}:{})});
          if(!current()) return;
          if(!result.ok) throw new Error("Discovery failed");
          for(const file of result.discovery?.files??[]) matches.set(normalize(file.source),file);
        }
        const files=[...matches.values()];
        remember(sessionId,files);
        if(files.length===1 && !files[0].outsideWorkspace && !officeFile(files[0].source)){
          pinSelection();
          const file=files[0];
          await request({action:"add",tabId,source:file.source,siteRoot:file.siteRoot});
          return;
        }
        setScreenFiles(files.map(file=>({...file,title:documents?.find(doc=>doc.path===file.label)?.title})));
        setChooser(true);
      } catch {
        if(current()){setScreenFiles([]);setChooser(true);}
      } finally {if(id===openSequence.current) setBusy(false);}
    };
    const handle=(event:globalThis.Event)=>{void openFile(event);};
    window.addEventListener("cockpit-preview-file",handle);
    return ()=>{cancelled=true; window.removeEventListener("cockpit-preview-file",handle);};
  },[sessionKey,tabId,request,pinSelection,locked]);
  useEffect(() => {
    const allowed = new Set(sessionKey.split("|"));
    const tails = new Map<string, string>();
    const checked = new Map<string, number>();
    const pending = new Map<string, Map<string, { automatic: boolean; delivered: boolean }>>();
    const timers = new Map<string, number>();
    const urlTimers = new Map<string, number>();
    let disposed = false;
    const retries=new Map<string,number>();
    type Batch=Array<[string,{automatic:boolean;delivered:boolean}]>;
    const flush = async (sessionId: string,retry?:Batch): Promise<void> => {
      const entries = retry ?? [...(pending.get(sessionId) ?? [])].slice(-12);
      if (!retry) {timers.delete(sessionId);pending.delete(sessionId);}
      else retries.delete(sessionId);
      const paths = entries.map(([path]) => path);
      if (!paths.length) return;
      try {
        const result = await cockpitApi.preview!.request({ action: "discover", tabId, sessionId, paths });
        if (disposed || !result.ok || !result.discovery) return;
        const discovery = result.discovery;
        remember(sessionId,discovery.files);
        // The CLI may announce a file before its write or the initial session save finishes.
        if (!retry && discovery.unresolved && !retries.has(sessionId)) {
          const missing=entries.filter(([path,flags])=>flags.automatic &&
            !discovery.files.some(file=>(file.labels??[file.label]).includes(path)));
          if (missing.length) retries.set(sessionId,window.setTimeout(()=>{void flush(sessionId,missing);},900));
        }
        setFileCandidates((current) => {
          const files = new Map(current.map((file) => [file.source, file]));
          for (const file of discovery.files) {
            const labels = file.labels ?? [file.label];
            const automatic = !isPreviewContextFile(file.source) && entries.some(([path, flags]) => labels.includes(path) && flags.automatic) || Boolean(files.get(file.source)?.automatic);
            const delivered = entries.some(([path, flags]) => labels.includes(path) && flags.delivered) || Boolean(files.get(file.source)?.delivered);
            if (automatic) files.delete(file.source);
            files.set(file.source, { ...file, automatic, delivered });
          }
          return [...files.values()].slice(-10);
        });
        setUnresolved(discovery.unresolved);
      } catch { if (!disposed) setUnresolved(true); }
    };
    const remove = cockpitApi.onPtyData((event) => {
      if (!allowed.has(event.sessionId)) return;
      const text = `${tails.get(event.sessionId) ?? ""}${event.data}`;
      tails.set(event.sessionId, text.slice(-4096));
      if (!/[.:：/\\]/u.test(text) && !event.reportedEdits?.length) return;
      if (text.includes("://")) {
      window.clearTimeout(urlTimers.get(event.sessionId));
      urlTimers.set(event.sessionId, window.setTimeout(() => {
        urlTimers.delete(event.sessionId);
        const urls = previewUrls(tails.get(event.sessionId) ?? "");
        if (urls.length) setCandidates((current) => [...new Set([...urls, ...current])].slice(0, 5));
      }, 300));
      }
      // Most terminal chunks contain no file. Only classify candidates once
      // there is a path; URL detection above remains independent.
      const files=new Set(previewPaths(text,true));
      if (!files.size && !event.reportedEdits?.length) return;
      const deliveries = new Set(previewDeliveredPaths(text));
      const artifacts = new Set(previewArtifactPaths(text,deliveries));
      for (const path of event.reportedEdits ?? []) {
        if (/\.(?:html?|md|txt|csv|tsv|png|jpe?g|gif|webp|svg|pdf|mp4)$/iu.test(path)) files.add(path);
      }
      for (const path of files) {
        const automatic = artifacts.has(path);
        const delivered = deliveries.has(path);
        const key = `${event.sessionId}:${automatic}:${delivered}:${path}`;
        if (Date.now() - (checked.get(key) ?? 0) < 2000) continue;
        checked.set(key, Date.now());
        if (checked.size > 256) checked.delete(checked.keys().next().value!);
        const list = pending.get(event.sessionId) ?? new Map<string, { automatic: boolean; delivered: boolean }>();
        const previous = list.get(path);
        list.set(path, { automatic: automatic || Boolean(previous?.automatic), delivered: delivered || Boolean(previous?.delivered) }); pending.set(event.sessionId, list);
      }
      if (pending.has(event.sessionId) && !timers.has(event.sessionId)) timers.set(event.sessionId, window.setTimeout(() => { void flush(event.sessionId); }, 250));
    });
    return () => {
      disposed = true; remove();
      for (const timer of [...timers.values(), ...urlTimers.values(), ...retries.values()]) window.clearTimeout(timer);
    };
  }, [sessionKey, tabId]);
  useEffect(() => {
    const unseen = (source: string): boolean => !autoAdded.current.has(source) && !targets.some((target) => target.source === source);
    const artifact = [...fileCandidates].reverse().find((file) => file.automatic && unseen(file.source) && (!manualSelection.current || file.delivered));
    const first = targets.length ? !manualSelection.current || artifact?.delivered ? artifact?.source : undefined
      : artifact?.source ?? candidates.find(unseen);
    if (screenFiles || carrying || shared || (locked && selectedId) || (!visible && !autoOpen) || !loaded || !first || chooser || comparison || busy || autoPending.current) return;
    if (first === artifact?.source) for (const file of fileCandidates) if (file.automatic) autoAdded.current.add(file.source);
    autoAdded.current.add(first);
    autoPending.current = true;
    void request({ action: "add", tabId, source: first, siteRoot: first === artifact?.source ? artifact.siteRoot : undefined }, !artifact?.delivered).then((added) => {
      const current = autoOpenRef.current;
      if (added && current.enabled) current.open();
    }).finally(() => { autoPending.current = false; });
  }, [screenFiles, carrying, shared, locked, selectedId, autoOpen, busy, candidates, chooser, comparison, fileCandidates, loaded, request, tabId, targets, visible]);

  useEffect(() => {
    const api = cockpitApi.preview!;
    const surface = surfaceRef.current;
    if (!canPresent || !selectedId || !surface) {
      void api.request({ action: "hide", tabId }); currentIdRef.current = null;
      return;
    }
    let disposed = false;
    const present = (): void => {
      const box = surface.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || box.x < 0 || box.y < 0) return;
      currentIdRef.current = selectedId;
      const frame = previewFrame({
        x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height),
      }, viewport);
      setScale(frame.scale);
      void api.request({ action: "present", tabId, targetId: selectedId, bounds: frame.bounds, viewport }).then((result) => {
        if (result.ok && !disposed && currentIdRef.current === selectedId) {
          setPresented(`${selectedId}:${selectedRevision}`); autoBaselineRef.current(selectedId);
        }
      }).catch(() => undefined);
    };
    const observer = new ResizeObserver(present);
    observer.observe(surface);
    window.addEventListener("resize", present);
    window.addEventListener("scroll", present, true);
    present();
    return () => {
      disposed = true;
      observer.disconnect(); window.removeEventListener("resize", present); window.removeEventListener("scroll", present, true);
      void api.request({ action: "hide", tabId });
    };
  }, [canPresent, selectedId, selectedRevision, tabId, viewport]);

  const add = async (pick: boolean | "site", value = source, siteRoot?: string, printOffice = false): Promise<void> => {
    pinSelection();
    setError(undefined); setBusy(true);
    const ok=await request(pick === "site" ? { action: "pick-site", tabId, sessionId:currentSession } : pick ? { action: "pick", tabId, sessionId:currentSession } : { action: "add", tabId, source: value.trim(), siteRoot, printOffice, officeConfirmed:officeFile(value.trim()) });
    setBusy(false); if (ok) { setScreenFiles(undefined);setChooser(false); setSource(""); }
  };
  const closeTarget = (id: string): void => {
    pinSelection();
    const index = targets.findIndex((target) => target.id === id);
    const removed = targets[index];
    if (removed) {
      autoAdded.current.add(removed.source);
      setRecent(old=>[removed,...old.filter(item=>item.source!==removed.source)].slice(0,8));
      if (selected?.id===id) setLocked(false);
    }
    if (selected?.id === id) setSelection(targets[index + 1]?.id ?? targets[index - 1]?.id ?? null);
    setViewports((current) => { const next = { ...current }; delete next[id]; return next; });
    setBaselines((current) => { const next = { ...current }; delete next[id]; return next; });
    if(lastReview?.id===id) rememberReview(undefined);
    baselineIds.current.delete(id);
    void request({ action: "remove", tabId, targetId: id });
  };
  const capture = async (compare: boolean, automatic = false, annotate = false, check = false): Promise<void> => {
    if (!selected || capturingRef.current || exportingRef.current) return;
    const baseline = baselines[selected.id];
    capturingRef.current = true;
    setCapturing(true); setAutoSaving(automatic); if (!automatic) setError(undefined);
    try {
      const expected = compare && selected.kind === "web" ? previewViewportSchema.safeParse(baseline?.viewport) : undefined;
      const take = () => cockpitApi.preview!.request({ action: "capture", tabId, targetId: selected.id, position: compare ? baseline?.position : undefined, baseline: annotate || check ? undefined : !compare,
        viewport: expected?.success ? expected.data : undefined }).catch(() => undefined);
      let result = await take();
      for (let attempt = 0; automatic && (!result?.ok || !result.capture) && attempt < 2 && currentIdRef.current === selected.id; attempt++) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
        if (currentIdRef.current !== selected.id) break;
        result = await take();
      }
      if (!result?.ok || !result.capture) throw new Error("Capture unavailable");
      const captured = result.capture;
      if(check && lastReview?.id===selected.id){
        const previous=await cockpitApi.preview!.request({action:"read-markup",tabId,targetId:selected.id,path:lastReview.path});
        if(!previous.ok || !previous.markupImage) throw new Error("Markup unavailable");
        if(currentIdRef.current===selected.id) setComparison({name:selected.name,kind:selected.kind,notes:lastReview.notes,
          before:{...lastReview.before,image:previous.markupImage},after:captured});
        return;
      }
      if(annotate){
        if(currentIdRef.current===selected.id && surfaceRef.current) review?.({tabId,target:selected,sessionId:currentSession,capture:captured,
          remember:(path,notes)=>{
            const {width,height,viewport,position,capturedAt,pdf}=captured;
            rememberReview({id:selected.id,path,notes,sheet:selected.sheet,range:selected.range,before:{width,height,viewport,position,capturedAt,pdf}});
          }});
        return;
      }
      if (compare && baseline) {
        const before = result.comparison?.before ?? baseline, after = result.comparison?.after ?? captured;
        setComparison({ name: selected.name, kind: selected.kind, before, after, regions: await compareCaptures(before, after), versions: result.versions,
          page: before.page && after.page ? { tabId, targetId: selected.id, changedElements: after.page.changedElements } : undefined,
          pageUnavailable: ["web", "markdown"].includes(selected.kind) && (!before.page || !after.page) });
      }
      else {
        baselineIds.current.add(selected.id);
        setBaselines(current=>{
          const next={...current,[selected.id]:{...captured,automatic}};
          // Discard only older automatic screenshots. Explicit baselines stay put.
          const previous=Object.keys(next).filter(id=>id!==selected.id && next[id].automatic);
          for(const id of previous.slice(0,-2)) delete next[id];
          return next;
        });
      }
    } catch { if (!automatic) setError(t("比較画像を作れませんでした。プレビューの読み込み後にもう一度お試しください。")); }
    finally { capturingRef.current = false; setCapturing(false); setAutoSaving(false); }
  };
  const compareSizes=async()=>{
    if(!selected || selected.kind!=="web" || !cockpitApi.preview || capturingRef.current || exportingRef.current) return;
    const api=cockpitApi.preview;
    const targetId=selected.id;
    const identity=()=>currentIdRef.current===targetId && surfaceRef.current;
    const show=(size?:PreviewViewport)=>{
      const node=identity();
      if(!node) throw new Error("Preview changed");
      const rect=node.getBoundingClientRect();
      const {bounds}=previewFrame({x:Math.round(rect.x),y:Math.round(rect.y),width:Math.floor(rect.width),height:Math.floor(rect.height)},size);
      return api.request({action:"present",targetId,tabId,bounds,viewport:size});
    };
    const snapshot=async(size:PreviewViewport)=>{
      if(!(await show(size)).ok || !identity()) throw new Error("Preview changed");
      const result=await api.request({action:"capture",tabId,targetId,viewport:size});
      if(!result.ok || !result.capture || !identity() || result.capture.viewport.width!==size.width ||
         result.capture.viewport.height!==size.height) throw new Error("Viewport changed");
      return result.capture;
    };
    capturingRef.current=true;
    setCapturing(true);setError(undefined);
    try{
      const before=await snapshot(previewViewportPresets[0]);
      const after=await snapshot(previewViewportPresets[2]);
      setComparison({name:selected.name,kind:"web",responsive:true,before,after});
    }catch{
      if(identity()) setError(t("比較画像を作れませんでした。プレビューの読み込み後にもう一度お試しください。"));
    }finally{
      if(identity()) await show(viewport).catch(()=>undefined);
      capturingRef.current=false;setCapturing(false);
    }
  };
  const exportPage = async (destination: "clipboard" | "file"): Promise<void> => {
    if (!selected || capturingRef.current || exportingRef.current || !cockpitApi.preview) return;
    const id = selected.id;
    exportingRef.current = true; setExporting(true);
    try {
      const result = await cockpitApi.preview.request({ action: "screenshot", tabId, targetId: id, destination });
      if (result.ok && result.screenshot) {
        setError(undefined);
        setExportNotice(result.screenshot.canceled ? t("PNGの保存をキャンセルしました")
          : destination === "clipboard" ? t("ページ全体をコピーしました") : t("ページ全体をPNGで保存しました"));
      } else if (currentIdRef.current !== id) {
        setExportNotice(t("表示が切り替わったため撮影を中止しました"));
      } else {
        setError(!result.ok && result.error === "too-large" ? t("ページが大きすぎます。表示幅を変更して、もう一度お試しください。")
          : !result.ok && result.error === "busy" ? t("ほかの撮影や開発者ツールを閉じて、もう一度お試しください。")
          : t("ページ全体を撮影できませんでした。表示後にもう一度お試しください。"));
      }
    } catch { setError(t("ページ全体を撮影できませんでした。表示後にもう一度お試しください。")); }
    finally { exportingRef.current = false; setExporting(false); }
  };
  useEffect(() => {
    autoBaselineRef.current = (id) => {
      if (selected?.id === id && ["web", "markdown"].includes(selected.kind) && !baselineIds.current.has(id)) void capture(false, true);
    };
  });

  useEffect(() => { setExportNotice(undefined);setCopyResult(undefined); }, [selection]);
  useEffect(() => {
    if (!exporting && ready && canPresent && visible && selected && !selected.error
      && ["web", "markdown"].includes(selected.kind) && !baselineIds.current.has(selected.id)) autoBaselineRef.current(selected.id);
  }, [exporting, ready, canPresent, visible, selected]);

  if(shared) return null;
  return <div className="preview-panel" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
    onDrop={(event) => {
      event.preventDefault(); event.stopPropagation();
      const file = event.dataTransfer.files[0];
      const value = file ? cockpitApi.getPathForFile(file) : event.dataTransfer.getData("text/plain");
      if (value) void add(false, value);
    }}>
    <div className="preview-target-bar">
      <div aria-label={t("プレビュー対象")} className="preview-target-tabs" ref={stripRef} role="tablist">{targets.map((target, index) => {
        const Icon = icons[target.kind];
        return <div className={`preview-target ${selected?.id === target.id ? "is-selected" : ""}`} key={target.id}>
          <button aria-selected={selected?.id === target.id} onClick={() => { pinSelection(); setSelection(target.id); }} role="tab"
            tabIndex={selected?.id === target.id ? 0 : -1} title={target.source} type="button"
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              pinSelection();
              const next = event.key === "Home" ? targets[0] : event.key === "End" ? targets.at(-1)!
                : targets[(index + (event.key === "ArrowLeft" ? -1 : 1) + targets.length) % targets.length];
              setSelection(next.id);
              requestAnimationFrame(() => stripRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.focus());
            }}><Icon aria-hidden="true" size={13} /><span>{target.name}</span>{target.updated && <span aria-label={t("更新あり")} className="preview-update-dot" />}</button>
          <button aria-label={t("{value0}を閉じる", { value0: target.name })} className="preview-target-close" onClick={() => closeTarget(target.id)} type="button"><X aria-hidden="true" size={12} /></button>
        </div>;
      })}</div>
      <button aria-expanded={chooser} aria-label={t("プレビュー対象を追加")} className="preview-add" onClick={() => {setScreenFiles(undefined);showCatalog(false);setChooser((current) => !current);}} type="button"><Plus aria-hidden="true" size={16} /></button>
    </div>
    {chooser && <div aria-label={t("ファイル・URLを追加")} className={screenFiles?.some(file=>officeFile(file.source))?"preview-chooser office-choice":"preview-chooser"} role="dialog" onKeyDown={(event) => { if (event.key === "Escape") {setScreenFiles(undefined);setChooser(false);} }}>
      <div className="preview-chooser-heading"><strong>{screenFiles?.length===1 && officeFile(screenFiles[0].source)?t("資料の表示方法を選んでください"):screenFiles?screenFiles.length?t("どの資料を開きますか？"):t("この画面にある資料"):catalog?t("成果物一覧"):t("ファイル・URLを追加")}</strong><button aria-label={t("閉じる")} onClick={() => {setScreenFiles(undefined);setChooser(false);}} type="button"><X aria-hidden="true" size={14} /></button></div>
      {error && <div className="preview-native-error" role="alert">{error}</div>}
      {screenFiles && <div className="screen-file-options">
        {!screenFiles.length && <p role="status">{t("開ける資料がありません。ファイルが移動・削除されたか、場所や形式を確認できません。")}</p>}
        {screenFiles.some(file=>file.outsideWorkspace) && <p role="status">{t("作業フォルダ外の資料があります。保存場所を確認してから開いてください。")}</p>}
        {screenFiles.some(file=>officeFile(file.source)) && <p role="status">{busy?t("Officeで資料を確認しています…"):t("PCのMicrosoft Officeで開きます。手直しは別のファイルに保存できます。信頼できる資料を選んでください。")}</p>}
        {screenFiles.map(file=>officeFile(file.source) ? <div className="office-options" key={file.source}>
          <strong>{file.source.split(/[\\/]/u).at(-1)}</strong><small dir="ltr">{file.source}</small>
          <button disabled={busy} type="button" onClick={()=>void add(false,file.source)}>
            {/\.xlsx$/iu.test(file.source)?t("表を開く"):/\.docx$/iu.test(file.source)?t("本文と表を読む"):t("スライドを見る")}
          </button>
          <button disabled={busy} type="button" onClick={()=>void add(false,file.source,undefined,true)}>{t("印刷表示（PDF）")}</button>
        </div> : file.outsideWorkspace ? <button key={file.source} type="button" disabled={busy}
          onClick={()=>void add(false,file.source)}>
          <strong>{file.source.split(/[\\/]/u).at(-1)}</strong>
          <small dir="ltr">{file.source}</small>
          <span>{t("作業フォルダ外のファイルを開く")}</span>
        </button> : <button key={file.source} type="button" disabled={busy} title={file.source}
          onClick={()=>void add(false,file.source,file.siteRoot)}>
          <strong>{file.title || file.source.split(/[\\/]/u).at(-1)}</strong>
          <small>{file.title && !screenFiles.some(other=>other!==file && other.title===file.title)
            ? file.source.split(/[\\/]/u).at(-1) : file.label}</small>
        </button>)}
        <button type="button" disabled={busy} onClick={()=>void add(true)}>{t("ファイルを選ぶ")}</button>
      </div>}
      {!screenFiles && <>
      {catalog && <Artifacts busy={busy} open={(path,root)=>void add(false,path,root)}/>}
      {!catalog && recent.some(item=>!targets.some(target=>target.source===item.source)) && <strong>{t("最近閉じた資料")}</strong>}
      {!catalog && recent.filter(item=>!targets.some(target=>target.source===item.source)).map(item=>
        <button key={item.id} disabled={busy} type="button" title={item.source} onClick={()=>void add(false,item.source,item.siteRoot)}>
          <FileText size={13}/><span>{item.name}</span>
        </button>)}
      {!catalog && availableUrls.map((url) => <button key={url} onClick={() => void add(false, url)} type="button"><Globe aria-hidden="true" size={13} /><span>{url}</span></button>)}
      {!catalog && availableFiles.map((file) => <button key={file.source} onClick={() => void add(false, file.source, file.siteRoot)} title={file.source} type="button"><FileText aria-hidden="true" size={13} /><span>{file.label}</span></button>)}
      <button disabled={busy} onClick={() => void add(true)} type="button"><FolderOpen aria-hidden="true" size={16} /><span>{t("ファイルを選ぶ")}</span></button>
      <button disabled={busy} onClick={() => void add("site")} type="button"><Globe aria-hidden="true" size={16} /><span>{t("サイトのフォルダーを開く")}</span></button>
      <small>{t("index.htmlのあるフォルダーを選ぶと、公開せずにサイト全体を確認できます。")}</small>
      <form onSubmit={(event) => { event.preventDefault(); if (source.trim()) void add(false); }}>
        <label htmlFor={`preview-source-${tabId}`}>{t("localhostのURLまたはファイルパス")}</label>
        <input autoFocus={!catalog} id={`preview-source-${tabId}`} onChange={(event) => setSource(event.target.value)} placeholder="http://localhost:3000" value={source} />
        <button disabled={!source.trim() || busy} type="submit">{t("プレビューを開く")}</button>
      </form>
      {unresolved && <p role="status">{t("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。")}</p>}
      </>}
    </div>}
    {!chooser && error && <div className="preview-native-error" role="alert">{error}<button aria-label={t("閉じる")} onClick={() => setError(undefined)} type="button"><X aria-hidden="true" size={13} /></button></div>}
    {!selected ? <div className="preview-empty"><Globe aria-hidden="true" size={28} /><span className="preview-eyebrow">YOUR WORK, IN VIEW</span>
      <h2>{t("作ったものを、ここで見る。")}</h2><p>{t("HTML・Markdown・テキスト・CSV・画像・PDF・MP4を開けます。")} {t("Windows版OfficeでExcelのセル、Wordの本文や表、PowerPointのスライド下の文字をダブルクリックで直し、コピーを保存できます。")}</p>
      <div className="preview-native-empty-actions"><button disabled={busy} onClick={() => void add(true)} type="button"><FolderOpen aria-hidden="true" size={15} />{t("ファイルを選ぶ")}</button><button onClick={() => {setScreenFiles(undefined);showCatalog(false);setChooser(true);}} type="button"><Globe aria-hidden="true" size={15} />{t("URLを指定")}</button><button disabled={busy} onClick={() => void add("site")} type="button"><Globe aria-hidden="true" size={15} />{t("サイトのフォルダーを開く")}</button></div>
      <small>{t("index.htmlのあるフォルダーを選ぶと、公開せずにサイト全体を確認できます。")}</small>
      {fileCandidates.length > 0 && <div className="preview-detected-files"><strong>{t("CLI出力から見つかったファイル")}</strong>{fileCandidates.map((file) => <button key={file.source} onClick={() => void add(false, file.source, file.siteRoot)} title={file.source} type="button"><FileText aria-hidden="true" size={13} />{file.label}</button>)}</div>}
      {unresolved && <p role="status">{t("場所を特定できない成果物があります。「ファイルを選ぶ」から開いてください。")}</p>}
      <small>{t("最初の成果物は自動表示します。閉じた後は自動で開きません。")}</small></div>
      : <>
        <div className="preview-location"><span>{selected.kind.toUpperCase()}</span><code title={selected.source} aria-live="polite">{copyResult??selected.source}</code>
          <button type="button" disabled={busy||capturing||!!selected.error} aria-pressed={!!selected.detached}
            title={selected.detached?t("元の画面に戻す"):t("別ウィンドウで表示")} aria-label={selected.detached?t("元の画面に戻す"):t("別ウィンドウで表示")}
            onClick={()=>void request({action:"popout",tabId,targetId:selected.id})}><ExternalLink size={13}/></button>
          <button type="button" title={t("パスまたはURLをコピー")} aria-label={t("パスまたはURLをコピー")} onBlur={()=>setCopyResult(undefined)} onMouseLeave={()=>setCopyResult(undefined)} onClick={()=>void cockpitApi.writeClipboardText(selected.source).then(()=>setCopyResult(t("コピーしました")),()=>setCopyResult(t("コピーできませんでした。もう一度お試しください。")))}><Copy size={13}/></button>
          {pin && <button type="button" className="carry-preview" aria-pressed={!!carrying}
            title={carrying?t("タブ間の固定を解除"):t("ほかのタブでも表示")}
            aria-label={carrying?t("タブ間の固定を解除"):t("ほかのタブでも表示")}
            onClick={()=>pin(carrying?undefined:{tabId,target:selected})}>⇄</button>}
          <button type="button" title={t("自動切り替えを止める")} aria-label={t("自動切り替えを止める")} aria-pressed={locked} onClick={()=>setLocked(v=>!v)}><Pin size={13}/></button>
          {selected.kind==="office" && <button className="office-save" disabled={busy||officeSaving||selected.updated||!!selected.error} type="button" onClick={async()=>{
            setOfficeSaving(true);setError(undefined);
            try{
              const result=await cockpitApi.preview!.request({action:"save-office-copy",tabId,targetId:selected.id});
              if(!result.ok)setError(result.error==="office-busy" ? t("変換中か、PowerPointが起動中です。しばらく待つか、PowerPointで作業を終えてからお試しください。") :
                result.error==="office-blocked" ? t("この資料は変換できません。保護されたファイル、外部参照、マクロ、50MBを超える資料などはOfficeで確認してください。") :
                t("コピーを保存できません。変更を反映し、原本の更新と保存先の重複を確認してください。"));
              else if(result.officeSaved)setCopyResult(t("保存しました")+" · "+result.officeSaved);
            }catch{setError(t("コピーを保存できません。変更を反映し、原本の更新と保存先の重複を確認してください。"))}
            finally{setOfficeSaving(false)}
          }}>{officeSaving?t("Officeで資料を確認しています…"):t("編集したコピーを保存")}</button>}
          {officeFile(selected.source) && <button disabled={busy} type="button" onClick={()=>void add(false,selected.source,undefined,selected.kind==="office")}>{selected.kind==="office"?t("印刷表示（PDF）"):t("この画面で開く")}</button>}
          {officeFile(selected.source) && <button type="button" title={t("原本を既定のアプリで開く")} onClick={()=>void request({action:"open-office",tabId,targetId:selected.id})}>{t("原本を開く")}</button>}
          {!localPreviewUrl(selected.source) && <button type="button" title={t("フォルダーで表示")} aria-label={t("フォルダーで表示")} onClick={()=>void request({action:"reveal",tabId,targetId:selected.id})}><FolderOpen size={13}/></button>}
          {["web","markdown","pdf"].includes(selected.kind) && <button type="button" title={t("資料内を検索")} aria-label={t("資料内を検索")} aria-pressed={finding===selected.id} onClick={()=>setFinding(finding===selected.id?undefined:selected.id)}><Search size={13}/></button>}
          <button aria-label={t("再読み込み")} onClick={() => void request({ action: "refresh", tabId, targetId: selected.id })} type="button"><RefreshCw aria-hidden="true" size={13} /></button>
          {localPreviewUrl(selected.source) && <button aria-label={t("外部ブラウザで開く")} onClick={() => void cockpitApi.openExternalWebLink(selected.source)} type="button"><ExternalLink aria-hidden="true" size={13} /></button>}
        </div>
        {!!selected.sheets?.length && <div className="preview-comparison-actions">
          <label>{t("シート")} <select aria-label={t("シート")} value={selected.sheet??""} disabled={busy||capturing}
            onChange={e=>void changeSheet(e.target.value)}>
            <option value="">{t("ブック全体")}</option>
            {selected.sheets.map(name=><option key={name} value={name}>{name}</option>)}
          </select></label>
          {selected.sheet && <>
            <input aria-label={t("セル範囲")} title={t("セル範囲（100セルまで）")} placeholder="D15:D28" maxLength={21} value={range}
              onChange={e=>editRange(e.target.value.trim().toUpperCase())} disabled={busy}/>
            <button type="button" disabled={busy||capturing||!validExcelRange(range)} onClick={()=>void changeSheet(selected.sheet!,range)}>{t("範囲を表示")}</button>
            {selected.range && <button type="button" disabled={busy||capturing} onClick={()=>void changeSheet(selected.sheet!)}>{t("シート全体")}</button>}
          </>}
          <span role="status">{busy?t("Officeで資料を確認しています…"):!selected.sheet?t("シートを選ぶとPDFを作り直します。"):t("セル範囲（100セルまで）")}</span>
          {selected.range && <details className="excel-formulas">
            <summary>{selected.range} · {t("数式")} ({selected.formulas?.length??0})</summary>
            {selected.formulas?.map(line=><code key={line}>{line}</code>)}
            {!selected.formulas?.length && <small>{t("この範囲に数式はありません。")}</small>}
          </details>}
        </div>}
        {canPresent && finding===selected.id && <FindBar key={selected.id} tabId={tabId} targetId={selected.id} close={()=>setFinding(undefined)}/>}
        {selected.kind === "web" && <ResponsivePreviewControls onChange={(value) => setViewports((current) => {
          const next = { ...current }; if (value) next[selected.id] = value; else delete next[selected.id]; return next;
        })} scale={scale} value={viewport} />}
        {selected.kind !== "video" && <div className="preview-comparison-actions">
          {lastReview?.id===selected.id && lastReview.sheet===selected.sheet && lastReview.range===selected.range &&
            <button type="button" disabled={!ready || !canPresent || capturing || exporting || !!selected.error} onClick={()=>void capture(false,false,false,true)}>{t("指摘と見比べる")}</button>}
          {review && <button type="button" data-testid="review-open" disabled={!ready || !canPresent || capturing || exporting || !!selected.error || selected.updated} onClick={()=>void capture(false,false,true)}>{t("赤入れ・修正依頼")}</button>}
          <button disabled={!ready || !canPresent || capturing || exporting || Boolean(selected.error)} onClick={() => void capture(false)} type="button">{t("基準を保存")}</button>
          <button disabled={!ready || !canPresent || capturing || exporting || !baselines[selected.id] || Boolean(selected.error)} onClick={() => void capture(true)} type="button">{t("変更を比較")}</button>
          {pin && selected.kind==="web" && <button type="button" disabled={!ready || !canPresent || capturing || exporting || !!selected.error}
            onClick={()=>void compareSizes()}>{t("PCとスマホを比較")}</button>}
          <span role="status">{capturing ? autoSaving ? t("比較の基準を自動保存中…") : t("比較画像を準備中…") : baselines[selected.id]?.automatic ? t("基準を自動保存しました") : baselines[selected.id] ? t("基準を保存しました") : t("修正前の見た目を残して、変更後と比べる")}</span>
        </div>}
        {["web", "markdown"].includes(selected.kind) && <div aria-busy={exporting} className="preview-comparison-actions">
          <button data-testid="preview-screenshot-copy" disabled={!ready || !canPresent || capturing || exporting || Boolean(selected.error)}
            onClick={() => void exportPage("clipboard")} title={t("撮影してクリップボードにコピーします")} type="button"><Camera aria-hidden="true" size={13} />{t("ページ全体を撮影")}</button>
          <button data-testid="preview-screenshot-save" disabled={!ready || !canPresent || capturing || exporting || Boolean(selected.error)}
            onClick={() => void exportPage("file")} type="button"><Download aria-hidden="true" size={13} />{t("PNGを保存")}</button>
          <span role="status" title={exportNotice}>{exporting ? t("ページ全体を撮影中…") : exportNotice ?? t("1クリックでクリップボードにコピーできます")}</span>
        </div>}
        {selected.updated && ["pdf", "video","office"].includes(selected.kind) && <div className="preview-update-banner" role="status"><span>{t("新しい版ができました")}</span><button onClick={() => void request({ action: "refresh", tabId, targetId: selected.id })} type="button"><RefreshCw aria-hidden="true" size={12} />{t("新しい版を表示")}</button></div>}
        {selected.error && <div className="preview-native-error" role="status">{t("接続先やファイルを確認して、再読み込みしてください。")}</div>}
        <div className={`preview-native-surface${viewport ? " is-responsive" : ""}`} data-testid="preview-surface" ref={surfaceRef}>{chooser?null:selected.detached?<button type="button" onClick={()=>void request({action:"popout",tabId,targetId:selected.id})}>{t("元の画面に戻す")}</button>:busy ? t("読み込み中…") : selected.error ? t("再読み込みで表示をやり直せます。") : t("プレビューを読み込んでいます…")}</div>
        <footer className="preview-footer"><span>{selected.kind==="office"?t("手直しはコピーに保存します"):officeFile(selected.source) ? (/\.xlsx$/iu.test(selected.source)?t("Excelの印刷範囲をPDFで表示中"):t("Officeの印刷イメージを表示中")) : ["pdf", "video","office"].includes(selected.kind) ? t("新しい版は、自分のタイミングで表示") : t("保存すると表示も更新")}</span><span>{targets.length} / 20</span></footer>
      </>}
    {comparison && visible && <VisualComparison data={comparison} onClose={() => setComparison(undefined)} />}
  </div>;
}

function FindBar({tabId,targetId,close}:{tabId:string;targetId:string;close:()=>void}) {
  const [text,setText]=useState("");
  const find=useCallback((text:string,forward=true)=>{
    void cockpitApi.preview!.request({action:"find",tabId,targetId,text,forward}).catch(()=>undefined);
  },[tabId,targetId]);
  useEffect(()=>()=>find(""),[find]);
  return <div className="preview-location" onKeyDown={e=>{if (e.key==="Escape" && !e.nativeEvent.isComposing) close();}}>
    <input autoFocus maxLength={256} aria-label={t("資料内を検索")} placeholder={t("資料内を検索")} value={text}
      onChange={e=>{setText(e.target.value); if(!e.target.value) find("");}}
      onKeyDown={e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing){e.preventDefault();find(text,!e.shiftKey);}}}/>
    <button type="button" aria-label={t("前の一致")} onClick={()=>find(text,false)}>↑</button>
    <button type="button" aria-label={t("次の一致")} onClick={()=>find(text)}>↓</button>
    <button type="button" aria-label={t("閉じる")} onClick={close}><X size={13}/></button>
  </div>;
}

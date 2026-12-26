import { z } from "zod";

export function validExcelRange(value:string):boolean {
  if(!/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/u.test(value)) return false;
  const [a,b=a]=value.split(":").map(address=>{
    const letters=address.replace(/\d/gu,"");
    return {column:[...letters].reduce((v,c)=>v*26+c.charCodeAt(0)-64,0),row:Number(address.slice(letters.length))};
  });
  return a.column<=b.column && a.row<=b.row && b.row<=1048576 && b.column<=16384 &&
    (b.column-a.column+1)*(b.row-a.row+1)<=100;
}
export const officeFile = (source: string): boolean => !source.includes("://") && /\.(?:docx|xlsx|pptx)$/iu.test(source);
export const previewId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/u);
export const previewKinds = ["web", "markdown", "image", "pdf", "video", "office"] as const;
export type PreviewKind = (typeof previewKinds)[number];
export function localPreviewUrl(input: string): string | null {
  try {
    const url = new globalThis.URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

const bounds = z.object({ x: z.number().int().min(0).max(20000), y: z.number().int().min(0).max(20000), width: z.number().int().min(1).max(20000), height: z.number().int().min(1).max(20000) });
const capturePosition = z.object({ x: z.number().int().min(0).max(10000000), y: z.number().int().min(0).max(10000000) });
export const previewCaptureMetricsSchema = z.object({
  viewport: z.object({ width: z.number().int().min(1).max(20000), height: z.number().int().min(1).max(20000) }),
  position: capturePosition,
});
export const previewPdfMetricsSchema = z.object({
  toolbarBottom: z.number().min(0).max(20000),
  ready: z.boolean().optional(),
  page: z.number().int().min(1).max(100000).optional(),
  zoom: z.number().min(0.01).max(100).optional(),
});
export const previewViewportSchema = z.object({ width: z.number().int().min(240).max(3840), height: z.number().int().min(240).max(3840) });
export type PreviewViewport = z.infer<typeof previewViewportSchema>;
export const previewViewportsSchema = z.record(previewId, previewViewportSchema).refine((value) => Object.keys(value).length <= 20);
export const previewViewportPresets = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "phone", width: 390, height: 844 },
] as const;

// The document keeps its CSS viewport size; only its presentation is scaled.
export function previewFrame(box: z.infer<typeof bounds>, viewport?: PreviewViewport): { bounds: z.infer<typeof bounds>; scale: number } {
  if (!viewport) return { bounds: box, scale: 1 };
  const scale = Math.min(1, Math.max(1, box.width - 24) / viewport.width, Math.max(1, box.height - 24) / viewport.height);
  const width = Math.max(1, Math.floor(viewport.width * scale)); const height = Math.max(1, Math.floor(viewport.height * scale));
  return { bounds: { x: Math.round(box.x + (box.width - width) / 2), y: Math.round(box.y + (box.height - height) / 2), width, height }, scale };
}
export const previewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), tabId: previewId }),
  z.object({ action: z.literal("pick"), tabId: previewId, sessionId: previewId.optional() }),
  z.object({ action: z.literal("pick-site"), tabId: previewId, sessionId: previewId.optional() }),
  z.object({ action: z.literal("add"), printOffice:z.boolean().optional(), officeConfirmed: z.boolean().optional(), tabId: previewId, source: z.string().min(1).max(2048), siteRoot: z.string().min(1).max(2048).optional() }),
  z.object({ action: z.literal("remove"), tabId: previewId, targetId: previewId }),
  z.object({ action: z.literal("popout"), tabId: previewId, targetId: previewId }).strict(),
  z.object({ action: z.literal("save-office-copy"), tabId: previewId, targetId: previewId }).strict(),
  z.object({ action: z.literal("open-office"), tabId: previewId, targetId: previewId }).strict(),
  z.object({ action: z.literal("read-markup"), tabId: previewId, targetId: previewId, path:z.string().max(2048) }).strict(),
  z.object({ action: z.literal("sheet"), tabId: previewId, targetId: previewId, sheet:z.string().max(31), range:z.string().max(21).refine(validExcelRange).optional() }).strict(),
  z.object({ action: z.literal("markup"), tabId: previewId, targetId: previewId, revision: z.number().int().nonnegative(),
    image: z.string().max(16*1024*1024).startsWith("data:image/png;base64,") }).strict(),
  z.object({ action: z.literal("reveal"), tabId: previewId, targetId: previewId }).strict(),
  z.object({ action: z.literal("find"), tabId: previewId, targetId: previewId, text: z.string().max(256), forward: z.boolean() }).strict(),
  z.object({ action: z.literal("refresh"), tabId: previewId, targetId: previewId }),
  z.object({ action: z.literal("capture"), tabId: previewId, targetId: previewId, position: capturePosition.optional(), baseline: z.boolean().optional(), viewport: previewViewportSchema.optional() }),
  z.object({ action: z.literal("screenshot"), tabId: previewId, targetId: previewId, destination: z.enum(["clipboard", "file"]) }).strict(),
  z.object({ action: z.literal("review-pages"), tabId: previewId, targetId: previewId, before: bounds, after: bounds, highlight: z.boolean() }),
  z.object({ action: z.literal("hide-review"), tabId: previewId, targetId: previewId }),
  z.object({ action: z.literal("history"), tabId: previewId, targetId: previewId }),
  z.object({ action: z.literal("compare-versions"), tabId: previewId, targetId: previewId, beforeId: previewId, afterId: previewId }),
  z.object({ action: z.literal("discover"), tabId: previewId, sessionId: previewId, manual: z.boolean().optional(), attachments:z.array(z.string().min(1).max(255)).max(12).optional(), paths: z.array(z.string().min(1).max(2048)).min(1).max(12) }),
  z.object({ action: z.literal("present"), tabId: previewId, targetId: previewId, bounds, viewport: previewViewportSchema.optional() }),
  z.object({ action: z.literal("hide"), tabId: previewId }),
  z.object({ action: z.literal("clear"), tabId: previewId }),
]);
export type PreviewRequest = z.infer<typeof previewRequestSchema>;
export interface PreviewTarget {
  detached?: boolean;
  id: string;
  kind: PreviewKind;
  sheets?: string[];
  range?: string;
  formulas?: string[];
  sheet?: string;
  name: string;
  source: string;
  siteRoot?: string;
  revision: number;
  updated: boolean;
  error?: "missing" | "loading" | "unsupported";
}
export interface PreviewSnapshot { tabId: string; targets: PreviewTarget[]; focusId?: string; requestedOpen?: boolean }
export interface PreviewCapture {
  image: string;
  width: number;
  height: number;
  viewport: { width: number; height: number };
  position: { x: number; y: number };
  capturedAt: number;
  page?: { changedElements: number; versionId?: string };
  pdf?: { page?: number; zoom?: number; ignoredTop: number };
}
export interface PreviewFileCandidate { source: string; label: string; labels?: string[]; kind: PreviewKind; outsideWorkspace?: true; siteRoot?: string }
export interface PreviewVersion { id: string; sequence: number; capturedAt: number }
export interface PreviewVersionComparison { before: PreviewCapture; after: PreviewCapture; changedElements: number }
export type PreviewResult = { ok: true; value: PreviewSnapshot; officeSaved?:string; markupPath?: string; markupImage?: string; capture?: PreviewCapture; versions?: PreviewVersion[]; comparison?: PreviewVersionComparison; screenshot?: { width: number; height: number; destination: "clipboard" | "file"; canceled?: boolean }; discovery?: { files: PreviewFileCandidate[]; unresolved: boolean } } | { ok: false; error: "invalid" | "unsupported" | "missing" | "failed" | "busy" | "too-large" | "office-busy" | "office-blocked" | "office-unavailable" | "office-failed" };
export interface PreviewApi {
  request: (request: PreviewRequest) => Promise<PreviewResult>;
  onChanged: (listener: (snapshot: PreviewSnapshot) => void) => () => void;
}

export const previewSavedSchema = z.array(z.object({
  tabId: previewId,
  targets: z.array(z.object({ id: previewId, source: z.string().min(1).max(2048), siteRoot: z.string().min(1).max(2048).optional() })).max(20),
})).max(32);

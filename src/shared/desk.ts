import { getCliKind } from "./cli-launch";
import type { SessionState } from "./types";

export const ai = (s: Pick<SessionState, "command">) => ["claude","codex"].includes(getCliKind(s.command) ?? "");
export const live = (s: SessionState) => s.status !== "exited" && s.status !== "error";
export const badge = (id: string) => id.slice(-5).toUpperCase();
export const destination = (s: SessionState) => [s.id, s.startedAt, s.conversation?.id ?? "", s.cwd, s.title].join("\0");
export const sameFolder = (a: string,b: string,windows: boolean) => {
  const normalize = (v: string) => windows ? v.replaceAll("\\","/").replace(/\/+$/u,"").toLowerCase() : v;
  return normalize(a) === normalize(b);
};
export function shortTitle(text: string) {
  return Array.from(text.trim().split(/\r?\n/u)[0].replace(/\s+/gu," ")).slice(0,28).join("").trimEnd();
}
export interface DeskReport {
  tools?:{name:string;found:boolean}[];
  chrome?: boolean;
  host?: boolean;
  processes?: {id:string; mb:number; cpu?:number; count:number}[];
  changes?: string[];
  diff?: string;
  root?: string;
}

/** Only allow explicit numeric counters and availability flags in support copies. */
export function supportSummary(report:DeskReport, version:string, platform:string):string {
  const items=report.processes??[];
  return JSON.stringify({
    app:"CLI Cockpit",version,platform,
    chromeRunning:report.chrome??null,hostRunning:report.host??null,
    terminals:items.length,
    childProcessesAndTerminals:items.reduce((n,p)=>n+p.count,0),
    terminalMiB:items.reduce((n,p)=>n+p.mb,0)
  },null,2);
}

/** Untrusted hints only. Never use these names as filesystem paths or git arguments. */
export function reportedEdits(text:string):string[] {
  const paths=new Set<string>();
  for (const line of text.split(/[\r\n]/u)) {
    const match=/^\s*[•●]\s*(?:(?:Edited|Added|Deleted)\s+(.{1,300}?)\s+\(\+\d+\s+-\d+\)|(?:Write|Update|Edit)\(([^()]{1,300})\))\s*$/u.exec(line);
    const path=(match?.[1] ?? match?.[2])?.trim().replaceAll("\\","/").replace(/^\.\//u,"");
    if (!path || /[\p{Cc}\p{Cf}<>|?*]/u.test(path) || path.split("/").includes("..")) continue;
    if (path.startsWith("/") || /^[a-z]:/iu.test(path) || !/\.[a-z0-9_-]{1,15}$/iu.test(path)) continue;
    paths.add(path);
    if (paths.size===32) break;
  }
  return [...paths];
}

export function intersectEdits(files:string[], others:string[], windows:boolean) {
  return files.filter(file=>others.some(other=>sameFolder(file,other,windows)));
}

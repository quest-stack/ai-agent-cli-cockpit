import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { DeskReport } from "../shared/desk";

const run = promisify(execFile);
interface Sample { id:number; parent:number; time:number; memory:number; start:number; name:string }
const options = { windowsHide:true, timeout:8000, maxBuffer:2_000_000, encoding:"utf8" as const };
const script = [
  "$ErrorActionPreference='Stop'",
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,CreationDate,Name | ForEach-Object {",
  "[pscustomobject]@{id=$_.ProcessId;parent=$_.ParentProcessId;time=([double]$_.KernelModeTime+[double]$_.UserModeTime)/10000;memory=[double]$_.WorkingSetSize;start=$_.CreationDate.Ticks;name=if($_.Name -in 'chrome.exe','chrome-native-host.exe'){$_.Name}else{''}}",
  "} | ConvertTo-Json -Compress",
].join("\n");

export function descendants(samples: Sample[], pid:number) {
  const lookup = new Map(samples.map(p => [p.id,p]));
  return samples.filter(p => {
    let at: Sample | undefined = p;
    for (let i=0; i<64 && at; i++) {
      if (at.id === pid) return true;
      const parent: Sample | undefined = lookup.get(at.parent);
      if (!parent || parent.start > at.start || parent.id === at.id) return false;
      at = parent;
    }
    return false;
  });
}
let previous = new Map<number,Sample>();
let last = 0;
let pending: Promise<Sample[]> | undefined;
async function snapshot() {
  const exe = join(process.env.SystemRoot ?? "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
  const {stdout} = await run(exe,["-NoProfile","-NonInteractive","-Command",script],options);
  return JSON.parse(stdout) as Sample[];
}
export async function inspectProcesses(roots:{id:string; pids:number[]}[]):Promise<DeskReport> {
  if (process.platform !== "win32") return {};
  pending ??= snapshot().finally(()=>{pending=undefined;});
  const samples = await pending;
  const now = Date.now();
  const result = roots.flatMap(({id,pids})=>{
    const group = [...new Set(pids.flatMap(pid=>descendants(samples,pid)))];
    if (!group.length) return [];
    let delta = 0;
    let matched = false;
    for (const p of group) {
      const before = previous.get(p.id);
      if (before && before.start === p.start) {
        delta += Math.max(0,p.time-before.time);
        matched = true;
      }
    }
    return [{ id, count:group.length, mb:Math.round(group.reduce((sum,p)=>sum+p.memory,0)/1048576),
      cpu:matched && now-last>=500 ? Math.min(100,Math.round(1000*delta/(now-last)/availableParallelism())/10) : undefined }];
  });
  previous = new Map(samples.map(p=>[p.id,p]));
  last=now;
  return { processes:result, chrome:samples.some(p=>p.name==="chrome.exe"),host:samples.some(p=>p.name==="chrome-native-host.exe") };
}

// Only the main process selects a running pane's cwd. No caller-supplied git arguments.
export async function inspectChanges(cwd:string, patch:boolean):Promise<DeskReport> {
  const git = async (...args:string[]) => (await run("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.quotePath=false",...args],
    {...options,cwd,env:{...process.env,GIT_TERMINAL_PROMPT:"0",GIT_PAGER:"cat"}})).stdout;
  const root = (await git("rev-parse","--show-toplevel")).trim();
  const raw = await git("status","--porcelain=v1","-z","--no-renames","--untracked-files=normal","--ignore-submodules=all");
  const changes = raw.split("\0").filter(Boolean).slice(0,201);
  if (!patch) return {root,changes};
  const args = ["diff","--no-color","--no-ext-diff","--no-textconv","--ignore-submodules=all"];
  const diff = [(await git(...args,"--cached")),(await git(...args))].join("\n").trim();
  return {root,changes,diff:diff.slice(0,80000)};
}

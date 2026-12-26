import { z } from "zod";
import { getCliKind } from "./cli-launch";
import { collectPanes } from "./layout";
import { persistedSessionSchema,tabStateSchema } from "./schema";
import type { PersistedSession, TabState } from "./types";

export const palette = ["#ffc162","#64c9ff","#65dfb3","#c7a0ff","#ff939b","#cbd3df"] as const;
export const marks = ["","◆","●","▲","★","■","✦"] as const;
export type Identity = {color?:number; mark?:typeof marks[number]; pinned?:boolean; note?:string};
export interface Workset {name:string; tabs:TabState[]; sessions:PersistedSession[]; active:string}

export const worksetSchema = z.object({
  name:z.string().min(1).max(48),
  tabs:z.array(tabStateSchema).min(1).max(32),
  sessions:z.array(persistedSessionSchema).min(1).max(64),
  active:z.string(),
}).refine(set=>{
  const ids=set.sessions.map(s=>s.id);
  const assigned=set.tabs.flatMap(tab=>collectPanes(tab.root).flatMap(p=>p.sessionId?[p.sessionId]:[]));
  return new Set(set.tabs.map(tab=>tab.id)).size===set.tabs.length &&
    set.tabs.every(tab=>collectPanes(tab.root).some(p=>p.id===tab.activePaneId)) &&
    assigned.length===ids.length && new Set(assigned).size===ids.length &&
    new Set(ids).size===ids.length && ids.every(id=>assigned.includes(id)) &&
    set.sessions.every(s=>getCliKind(s.command) && (!s.conversation || s.conversation.cli===getCliKind(s.command)));
});

export function captureSet(name:string,tabs:TabState[],sessions:PersistedSession[],active:string) {
  const occupied=tabs.filter(tab=>collectPanes(tab.root).some(p=>p.sessionId));
  const ids=new Set(occupied.flatMap(tab=>collectPanes(tab.root).map(p=>p.sessionId)));
  return worksetSchema.safeParse({name:name.trim(),tabs:occupied,active,
    sessions:sessions.filter(s=>ids.has(s.id)).map(s=>({...s,shouldRestore:false}))});
}

// Add missing tabs only. Never replace running panes or attach another writer
// to a conversation that is already open in another tab.
export function planSet(set:Workset,tabs:TabState[],sessions:PersistedSession[]) {
  const idMap=new Map(sessions.map(s=>[s.id,s]));
  const map = new Map(set.sessions.map(s=>[s.id,s]));
  const conversations=new Set(sessions.flatMap(s=>s.conversation?[s.conversation.cli+":"+s.conversation.id]:[]));
  const added:TabState[]=[];
  const items:PersistedSession[]=[];
  let skipped=0;
  for (const tab of set.tabs) {
    const members=collectPanes(tab.root).flatMap(p=>p.sessionId?[map.get(p.sessionId)!]:[]);
    if (tabs.some(t=>t.id===tab.id) || members.some(s=>idMap.has(s.id) || (s.conversation && conversations.has(s.conversation.cli+":"+s.conversation.id)))) {
      skipped++; continue;
    }
    for (const s of members) if (s.conversation) conversations.add(s.conversation.cli+":"+s.conversation.id);
    added.push(tab); items.push(...members);
  }
  if (tabs.length+added.length>32 || sessions.length+items.length>64) return undefined;
  const active=added.find(tab=>tab.id===set.active)?.id ?? added[0]?.id;
  return {added,items,active,skipped};
}

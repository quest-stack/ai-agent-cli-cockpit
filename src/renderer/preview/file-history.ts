import { z } from "zod";
import { previewKinds } from "../../shared/preview";
import type { PreviewTarget } from "../../shared/preview";

const key="cockpit.preview.visits.v1";
const location=z.string().min(1).max(2048);
const history=z.array(z.object({
  title:z.string().max(256), at:z.number().int().positive(), source:location,
  kind:z.enum(previewKinds), siteRoot:location.optional()
})).max(60);
type Visit=z.infer<typeof history>[number];

// Presence of the list is the opt-in. Store locations only, never URLs or document data.
export function visits():Visit[]|undefined{
  try{
    const value=window.localStorage.getItem(key);
    if(value===null) return;
    const result=history.safeParse(JSON.parse(value));
    return result.success?result.data:[];
  }catch{return;}
}
export function enableHistory(enabled:boolean){
  if(enabled) window.localStorage.setItem(key,"[]");
  else window.localStorage.removeItem(key);
}
export function rememberVisit(title:string,target:PreviewTarget){
  if(target.source.includes("://") || target.error) return;
  const previous=visits();
  if(!previous) return;
  const {source,kind,siteRoot}=target;
  const item={title:title.slice(0,256),at:Date.now(),source,kind,siteRoot};
  const next=[item,...previous.filter(old=>old.source!==source || old.title!==item.title)].slice(0,60);
  try{window.localStorage.setItem(key,JSON.stringify(next));}catch{/* Storage may be full. */}
}

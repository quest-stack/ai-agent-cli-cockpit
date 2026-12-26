import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { providerConversationIdSchema } from "../shared/provider-conversation";

const MAX_TAIL = 16 * 1024 * 1024;
const MAX_ROW = 128 * 1024;
const marker = Buffer.from('"attachments"');

// Resolve the local original only. Never send transcript text or thumbnail data
// to the renderer. Caller supplies the conversation ID from the main process.
export async function attachmentPaths(cwd:string, id:string, names:string[], projects=join(homedir(),".claude","projects")){
  const matches=new Map<string,Set<string>>();
  // Claude can display only the last few components of the attachment path.
  const key=(value:string)=>{
    const normalized=value.replaceAll("\\","/");
    return process.platform==="win32" ? normalized.toLowerCase() : normalized;
  };
  const wanted=new Map<string,string>();
  for(const name of names){
    if(name.length>255 || !/\.(png|jpe?g|webp|gif)$/iu.test(name) ||
      /:|\p{Cc}|[\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      name.split(/[\\/]/u).some(part=>!part || part.startsWith(".") || part==="~")) continue;
    wanted.set(name,"/"+key(name));
  }
  if(!wanted.size || !providerConversationIdSchema.safeParse(id).success || !isAbsolute(cwd)) return matches;
  const file=join(projects,cwd.replace(/[^a-z0-9]/giu,"-"),id+".jsonl");
  try {
    if(relative(file,await realpath(file))!=="") return matches;
    const handle=await open(file,"r");
    try {
      const info=await handle.stat();
      if(!info.isFile()) return matches;
      const length=Math.min(info.size,MAX_TAIL);
      const data=Buffer.alloc(length);
      const {bytesRead}=await handle.read(data,0,length,info.size-length);
      let end=bytesRead;
      for(let n=0;n<128 && end>0;n++){
        const hit=data.lastIndexOf(marker,end-1);
        if(hit<0) break;
        const start=data.lastIndexOf(10,hit)+1;
        const newline=data.indexOf(10,hit);
        const stop=newline<0 ? bytesRead : newline;
        end=start;
        if((!start && length<info.size) || stop-start>MAX_ROW) continue;
        try {
          const row=JSON.parse(data.toString("utf8",start,stop));
          if(row.type!=="user" || row.sessionId!==id || !Array.isArray(row.toolUseResult?.attachments)) continue;
          for(const item of row.toolUseResult.attachments.slice(0,64)){
            const path=item?.path;
            if(item?.isImage!==true || item.pathValidated!==true || typeof path!=="string" ||
              path.length>2048 || !isAbsolute(path) || /^(?:\\\\|\/\/)|\p{Cc}/u.test(path)) continue;
            const source=key(path);
            for(const [name,suffix] of wanted){
              if(!source.endsWith(suffix)) continue;
              const set=matches.get(name)??new Set<string>();
              if(set.size<12) set.add(path);
              matches.set(name,set);
            }
          }
        } catch { /* Incomplete records during streaming are ignored. */ }
      }
    } finally { await handle.close(); }
  } catch { /* Missing or rotated history: use normal discovery. */ }
  return matches;
}

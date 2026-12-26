import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createDefaultWorkspace } from "../../src/electron/defaults";
import { PtyManager } from "../../src/electron/pty-manager";
import { descendants } from "../../src/electron/desk-report";
import { SessionStore } from "../../src/electron/session-store";
import { supportSummary, badge, destination, intersectEdits, reportedEdits, sameFolder, shortTitle } from "../../src/shared/desk";

test("identities separate same-title tabs and session restarts",()=>{
  const a={id:"session-01234",title:"同じ",projectName:"案件",command:"codex",cwd:"C:/X",startedAt:1,shouldRestore:true,status:"idle" as const};
  assert.equal(badge(a.id),"01234");
  assert.notEqual(destination(a),destination({...a,id:"session-56789"}));
  assert.notEqual(destination(a),destination({...a,startedAt:2}));
  assert.equal(sameFolder(a.cwd,"c:\\x\\",true),true);
  assert.equal(sameFolder("/X","/x",false),false);
  assert.equal(shortTitle("  第一行\n第二行"),"第一行");
  assert.equal(shortTitle("あ".repeat(27)+" 後半"),"あ".repeat(27));
});

test("process attribution excludes a sibling and reused PID",()=>{
  const samples=[[1,0,12],[2,1,13],[3,2,14],[4,1,13],[5,2,5]].map(([id,parent,start])=>({id,parent,start,time:1,memory:100,name:""}));
  assert.deepEqual(descendants(samples,2).map(p=>p.id),[2,3]);
});

test("the first save is recoverable even before a second application start",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"desk-checkpoint-"));
  const store=new SessionStore(dir);
  const ws=createDefaultWorkspace();
  ws.settings.remoteLaunchEnabled=true;
  ws.sessions=[{command:"codex",id:"session-checkpoint",cwd:dir,title:"確認",projectName:"案件",shouldRestore:true}];
  await store.save(ws);
  await writeFile(join(dir,"session.json"),"{");
  const fresh=new SessionStore(dir);
  const restored=await fresh.load();
  assert.equal(fresh.recovered,true);
  assert.equal(restored.sessions[0].title,"確認");
  assert.equal(restored.sessions[0].shouldRestore,false);
  assert.equal(restored.settings.remoteLaunchEnabled,false);
});

test("startup preserves a known-good backup without executing saved commands on recovery",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"desk-store-"));
  try {
    const store=new SessionStore(dir);
    const ws=createDefaultWorkspace();
    ws.settings.remoteLaunchEnabled=true;
    ws.sessions=[{command:"codex",id:"session-a",cwd:dir,title:"企画",projectName:"案件",shouldRestore:true}];
    await store.save(ws);
    await store.load("1");
    assert.equal(store.recovered,false);
    assert.ok((await readFile(join(dir,"session.json.before-update"),"utf8")).includes("企画"));
    await writeFile(join(dir,"session.json"),"{");
    const recovered=await store.load("2");
    assert.equal(store.recovered,true);
    assert.equal(recovered.settings.remoteLaunchEnabled,false);
    assert.equal(recovered.sessions[0].title,"企画");
    assert.equal(recovered.sessions[0].shouldRestore,false);
    await writeFile(join(dir,"session.json.previous"),"{");
    const backup=await store.load("3");
    assert.equal(backup.sessions[0].title,"企画");
    assert.equal(backup.sessions[0].shouldRestore,false);
    await store.beginRun();
    assert.equal(await readFile(join(dir,"session.json.running"),"utf8"),String(process.pid));
    await store.endRun();
    await assert.rejects(readFile(join(dir,"session.json.running")), {code:"ENOENT"});
  } finally {await rm(dir,{recursive:true,force:true});}
});

test("only bounded relative CLI edit notices are compared",()=>{
  assert.deepEqual(reportedEdits("• Edited src/Pages.ts (+3 -1)\n● Update(src/Pages.ts)\n● Write(../out.ts)\n● Edit(C:\\x.ts)\nchat about test.ts"),["src/Pages.ts"]);
  assert.deepEqual(intersectEdits(["src/Pages.ts"],["src\\pages.ts"],true),["src/Pages.ts"]);
  assert.deepEqual(intersectEdits(["src/Pages.ts"],["src/pages.ts"],false),[]);
});

test("support copies exclude paths, IDs and diffs",()=>{
  const summary=supportSummary({chrome:true,root:"private",diff:"private",changes:["private"],processes:[
    {id:"private",count:2,mb:50},{id:"private",count:3,mb:20}
  ]},"1","win32");
  assert.ok(!summary.includes("private"));
  assert.equal(JSON.parse(summary).terminalMiB,70);
});

test("pause rechecks the idle state and saved conversation before stopping a terminal",async()=>{
  const manager=new PtyManager({onData(){},onDiagnostic(){},onStatus(){}});
  const stops:string[]=[];
  manager.kill=async id=>{stops.push(id);};
  const terminals=new Map<string,{status:string}>();
  Object.assign(manager,{processes:terminals});
  const base={status:"idle",bootstrapWritten:true,conversation:{id:"expected"}};
  await assert.rejects(manager.pauseIdle("missing","expected"));
  for(const state of [
    {status:"busy"},{status:"waiting"},{conversation:null},{conversation:{id:"changed"}},
    {stopping:true},{pendingBootstrap:{}},{bootstrapWritten:false},
    {activity:{poll(){terminals.get("fixture")!.status="busy";}}},
  ]){
    terminals.set("fixture",{...base,...state});
    await assert.rejects(manager.pauseIdle("fixture","expected"));
  }
  assert.deepEqual(stops,[]);
  terminals.set("fixture",base);
  await manager.pauseIdle("fixture","expected");
  assert.deepEqual(stops,["fixture"]);
});

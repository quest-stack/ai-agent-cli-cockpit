import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultWorkspace } from "../../src/electron/defaults";
import { createBootstrapCommand } from "../../src/electron/cli-bootstrap";
import { cliPath, googlePath } from "../../src/electron/shell-launch";
import { captureSet, planSet,worksetSchema } from "../../src/shared/worksets";
import { getCliKind,createCliLaunchCommand } from "../../src/shared/cli-launch";
import { remoteLaunchRequestSchema } from "../../src/shared/schema";
import type { PersistedSession } from "../../src/shared/types";

const sample:PersistedSession = {
  id:"s1",command:"codex",title:"開発",cwd:"C:/work",projectName:"Test",shouldRestore:true,
  identity:{mark:"◆",note:"未処理",color:1,pinned:true},
  conversation:{cli:"codex",id:"11111111-1111-4111-8111-111111111111"},
};
test("a saved split is additive, stopped, bounded, and preserves identity",()=>{
  const tab=createDefaultWorkspace().tabs[0];
  tab.root={id:"split",type:"split",ratio:0.4,axis:"row",children:[
    {type:"pane",id:tab.activePaneId,sessionId:"s1"},{type:"pane",id:"p2",sessionId:"s2"},
  ]};
  const result=captureSet("Review",[tab],[sample,{...sample,id:"s2",command:"agy",conversation:null}],tab.id);
  assert.ok(result.success);
  const saved=result.data;
  assert.equal(saved.sessions[0].shouldRestore,false);
  assert.deepEqual(planSet(saved,[],[])?.items[0].identity,sample.identity);
  assert.deepEqual(planSet(saved,[tab],[])?.added,[]);
  assert.deepEqual(planSet(saved,[],[{...sample,id:"other"}])?.added,[]);
  assert.equal(planSet(saved,Array.from({length:32},(_,i)=>({...tab,id:String(i)})),[]),undefined);
  assert.equal(worksetSchema.safeParse({...saved,sessions:[sample]}).success,false);
  assert.equal(worksetSchema.safeParse({...saved,sessions:[{...sample,command:"custom"},saved.sessions[1]]}).success,false);
});
test("Google CLIs never opt into Codex relay, inbox or default startup",async ()=>{
  for(const cli of ["agy","gemini"] as const){
    assert.equal(getCliKind(cli),cli);
    assert.equal(createBootstrapCommand(cli,true,"linux"),cli+"\r");
    assert.ok(createBootstrapCommand(cli,true,"win32").endsWith("; "+cli+"\r"));
    assert.equal(remoteLaunchRequestSchema.safeParse({cli,cwd:"C:/test"}).success,false);
    assert.equal(await googlePath(cli,"",""),undefined);
    assert.equal(getCliKind(cli+" extra"),undefined);
  }
});

test("Google continues in the selected workspace or opens a specific UUID",()=>{
  for (const [cli,last,resume] of [["agy","agy --continue","agy --conversation"],["gemini","gemini --resume latest","gemini --resume"]]){
    assert.equal(createCliLaunchCommand(cli,"continue"),last);
    const exact=createCliLaunchCommand(cli,"resume")+" "+sample.conversation!.id;
    assert.equal(exact,resume+" "+sample.conversation!.id);
    for (const cmd of [last,exact]){
      assert.equal(getCliKind(cmd),cli);
      assert.ok(createBootstrapCommand(cmd,true,"win32").endsWith("; "+cmd+"\r"));
    }
    assert.equal(getCliKind(exact+" extra"),undefined);
  }
});

test("CLI detection only checks fixed executable names in absolute directories",async()=>{
  assert.equal(await cliPath("codex","relative",""),undefined);
  assert.equal(await cliPath("claude","",""),undefined);
});

import test from "node:test";
import assert from "node:assert/strict";
import { sessionSchema } from "../server/contract";
import { subtitle, tabLabel } from "../web/session-text";

const tab=(over:Record<string,unknown>)=>sessionSchema.parse({id:"t1",name:"",tabName:"",windowId:1,windowName:"Herdr",group:null,tabIndex:1,paneIndex:1,
  tty:"",profile:"",cwd:"/Users/someone/code/shop",processing:false,atPrompt:false,claude:true,selected:false,...over});

test("an agent's line is its question, then what it's doing, then its own title, then its folder",()=>{
  assert.equal(subtitle(tab({attention:"blocked",ask:"Close it?",doing:"Reading files",name:"Cart fix"}),1),"Close it?");
  assert.equal(subtitle(tab({doing:"Reading files",name:"Cart fix",tabName:"🛒 Shop"}),1),"Reading files");
  assert.equal(subtitle(tab({name:"Weekly release notes",tabName:"🚢 Release"}),1),"Weekly release notes");
  assert.equal(subtitle(tab({name:"Billing",tabName:"💳 Billing"}),1),"~/code/shop");      // the title only repeats the tab
  assert.equal(subtitle(tab({name:"Shop Growth",tabName:"📈 Growth"}),1),"~/code/shop");
  assert.equal(subtitle(tab({name:"Claude Code",tabName:"clean room"}),1),"~/code/shop");
  assert.equal(subtitle(tab({name:"Cart fix",tabName:"Shop",paneIndex:2}),2),"Pane 2 · Cart fix");
});

test("a shell's line is unchanged",()=>{
  assert.equal(subtitle(tab({claude:false,atPrompt:true,name:"zsh"}),1),"At prompt · ~/code/shop");
  assert.equal(subtitle(tab({claude:false,processing:true,name:"rails s",doing:"x"}),2),"Pane 1 · rails s");
});

test("uses Claude's saved title when the tab's name and terminal title only repeat each other",()=>{
  assert.equal(subtitle(tab({name:"Sales",tabName:"🚀 Sales",title:"Pricing page experiments"}),1),"Pricing page experiments");
  assert.equal(subtitle(tab({name:"Cart fix",tabName:"Shop",title:"Something older"}),1),"Cart fix");
  assert.equal(subtitle(tab({name:"Sales",tabName:"🚀 Sales",title:"Sales"}),1),"~/code/shop");
});

test("reads the newest automatic title, adding only what was written since",async()=>{
  const { mkdtemp, appendFile, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileTitle, lastAiTitle } = await import("../server/titles");
  assert.equal(lastAiTitle('{"type":"user"}\n{"type":"ai-title","aiTitle":"First"}\n{"type":"ai-title","aiTitle":"Second"}\nnot json "ai-title"'),"Second");
  const path=join(await mkdtemp(join(tmpdir(),"titles-")),"s.jsonl");
  await writeFile(path,'{"type":"user"}\n{"type":"ai-title","aiTitle":"Old"}\n');
  assert.equal(await fileTitle(path),"Old");
  await appendFile(path,'{"type":"ai-title","aiTi');           // half a line so far
  assert.equal(await fileTitle(path),"Old");
  await appendFile(path,'tle":"New"}\n{"type":"assistant"}\n');
  assert.equal(await fileTitle(path),"New");
});

test("a sub-agent is named for itself and says what it is",()=>{
  const s=tab({parent:"t0",depth:1,name:"reviewer",tabName:"🛒 Shop",claude:false,processing:true});
  assert.equal(tabLabel(s),"reviewer");
  assert.equal(subtitle(s,1),"Sub-agent · Running · ~/code/shop");
});

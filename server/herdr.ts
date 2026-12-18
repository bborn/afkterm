import { execFile } from "node:child_process";
import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { claudeViewFor, liveClaudeState, processStarted } from "./claude-session";
import { screenText } from "./claude-view";
import { agentView } from "./agents";
import { sshClaudeView } from "./ssh-claude";
import { claudeTitles } from "./titles";
import { inputSkills } from "./input-skills";
import { uploadPath } from "./uploads";
import { answerQuestion } from "./question";
import { Hc, HcError, hcSocket, watchOutput } from "./hc";
import { envVar } from "./config";
import { bracketed, pasteAndSubmit } from "./paste";
import { inputOptionsSchema, listSchema, previewSchema, type Action, type ClaudeSend, type Agent, type Key, type Session, type SessionList } from "./contract";

// The same operations as ./iterm, against the Herdr desktop app. Terminals, screens
// and typing go through herdr-core's socket; spaces, tabs and panes come from the
// app (`herdr-app ls` and `herdr-app do`), since herdr-core only knows terminals.
const hc=new Hc();
// herdr-core answers one call at a time per connection, so slow history reads get
// their own: otherwise they hold up a newly opened pane, the list and typing.
const history=new Hc();
const SCREEN_LINES=600;
const PASTE_SETTLE=250;
const SHELLS=new Set(["zsh","bash","fish","sh","tcsh","csh","ksh","nu","login","-zsh","-bash","-fish"]);
// herdr-core's key names (see `hc schema`, terminal.keys).
const KEYS:Record<Key,string>={"enter":"enter","tab":"tab","shift-tab":"shift+tab","escape":"esc","ctrl-c":"ctrl+c","ctrl-d":"ctrl+d","up":"up","down":"down","left":"left","right":"right","1":"1","2":"2","3":"3","4":"4","5":"5","6":"6","7":"7","8":"8","9":"9"};
// Herdr spaces have no color of their own; give each a steady one from this set.
const COLORS=["#5e9ce6","#d9734a","#4caf7a","#b07cd8","#d6a73c","#d65c8a","#4bb3b8","#8a8f98"];

interface Terminal {
  address:string;state:string;cols:number;rows:number;cwd:string|null;title:string;name:string|null;
  foreground:{pid:number;name:string;argv:string[];cwd:string|null}|null;
  status:{app?:string;state?:string;kind?:string;msg?:string}|null;labels:Record<string,string>;turn?:number;
  // The terminal that started this one with `hc run`, for a sub-agent.
  parent?:string|null;
}

// Herdr's shared rule (docs/labels.md in herdr-app): blocked or error needs you; a
// finished agent is done while its turn is past the last one anyone looked at.
export function attention(t:Pick<Terminal,"status"|"labels"|"turn">):"blocked"|"done"|null {
  const state=t.status?.state;
  if(state==="blocked" || state==="error")return "blocked";
  if(!state || state==="working")return null;
  const seen=t.labels?.["herdr.seen"];
  // No label means no client has shared what it saw, so there's nothing to go on.
  if(!seen || !/^\d+$/.test(seen))return null;
  return (t.turn ?? 0)>Number(seen)?"done":null;
}
const askOf=(t:Pick<Terminal,"status">)=>attention(t as Terminal)==="blocked"?str(t.status?.msg).replace(/^answer:\s*/i,"").replace(/\s+/g," ").trim().slice(0,300):"";
const doingOf=(t:Pick<Terminal,"status">)=>t.status?.state==="working"?str(t.status?.msg).replace(/\s+/g," ").trim().slice(0,300):"";
interface AppTerminal {terminal:string;pane:string;status:string|null;app:string|null;name:string|null;sub_agents?:string[]}
interface AppTab {id:string;name:string;active:boolean;terminals:AppTerminal[]}
interface AppSpace {id:string;name:string;folder:string|null;machine:string|null;active:boolean;tabs:AppTab[]}
interface Place {space:string;tab:string;pane:string}

const places=new Map<string,Place>();
// Sub-agents from the last listing, to the terminal that started each.
const parents=new Map<string,string>();
const transcripts=new Map<string,string>();
const str=(v:unknown)=>typeof v==="string"?v:"";
const isRemote=(address:string)=>address.includes("/");
// The agent in a terminal, from what Herdr reports or the program's name.
const APPS:Record<string,Agent>={"claude-code":"claude",claude:"claude",codex:"codex",antigravity:"antigravity"};
const PROGRAMS:Record<string,Agent>={claude:"claude",codex:"codex",agy:"antigravity",antigravity:"antigravity"};
export function agentOf(t:Pick<Terminal,"status"|"foreground">):Agent|null {
  const app=t.status?.app && APPS[t.status.app];
  if(app)return app;
  const program=(t.foreground?.argv?.[0] ?? "").split("/").at(-1) ?? "";
  return PROGRAMS[program] ?? null;
}
export const isClaude=(t:Pick<Terminal,"status"|"foreground">)=>agentOf(t)==="claude";
const isAgent=(t:Pick<Terminal,"status"|"foreground">)=>agentOf(t)!==null;

async function exists(path:string) {
  try {await access(path,constants.X_OK);return true;} catch {return false;}
}
// launchd starts us with a bare PATH, so find the app by absolute path.
let app:Promise<string|null>|undefined;
export function herdrApp() {
  return app??=(async()=>{
    for(const path of [envVar("HERDR_APP"),join(homedir(),".local","bin","herdr-app"),"/Applications/Herdr.app/Contents/MacOS/Herdr",join(homedir(),"Applications","Herdr.app","Contents","MacOS","Herdr")])
      if(path && await exists(path))return path;
    return null;
  })().then(path=>{if(!path)app=undefined;return path;});
}

async function runApp(args:string[],signal?:AbortSignal):Promise<any> {
  const path=await herdrApp();
  if(!path)throw new HcError("Herdr isn't installed on this Mac.","unavailable");
  try {
    const {stdout}=await promisify(execFile)(path,args,{signal,timeout:10000,maxBuffer:8*1024*1024});
    const text=stdout.trim();
    if(!text)return null;
    try {return JSON.parse(text);} catch {return text;}
  } catch(error:any) {
    const detail=str(error?.stderr).trim() || str(error?.stdout).trim() || String(error?.message ?? error);
    throw new HcError(detail.replace(/^error:\s*/i,"").split("\n")[0] || "Herdr couldn't do that.");
  }
}
const appCommand=(command:string,args:Record<string,unknown>,signal?:AbortSignal)=>runApp(["do",command,JSON.stringify(args)],signal);

async function appLayout(signal:AbortSignal):Promise<AppSpace[]|null> {
  try {
    const result=await runApp(["ls"],signal);
    return Array.isArray(result?.spaces)?result.spaces:null;
  } catch {return null;}
}

// What Herdr calls a tab: the name someone gave it, or, while it still has its
// automatic number, its lead agent's title (as Herdr's agents panel does).
export function tabLabel(tab:AppTab,byAddress:Map<string,Terminal>) {
  if(!/^\d+$/.test(tab.name))return tab.name;
  const terminals=tab.terminals.map(e=>byAddress.get(e.terminal)).filter((t):t is Terminal=>!!t);
  const lead=terminals.find(isAgent) ?? terminals[0];
  const title=(lead?.title || "").trim();
  const telling=title && title!==lead?.foreground?.name && !/^[~/]/.test(title) && !title.includes("@");
  return telling?title:tab.name;
}

// The sub-agents a terminal started, and theirs, in order: the app lists a pane's
// own, and herdr-core records each one's parent.
export function subAgents(address:string,terminals:Terminal[],listed:string[]=[]):{t:Terminal;parent:string;depth:number}[] {
  const byAddress=new Map(terminals.map(t=>[t.address,t]));
  const out:{t:Terminal;parent:string;depth:number}[]=[];
  const seen=new Set([address]);
  const walk=(parent:string,depth:number,first:string[])=>{
    const kids=[...new Set([...first,...terminals.filter(t=>t.parent===parent).map(t=>t.address)])].sort();
    for(const a of kids){
      const t=byAddress.get(a);
      if(!t || seen.has(a) || t.state!=="live")continue;
      seen.add(a);out.push({t,parent,depth});
      walk(a,depth+1,[]);
    }
  };
  walk(address,1,listed);
  return out;
}

// One row per pane, in the order the app shows them, each followed by its
// sub-agents. Each space is a group; Herdr has one window.
export function sessionsFrom(terminals:Terminal[],spaces:AppSpace[]|null):Session[] {
  const byAddress=new Map(terminals.map(t=>[t.address,t]));
  const sessions:Session[]=[];
  const placed=new Set<string>();
  parents.clear();
  const withSubAgents=(row:Session,listed?:string[])=>{
    sessions.push(row);placed.add(row.id);
    for(const {t,parent,depth} of subAgents(row.id,terminals,listed)){
      if(placed.has(t.address))continue;
      placed.add(t.address);parents.set(t.address,parent);
      sessions.push({...base(t),name:t.name || t.title || "",tabName:row.tabName,group:row.group,tabIndex:row.tabIndex,paneIndex:row.paneIndex,selected:false,parent,depth});
    }
  };
  const base=(t:Terminal)=>{
    const shell=!t.foreground || SHELLS.has(t.foreground.name);
    const agent=agentOf(t), claude=!!agent;
    return {agent,
      id:t.address,name:t.title || t.name || "",tty:"",
      profile:t.status?.app || t.foreground?.name || "",cwd:t.foreground?.cwd || t.cwd || "",
      processing:t.status?.state==="working" || (!shell && !claude),atPrompt:shell && !claude,claude,
      windowId:1,windowName:"Herdr",
      attention:attention(t),ask:askOf(t),doing:doingOf(t),title:"",turn:t.turn ?? null,
      parent:null,depth:0,
    };
  };
  if(spaces){
    let tabIndex=0;
    spaces.forEach((space,si)=>{
      const group={id:space.id,name:space.name+(space.machine?` · ${space.machine}`:""),color:COLORS[si%COLORS.length],collapsed:false};
      for(const tab of space.tabs){
        tabIndex++;
        tab.terminals.forEach((entry,pi)=>{
          const t=byAddress.get(entry.terminal);
          if(!t || t.state!=="live")return;
          places.set(t.address,{space:space.id,tab:tab.id,pane:entry.pane});
          const row=base(t);
          withSubAgents({...row,name:row.name || entry.name || "",tabName:tabLabel(tab,byAddress),group,tabIndex,paneIndex:pi+1,
            selected:space.active && tab.active && pi===0},entry.sub_agents);
        });
      }
    });
    return sessions;
  }
  // The app isn't running: herdr-core still knows where each terminal belongs.
  const groups=new Map<string,Session["group"]>();
  const tabs=new Map<string,{index:number;panes:number}>();
  for(const t of terminals){
    if(t.state!=="live" || placed.has(t.address))continue;
    // A sub-agent carries its parent's place too; it's listed under the parent.
    if(t.parent && byAddress.get(t.parent)?.state==="live")continue;
    const where=t.labels.where || "";
    const space=t.labels["herdr.space"] || where.split(" / ")[0];
    const tab=t.labels["herdr.tab"] || where.split(" / ").slice(1).join(" / ");
    if(!space)continue; // a worker nobody placed, or a sub-agent (added under its parent)
    if(!groups.has(space))groups.set(space,{id:space,name:where.split(" / ")[0] || space,color:COLORS[groups.size%COLORS.length],collapsed:false});
    const key=`${space}\n${tab}`;
    const slot=tabs.get(key) ?? {index:tabs.size+1,panes:0};
    slot.panes++;tabs.set(key,slot);
    withSubAgents({...base(t),tabName:where.split(" / ").slice(1).join(" / ") || tab,group:groups.get(space)!,tabIndex:slot.index,paneIndex:slot.panes,selected:false});
  }
  return sessions;
}

export async function list(signal:AbortSignal):Promise<SessionList> {
  let terminals:Terminal[];
  try {terminals=(await hc.call<{terminals:Terminal[]}>("terminal.list",{})).terminals;}
  catch(error) {
    if(error instanceof HcError && error.kind==="unavailable")return {running:false,sessions:[],truncated:false};
    throw error;
  }
  const spaces=await appLayout(signal);
  signal.throwIfAborted();
  // terminal.list covers this Mac; ask for panes on other machines one by one.
  const known=new Set(terminals.map(t=>t.address));
  const missing=(spaces ?? []).flatMap(s=>s.tabs.flatMap(t=>t.terminals.flatMap(e=>[e.terminal,...e.sub_agents ?? []]))).filter(a=>!known.has(a)).slice(0,100);
  if(missing.length)terminals=[...terminals,...(await Promise.all(missing.map(terminal=>hc.call<Terminal>("terminal.get",{terminal},5000).catch(()=>null)))).filter((t):t is Terminal=>!!t)];
  const titles=claudeTitles(terminals.filter(t=>isClaude(t) && t.state==="live" && t.foreground?.pid && !isRemote(t.address)).map(t=>({address:t.address,pid:t.foreground!.pid})));
  const sessions=sessionsFrom(terminals,spaces).map(s=>titles.has(s.id)?{...s,title:titles.get(s.id)!}:s);
  const result:SessionList={running:true,truncated:sessions.length>1000,sessions:sessions.slice(0,1000)};
  if(!spaces)result.metadataError="Herdr isn't open, so tabs are named from what herdr-core remembers.";
  return listSchema.parse(result);
}

async function facts(terminal:string):Promise<Terminal> {
  try {return await hc.call<Terminal>("terminal.get",{terminal});}
  catch(error) {
    if(error instanceof HcError && error.kind==="not_found")throw Error("This session no longer exists.");
    throw error;
  }
}
// History of a full-screen app (Claude) is read by scrolling it, which can take
// herdr-core from a few seconds to most of a minute, and one slow read holds up
// the next on the shared connection; lines:0 is the screen alone, in ~1ms. So wait
// a little for the history, then show the screen alone and let the read finish in
// the background: one read per terminal at a time, and the next look uses it if it's fresh.
const HISTORY_WAIT=3000, HISTORY_FRESH=10000;
const reading=new Map<string,Promise<void>>();
const histories=new Map<string,{text:string;at:number}>();
async function screen(terminal:string,lines=SCREEN_LINES) {
  const visible=async()=>str((await hc.call<{text:string}>("terminal.read",{terminal,lines:0})).text);
  if(!lines)return visible();
  const startedAt=Date.now();
  let read=reading.get(terminal);
  if(!read){
    read=history.call<{text:string}>("terminal.read",{terminal,lines},120000)
      .then(r=>{histories.set(terminal,{text:str(r.text),at:Date.now()});})
      .finally(()=>reading.delete(terminal));
    reading.set(terminal,read);
  }
  const done=await Promise.race([read.then(()=>true),new Promise<false>(r=>setTimeout(()=>r(false),HISTORY_WAIT))]).catch(()=>false);
  const last=histories.get(terminal);
  // Fresh means read after this look started, or very recently.
  if(done && last && (last.at>=startedAt || Date.now()-last.at<HISTORY_FRESH))return last.text;
  return visible();
}

// The agent's chat view, from its saved conversation when it runs on this Mac.
async function claudeView(t:Terminal,text:string,signal:AbortSignal) {
  const agent=agentOf(t);
  if(!agent){transcripts.delete(t.address);return null;}
  const pid=t.foreground?.pid;
  const started=pid && !isRemote(t.address)?await processStarted(pid,signal):null;
  if(agent!=="claude"){
    const process=pid && started?{pid,cwd:t.foreground?.cwd || t.cwd || "",started:Date.parse(`${started} GMT`) || 0}:null;
    return agentView(agent,process,t.address,text,t.status?.state==="working",signal,path=>transcripts.set(t.address,path));
  }
  if(pid && started && t.foreground?.name==="ssh"){
    const view=await sshClaudeView(pid,t.foreground.argv,text,signal);
    if(view)return view;
  }
  if(!pid || !started)return {source:"screen" as const,identity:t.address,messages:[],...liveClaudeState(text)};
  const view=await claudeViewFor({pid,tty:"",foreground:pid,group:pid,started,command:"claude"},text,signal,path=>transcripts.set(t.address,path));
  // Herdr knows when Claude is working even when its spinner isn't on screen.
  return view && !view.working && t.status?.state==="working" && !view.prompt && !view.question && !view.menu?{...view,working:true}:view;
}

export async function preview(sessionId:string,signal:AbortSignal,lines=SCREEN_LINES) {
  const [t,raw]=await Promise.all([facts(sessionId),screen(sessionId,lines)]);
  const text=screenText(raw.slice(-64000));
  // The history can be up to 10 seconds old, from before your last answer. What
  // Claude is asking now comes from the screen as it is now, which reads in ~1ms.
  const now=lines?screenText((await screen(sessionId,0)).slice(-64000)):text;
  return previewSchema.parse({text,truncated:raw.length>64000,claude:await claudeView(t,now,signal)});
}
// The first paint of a pane: everything but the terminal's history.
export const quickPreview=(sessionId:string,signal:AbortSignal)=>preview(sessionId,signal,0);
export const transcriptPath=(sessionId:string)=>transcripts.get(sessionId);

// A terminal open on a phone is watched two ways: herdr-core's fact changes (title,
// status, turn), and an observe attach that tells us each time it draws, so the view
// updates as soon as the screen does. Polling continues underneath as a fallback.
export function onScreenUpdate(sessionId:string,listener:()=>void) {
  const unlisten=hc.onEvent(event=>{if(event.terminal===sessionId)listener();});
  let stopped=false, stop=()=>{}, retry:ReturnType<typeof setTimeout>|undefined, wait=2000;
  const start=()=>{
    stop=watchOutput(hcSocket(),sessionId,()=>{wait=2000;listener();},()=>{
      // Ended: finished, restarted, or the core is away. Try again, less often each time.
      if(stopped)return;
      retry=setTimeout(start,wait);wait=Math.min(wait*2,30000);
    });
  };
  start();
  return ()=>{stopped=true;clearTimeout(retry);stop();unlisten();};
}

export async function inputOptions(sessionId:string,signal:AbortSignal) {
  if(isRemote(sessionId))return {skills:[],truncated:false};
  const t=await facts(sessionId);
  const cwd=t.foreground?.cwd || t.cwd || "";
  if(!cwd.startsWith("/"))return {skills:[],truncated:false};
  return inputOptionsSchema.parse(await inputSkills(cwd,signal));
}

// Panes on other machines have their files there; the phone can't open those here.
export async function localCwd(sessionId:string) {
  if(isRemote(sessionId))return null;
  const t=await facts(sessionId);
  const cwd=t.foreground?.cwd || t.cwd || "";
  return cwd.startsWith("/")?cwd:"";
}

// The app's tab and pane for a terminal: from the last listing, or a fresh one.
async function place(sessionId:string,signal:AbortSignal):Promise<Place> {
  let found=places.get(sessionId);
  if(!found){await list(signal);found=places.get(sessionId);}
  if(!found && parents.has(sessionId))throw Error("A sub-agent has no tab of its own. Its parent's tab has it.");
  if(!found)throw Error("Open Herdr on this Mac to manage its tabs.");
  return found;
}

const answering=new Map<string,Promise<unknown>>();
async function question(input:Extract<Action,{kind:"question"}>,signal:AbortSignal) {
  const id=input.sessionId;
  const previous=answering.get(id) ?? Promise.resolve();
  const run=previous.catch(()=>{}).then(()=>answerQuestion({
    // The dialog is on screen, and each step changes it: skip the slow history read.
    read:async()=>{signal.throwIfAborted();return screenText(await screen(id,0));},
    type:text=>hc.type(id,text),
  },input.prompt,input.answer));
  answering.set(id,run);
  const started=Date.now();
  try {await run;console.log(`question: ${id} ${input.answer.op} answered in ${Date.now()-started}ms`);}
  catch(e){console.log(`question: ${id} ${input.answer.op} failed after ${Date.now()-started}ms: ${e instanceof Error?e.message:e}`);throw e;}
  finally {if(answering.get(id)===run)answering.delete(id);}
  return {sessionId:id};
}

const terminalOf=(result:any):string|null=>typeof result?.terminal==="string"?result.terminal:null;

export async function action(input:Action,signal:AbortSignal):Promise<{sessionId:string|null}> {
  switch(input.kind){
  case "question":return question(input,signal);
  case "key":
    await hc.call("terminal.keys",{terminal:input.sessionId,keys:[KEYS[input.key]]});
    return {sessionId:input.sessionId};
  case "send":
    // The phone is the person at the keyboard, so type the text as they would.
    await hc.type(input.sessionId,input.text+(input.enter?"\r":""));
    return {sessionId:input.sessionId};
  case "focus":
    // A sub-agent has no pane: Herdr shows it over its parent's tab.
    if(!places.has(input.sessionId) && parents.has(input.sessionId))await appCommand("terminal.peek",{terminal:input.sessionId},signal);
    else await appCommand("pane.focus",{terminal:input.sessionId},signal);
    return {sessionId:input.sessionId};
  case "rename":{
    const {tab}=await place(input.sessionId,signal);
    await appCommand("tab.rename",{id:tab,name:input.name},signal);
    return {sessionId:input.sessionId};
  }
  case "close":{
    const found=places.get(input.sessionId);
    if(found)await appCommand("pane.close",{pane:found.pane},signal);
    else await hc.call("terminal.kill",{terminal:input.sessionId});
    places.delete(input.sessionId);
    return {sessionId:null};
  }
  case "close-tab":{
    // Only the sub-agent (and any it started), never its parent's tab.
    if(!places.has(input.sessionId) && parents.has(input.sessionId)){
      await hc.call("terminal.kill",{terminal:input.sessionId});
      parents.delete(input.sessionId);
      return {sessionId:null};
    }
    const {tab}=await place(input.sessionId,signal);
    await appCommand("tab.close",{id:tab,confirmed:true},signal);
    places.delete(input.sessionId);
    return {sessionId:null};
  }
  case "split":{
    const {pane}=await place(input.sessionId,signal);
    const result=await appCommand("pane.split",{pane,direction:input.direction==="vertical"?"right":"down"},signal);
    return {sessionId:terminalOf(result)};
  }
  case "new-tab":{
    const {space}=await place(input.sessionId,signal);
    return {sessionId:terminalOf(await appCommand("tab.new",{space},signal))};
  }
  case "new-window":
    return {sessionId:terminalOf(await appCommand("space.new",{},signal))};
  case "seen":{
    const t=await facts(input.sessionId);
    const seen=Number(t.labels?.["herdr.seen"] ?? -1);
    // Only ever raised; a lower value is how another client marks it unread.
    if(t.turn!==undefined && (!t.labels?.["herdr.seen"] || seen<t.turn))
      await hc.call("terminal.label",{terminal:input.sessionId,labels:{"herdr.seen":String(t.turn)}});
    return {sessionId:input.sessionId};
  }
  case "move-tab":{
    const {space,tab}=await place(input.sessionId,signal);
    const tabs=(await appLayout(signal))?.find(s=>s.id===space)?.tabs.map(t=>t.id);
    if(!tabs)throw Error("Open Herdr on this Mac to manage its tabs.");
    // Herdr's index is the tab's place once it's taken out, counting from 1.
    const rest=tabs.filter(id=>id!==tab);
    let at=rest.length;
    if(input.before){
      const target=await place(input.before,signal);
      if(target.space!==space)throw Error("You can only move a tab within its space.");
      if(target.tab===tab)return {sessionId:input.sessionId};
      at=rest.indexOf(target.tab);
      if(at<0)throw Error("That tab has closed. Try again.");
    }
    await appCommand("tab.move",{id:tab,index:at+1},signal);
    return {sessionId:input.sessionId};
  }
  }
}

// Paste the message (plus attachment paths) into Claude, then Enter. Attachments
// are saved on this Mac; a remote Claude gets its own copy through herdr-core.
export async function sendClaude(sessionId:string,input:ClaudeSend,signal:AbortSignal) {
  const t=await facts(sessionId);
  const agent=agentOf(t);
  if(t.state!=="live" || !agent)throw Error("The agent is no longer running in this terminal. Your draft was kept.");
  const paths:string[]=[];
  for(const file of input.files){
    const local=uploadPath(sessionId,file);
    if(!(await stat(local).catch(()=>null))?.isFile())throw Error("Attachment unavailable; attach it again.");
    if(!isRemote(sessionId)){paths.push(local);continue;}
    const sent=await hc.call<{path:string}>("terminal.put",{terminal:sessionId,name:file.name,data:(await readFile(local)).toString("base64")},60000);
    paths.push(sent.path);
  }
  const text=[input.text,...paths.map(path=>`Attached file: ${path}`)].filter(Boolean).join("\n");
  if(!text || text.length>16000)throw Error("Message must contain between 1 and 16,000 characters.");
  if(agent==="claude"){
    await pasteAndSubmit(()=>hc.type(sessionId,bracketed(text)),()=>hc.call("terminal.keys",{terminal:sessionId,keys:[input.now?"ctrl+enter":"enter"]}));
  }
  else {
    // Codex and Antigravity can take an Enter that arrives with the paste as a new
    // line, so give them a moment to finish the paste first.
    await hc.type(sessionId,`\x1b[200~${text}\x1b[201~`);
    await new Promise(r=>setTimeout(r,PASTE_SETTLE));
    await hc.call("terminal.keys",{terminal:sessionId,keys:["enter"]});
  }
  return {sessionId};
}

export const hostName=()=>hostname().replace(/\.local$/,"");
export const appName=()=>"Herdr";
export const canMoveTabs=()=>true;

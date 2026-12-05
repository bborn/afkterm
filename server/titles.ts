import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { claudeConfigForProcess, processStarted } from "./claude-session";

// Claude Code writes an automatic title for each conversation into its session file
// ({"type":"ai-title","aiTitle":"…"}), and keeps writing it after a /rename. The tab
// list shows it under tabs whose name doesn't already say what they're about.

export function lastAiTitle(text:string):string|undefined {
  let title:string|undefined;
  for(const line of text.split("\n")){
    if(!line.includes('"ai-title"'))continue;
    try {
      const record=JSON.parse(line) as {type?:unknown;aiTitle?:unknown};
      if(record.type==="ai-title" && typeof record.aiTitle==="string" && record.aiTitle.trim())title=record.aiTitle.trim().slice(0,200);
    } catch {}
  }
  return title;
}

// Read only what was added to a session file since the last look.
const files=new Map<string,{size:number;rest:string;title?:string}>();
const MAX_READ=64*1024*1024;
export async function fileTitle(path:string):Promise<string|undefined> {
  const {size}=await stat(path);
  let seen=files.get(path);
  if(!seen || size<seen.size)seen={size:0,rest:""};
  if(size>seen.size){
    const from=Math.max(seen.size,size-MAX_READ);
    const handle=await open(path,"r");
    try {
      const buffer=Buffer.alloc(size-from);
      await handle.read(buffer,0,buffer.length,from);
      const text=seen.rest+buffer.toString("utf8");
      const cut=text.lastIndexOf("\n");
      seen={size,rest:cut<0?text:text.slice(cut+1),title:lastAiTitle(cut<0?"":text.slice(0,cut)) ?? seen.title};
    } finally {await handle.close();}
  }
  files.delete(path);files.set(path,seen);
  if(files.size>200)files.delete(files.keys().next().value!);
  return seen.title;
}

const registrySchema=z.object({pid:z.number(),sessionId:z.string().uuid(),cwd:z.string().startsWith("/")});
const started=new Map<number,string|null>();

async function terminalTitle(pid:number,signal:AbortSignal) {
  if(!started.has(pid))started.set(pid,await processStarted(pid,signal));
  const when=started.get(pid);
  if(!when)return undefined;
  const root=await claudeConfigForProcess({pid,tty:"",foreground:pid,group:pid,started:when,command:"claude"},signal);
  // Read each time: /clear starts a new conversation in the same process.
  const registry=registrySchema.parse(JSON.parse(await readFile(join(root,"sessions",`${pid}.json`),"utf8")));
  if(registry.pid!==pid)return undefined;
  return fileTitle(join(root,"projects",registry.cwd.replace(/[^a-zA-Z0-9]/g,"-"),`${registry.sessionId}.jsonl`));
}

// Titles by terminal, refreshed in the background at most every 30 seconds so the
// tab list never waits on them.
const titles=new Map<string,string>();
let refreshed=0,running=false;
export function claudeTitles(terminals:{address:string;pid:number}[]):ReadonlyMap<string,string> {
  if(!running && Date.now()-refreshed>30000){
    running=true;refreshed=Date.now();
    const signal=AbortSignal.timeout(20000);
    void Promise.all(terminals.map(async t=>{
      try {const title=await terminalTitle(t.pid,signal);if(title)titles.set(t.address,title);else titles.delete(t.address);}
      catch {titles.delete(t.address);}
    })).finally(()=>{
      running=false;
      const live=new Set(terminals.map(t=>t.address));
      for(const address of titles.keys())if(!live.has(address))titles.delete(address);
      if(started.size>500)started.clear();
    });
  }
  return titles;
}

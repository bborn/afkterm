import { useCallback, useEffect, useRef, useState } from "react";
import type { PaceData } from "../server/pace";
import type { Action, Agent, ClaudeSend, FileInfo, Folder, InputOptions, LiveMessage, Preview, SessionList, Upload } from "../server/contract";

export type { PaceAccount, PaceData } from "../server/pace";
export type { Action, Agent, ChatMessage, FileInfo, FileType, Folder, ClaudeView, InputSkill, Preview, Prompt, Question, QuestionAnswer, Session, SessionList, Upload } from "../server/contract";

// What to call the agent in a tab.
export const agentName=(agent?:Agent|null)=>agent==="codex"?"Codex":agent==="antigravity"?"Antigravity":"Claude";

// The device secret this phone got by pairing (see `afkterm pair`).
const KEY="afkterm-key", LEGACY_KEY="iterm-web-key";
const deviceKey=()=>{try{return localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY) || "";}catch{return "";}};
export const UNPAIRED="afkterm:unpaired";
// Which phone this is, once it turned on notifications, so the Mac doesn't notify a phone that has afkterm open.
const pushId=()=>{try{return localStorage.getItem("afkterm-push-id") || "";}catch{return "";}};

async function request<T>(path:string,init:RequestInit={}):Promise<T> {
  const res=await fetch(path,{...init,headers:{"x-afkterm":deviceKey() || "unpaired",...(pushId()?{"x-push-id":pushId()}:{}),...(init.body && typeof init.body==="string"?{"content-type":"application/json"}:{}),...init.headers}});
  const data=await res.json().catch(()=>({error:`Request failed (${res.status})`}));
  if(data.pairing)window.dispatchEvent(new Event(UNPAIRED));
  if(!res.ok)throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

// Trade a one-time code for the device secret.
export async function pair(code:string) {
  const {key}=await request<{key:string}>("/api/pair",{method:"POST",body:JSON.stringify({code}),headers:{"x-afkterm":"pair"}});
  localStorage.setItem(KEY,key);
}
// A pairing link looks like https://<mac>:<port>/#pair=123456.
export function pairCodeFromUrl() {
  const m=/[#&]pair=(\d{6})/.exec(location.hash);
  return m?m[1]:null;
}
const enc=encodeURIComponent;
type SessionAction=Exclude<Action,{kind:"new-window"}> extends infer A?A extends unknown?Omit<A,"sessionId">:never:never;

export const api={
  me:()=>request<{login:string;host:string;app?:string;voice?:boolean;speech?:boolean;moveTabs?:boolean}>("/api/me"),
  sessions:()=>request<SessionList>("/api/sessions"),
  push:()=>request<{key:string;app?:boolean;on?:boolean}>("/api/push"),
  pace:(refresh=false)=>request<{configured:false}|{configured:true;data:PaceData|null;error:string|null;at:number}>(refresh?"/api/pace?refresh=1":"/api/pace"),
  pushOn:(device:{subscription:{endpoint:string;keys:{p256dh:string;auth:string}}}|{app:{token:string;env:string}},done:boolean)=>request<{id:string}>("/api/push/on",{method:"POST",body:JSON.stringify({...device,done})}),
  pushOff:()=>request<{}>("/api/push/off",{method:"POST"}),
  preview:(id:string)=>request<Preview>(`/api/sessions/${enc(id)}/preview`),
  skills:(id:string)=>request<InputOptions>(`/api/sessions/${enc(id)}/skills`),
  action:(id:string,action:SessionAction,signal?:AbortSignal)=>request<{sessionId:string|null}>(`/api/sessions/${enc(id)}/action`,{method:"POST",body:JSON.stringify(action),signal}),
  newWindow:()=>request<{sessionId:string|null}>("/api/new-window",{method:"POST"}),
  sendClaude:(id:string,input:ClaudeSend)=>request<{sessionId:string|null}>(`/api/sessions/${enc(id)}/claude`,{method:"POST",body:JSON.stringify(input)}),
  speak:async(text:string,signal?:AbortSignal)=>{
    const res=await fetch("/api/speak",{method:"POST",body:JSON.stringify({text}),signal,headers:{"x-afkterm":deviceKey() || "unpaired","content-type":"application/json"}});
    if(!res.ok)throw new Error(((await res.json().catch(()=>({}))) as {error?:string}).error || `Request failed (${res.status})`);
    return res.arrayBuffer();
  },
  warmVoice:()=>request<{}>("/api/voice-warm",{method:"POST"}).catch(()=>({})),
  handsFreeLog:(events:string[])=>request<{}>("/api/hands-free-log",{method:"POST",body:JSON.stringify({events})}),
  pageLog:(events:string[])=>request<{}>("/api/page-log",{method:"POST",body:JSON.stringify({events})}),
  transcribe:(audio:Blob)=>request<{text:string}>("/api/transcribe",{method:"POST",body:audio,headers:{"content-type":"application/octet-stream"}}),
  // Which of these paths exist on the Mac (relative ones start in the session's folder).
  fileStat:(id:string,paths:string[])=>request<{files:Record<string,FileInfo>}>(`/api/sessions/${enc(id)}/file-stat`,{method:"POST",body:JSON.stringify({paths})}),
  folder:(id:string,path:string)=>request<Folder>(`/api/sessions/${enc(id)}/folder`,{method:"POST",body:JSON.stringify({path})}),
  upload:(id:string,file:File)=>request<Upload>(`/api/sessions/${enc(id)}/uploads`,{method:"POST",body:file,headers:{"content-type":"application/octet-stream","x-file-name":enc(file.name)}}),
};

// Last-known data, so screens render instantly and refresh in the background.
const memory=new Map<string,unknown>();
export function cached<T>(key:string):T|null {
  if(memory.has(key))return memory.get(key) as T;
  try {const raw=localStorage.getItem(`cache:${key}`);return raw?JSON.parse(raw) as T:null;} catch {return null;}
}
const dirty=new Set<string>();
let flushTimer:ReturnType<typeof setTimeout>|undefined;
function flush() {
  flushTimer=undefined;
  for(const key of dirty){
    try {
      const raw=JSON.stringify(memory.get(key));
      if(raw.length>400000)continue;
      localStorage.setItem(`cache:${key}`,raw);
      // Keep only the most recent few session previews on disk.
      if(key.startsWith("preview:")){
        const order=(JSON.parse(localStorage.getItem("cache-order") || "[]") as string[]).filter(k=>k!==key);
        order.unshift(key);
        for(const old of order.splice(6))localStorage.removeItem(`cache:${old}`);
        localStorage.setItem("cache-order",JSON.stringify(order));
      }
    } catch { /* Storage full or unavailable; the memory cache still works. */ }
  }
  dirty.clear();
}
document.addEventListener("visibilitychange",()=>{if(document.hidden)flush();});
// Memory updates immediately; disk writes are batched so large previews don't cause jank.
export function remember(key:string,value:unknown) {
  memory.set(key,value);dirty.add(key);
  flushTimer??=setTimeout(flush,3000);
}

export const errorMessage=(error:unknown)=>error instanceof Error?error.message:String(error);

export function useVisible() {
  const [visible,setVisible]=useState(!document.hidden);
  useEffect(()=>{
    const update=()=>setVisible(!document.hidden);
    document.addEventListener("visibilitychange",update);
    window.addEventListener("pageshow",update);
    return ()=>{document.removeEventListener("visibilitychange",update);window.removeEventListener("pageshow",update);};
  },[]);
  return visible;
}

// The session list, refreshed every few seconds while the app is on screen.
export function useSessions(interval=4000) {
  const visible=useVisible();
  const [data,setData]=useState<SessionList|null>(()=>cached<SessionList>("sessions"));
  const [error,setError]=useState("");
  const [tick,setTick]=useState(0);
  useEffect(()=>{
    if(!visible)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>;
    const read=async()=>{
      try {const result=await api.sessions();remember("sessions",result);if(!stopped){setData(result);setError("");}}
      catch(e){if(!stopped)setError(errorMessage(e));}
      if(!stopped)timer=setTimeout(read,interval);
    };
    void read();
    return ()=>{stopped=true;clearTimeout(timer);};
  },[visible,interval,tick]);
  return {data,error,refresh:()=>setTick(t=>t+1)};
}

// A live view of one session: the server pushes a new preview whenever the
// screen or Claude transcript changes. Reconnects after drops and app switches.
// Longer than two of the Mac's beats (see LIVE_BEAT_MS in server/index.ts).
const LIVE_SILENCE_MS=20000;
export function useLiveSession(sessionId:string) {
  const visible=useVisible();
  const [preview,setPreview]=useState<Preview|null>(()=>cached<Preview>(`preview:${sessionId}`));
  const [error,setError]=useState("");
  const [connected,setConnected]=useState(false);
  const [updatedAt,setUpdatedAt]=useState(0);
  const retry=useRef(0);
  const lastLive=useRef(0);
  const reconnect=useRef(()=>{});
  useEffect(()=>{
    if(!visible)return;
    let socket:WebSocket|null=null,timer:ReturnType<typeof setTimeout>|undefined,stopped=false,heard=0,beats=false;
    const connect=()=>{
      socket=new WebSocket(`${location.protocol==="https:"?"wss":"ws"}://${location.host}/api/live?session=${encodeURIComponent(sessionId)}&key=${encodeURIComponent(deviceKey())}`);
      socket.onopen=()=>{retry.current=0;heard=Date.now();beats=false;setConnected(true);};
      socket.onmessage=event=>{
        const message=JSON.parse(event.data) as LiveMessage;
        heard=Date.now();
        if(message.type==="beat"){beats=true;return;}
        lastLive.current=heard;
        if(message.type==="preview"){setPreview(message.preview);setError("");remember(`preview:${sessionId}`,message.preview);}
        else setError(message.message);
        setUpdatedAt(message.at);
      };
      socket.onclose=()=>{
        setConnected(false);
        if(stopped)return;
        const delay=Math.min(10000,500*2**retry.current++);
        timer=setTimeout(connect,delay);
      };
    };
    connect();
    reconnect.current=()=>{if(socket?.readyState===WebSocket.OPEN || socket?.readyState===WebSocket.CONNECTING)socket.close();};
    // The Mac sends something every few seconds. A phone that goes through a tunnel or
    // changes network can be left holding a connection that is dead but not closed,
    // and nothing reaches the page until it times out minutes later. Silence for
    // this long means start over.
    const watchdog=setInterval(()=>{
      // A Mac that doesn't send beats yet is only quiet, not gone.
      if(beats && socket?.readyState===WebSocket.OPEN && Date.now()-heard>LIVE_SILENCE_MS)socket.close();
    },4000);
    return ()=>{stopped=true;clearTimeout(timer);clearInterval(watchdog);socket?.close();setConnected(false);};
  },[sessionId,visible]);
  // Reads the session over a plain request, for when the live connection has gone quiet.
  const refresh=useCallback(async()=>{
    const started=Date.now();
    const next=await api.preview(sessionId);
    // Something newer came over the live connection while this was being read.
    if(lastLive.current>started)return;
    setPreview(next);setError("");remember(`preview:${sessionId}`,next);
  },[sessionId]);
  // After answering, the screen changes and the Mac sends it within a second. A phone can
  // be left with a live connection that no longer delivers anything (Dec 18: the answered
  // card stayed until the tab was opened again), so when nothing arrives, start over.
  const expectUpdate=useCallback((what:string)=>{
    const since=Date.now();
    setTimeout(()=>{
      if(lastLive.current>=since)return;
      void api.pageLog([`no update 3s after ${what}, reconnecting`]).catch(()=>{});
      reconnect.current();
      void refresh().catch(()=>{});
    },EXPECT_UPDATE_MS);
  },[refresh]);
  return {preview,error,connected,updatedAt,refresh,expectUpdate};
}
const EXPECT_UPDATE_MS=3000;

export function useStoredState<T>(key:string,initial:T):[T,(value:T)=>void] {
  const [value,setValue]=useState<T>(()=>{
    try {const raw=localStorage.getItem(key);return raw===null?initial:JSON.parse(raw) as T;} catch {return initial;}
  });
  useEffect(()=>{
    try {const raw=localStorage.getItem(key);setValue(raw===null?initial:JSON.parse(raw) as T);} catch {setValue(initial);}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key]);
  return [value,(next:T)=>{setValue(next);try{localStorage.setItem(key,JSON.stringify(next));}catch{}}];
}

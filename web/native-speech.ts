import { useEffect, useRef, useState } from "react";
import type { VoiceState } from "./voice";

// Inside the afkterm iPhone app, the voice button uses Apple's speech
// recognition on the phone instead of recording for whisper on the Mac. The app
// sets window.afktermNative and listens on the afktermSpeech message handler
// (ios/Afkterm/App/SpeechBridge.swift); results come back as afkterm-speech events.
type Event=
  | {type:"started"}
  | {type:"level";level:number}
  | {type:"partial";text:string}
  | {type:"final";text:string}
  | {type:"error";message:string};
type Handler={postMessage(body:unknown):void};
const handler=()=>(window as unknown as {webkit?:{messageHandlers?:{afktermSpeech?:Handler}}}).webkit?.messageHandlers?.afktermSpeech;
export const nativeSpeech=()=>!!(window as unknown as {afktermNative?:{speech?:boolean}}).afktermNative?.speech && !!handler();

export function useNativeVoice(onError:(message:string)=>void) {
  const [state,setState]=useState<VoiceState>("idle");
  const [level,setLevel]=useState(0);
  const [seconds,setSeconds]=useState(0);
  const [partial,setPartial]=useState("");
  const started=useRef(0);
  // The stop() waiting for the final words.
  const waiting=useRef<((text:string)=>void)|null>(null);
  const report=useRef(onError);report.current=onError;

  useEffect(()=>{
    const on=(e:globalThis.Event)=>{
      const d=(e as CustomEvent<Event>).detail;
      if(d.type==="started"){setState(s=>s==="idle"?s:"recording");}
      else if(d.type==="level")setLevel(d.level);
      else if(d.type==="partial")setPartial(d.text);
      else if(d.type==="final"){const done=waiting.current;waiting.current=null;setState("idle");setLevel(0);done?.(d.text.trim());}
      else if(d.type==="error"){
        const done=waiting.current;waiting.current=null;
        setState("idle");setLevel(0);setPartial("");
        report.current(d.message);done?.("");
      }
    };
    window.addEventListener("afkterm-speech",on);
    return ()=>{window.removeEventListener("afkterm-speech",on);handler()?.postMessage({action:"cancel"});};
  },[]);
  // The timer, while listening.
  useEffect(()=>{
    if(state!=="recording")return;
    const t=setInterval(()=>setSeconds(Math.floor((Date.now()-started.current)/1000)),250);
    return ()=>clearInterval(t);
  },[state]);

  async function start() {
    if(state!=="idle")return;
    started.current=Date.now();
    setSeconds(0);setLevel(0);setPartial("");setState("recording");
    handler()?.postMessage({action:"start"});
  }
  function cancel() {
    handler()?.postMessage({action:"cancel"});
    const done=waiting.current;waiting.current=null;done?.("");
    setState("idle");setLevel(0);setPartial("");
  }
  // Resolves to what was said, or "" if nothing was.
  function stop():Promise<string> {
    if(state==="idle" && !waiting.current)return Promise.resolve("");
    if(Date.now()-started.current<500){cancel();return Promise.resolve("");}
    setState("transcribing");
    return new Promise<string>(resolve=>{
      waiting.current=text=>{
        setPartial("");
        if(!text)report.current("Didn't catch that. Try again a little closer to the mic.");
        resolve(text);
      };
      handler()?.postMessage({action:"stop"});
    });
  }
  return {state,level,seconds,partial,start,stop,cancel,wake:()=>{}};
}

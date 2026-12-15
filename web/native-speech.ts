import { useEffect, useRef, useState } from "react";
import type { VoiceState } from "./voice";

// Inside the afkterm iPhone app, the voice button uses Apple's speech
// recognition on the phone instead of recording for whisper on the Mac. The app
// sets window.afktermNative and listens on the afktermSpeech message handler
// (ios/Afkterm/App/SpeechBridge.swift); results come back as afkterm-speech events.
//
// The words heard so far are always in `partial`, so the composer can keep them in
// the message box while you talk. When Apple's recognition stops by itself partway
// (after a pause, or an error), the words so far are kept and listening starts again.
type Event=
  | {type:"started"}
  | {type:"level";level:number}
  | {type:"partial";text:string}
  | {type:"final";text:string}
  | {type:"error";message:string}
  | {type:"released"}
  | {type:"note";text:string};
type Handler={postMessage(body:unknown):void};
const handler=()=>(window as unknown as {webkit?:{messageHandlers?:{afktermSpeech?:Handler}}}).webkit?.messageHandlers?.afktermSpeech;
export const nativeSpeech=()=>!!(window as unknown as {afktermNative?:{speech?:boolean}}).afktermNative?.speech && !!handler();

// Turns the app's recording audio session off before speech plays. While it's on,
// playback is quiet, and it used to turn off 8 seconds after listening stopped, so a
// reply got loud partway through. Waits for the app to say it's done, briefly; apps
// older than version 2 don't answer.
export function releaseNativeAudio():Promise<void> {
  const native=(window as unknown as {afktermNative?:{version?:number}}).afktermNative;
  if(!nativeSpeech() || (native?.version ?? 1)<2)return Promise.resolve();
  return new Promise(resolve=>{
    const timer=setTimeout(done,300);
    function on(e:globalThis.Event){if((e as CustomEvent).detail?.type==="released")done();}
    function done(){clearTimeout(timer);window.removeEventListener("afkterm-speech",on);resolve();}
    window.addEventListener("afkterm-speech",on);
    handler()?.postMessage({action:"release"});
  });
}

// Tells the app hands-free is on or off. While it's on, the app keeps the mic and
// the audio session on when it goes to the background. Older apps ignore it.
export function holdNativeAudio(on:boolean) {
  if(nativeSpeech())handler()?.postMessage({action:"hold",on});
}

const join=(a:string,b:string)=>[a.trim(),b.trim()].filter(Boolean).join(" ");
// Recognition sometimes starts its transcript over after a pause. A new partial much
// shorter than the last one, and not its beginning, is a new stretch of speech.
export const startedOver=(last:string,next:string)=>
  last.length>20 && next.length<last.length/2 && !last.toLowerCase().startsWith(next.toLowerCase().slice(0,12));
// Restarts in a row with nothing heard before giving up (a mic that isn't working).
const MAX_EMPTY_RESTARTS=3;
// How long to wait after the last word before treating it as the end. A sentence that
// ends with a full stop, a question mark or an exclamation mark can end sooner than a
// phrase left hanging, where you may be thinking of what comes next.
export const PAUSE_MS=1300, SENTENCE_PAUSE_MS=800;
export const pauseAfter=(words:string,pauseMs=PAUSE_MS)=>/[.!?]["')\]]*$/.test(words.trim())?Math.min(pauseMs,SENTENCE_PAUSE_MS):pauseMs;
// How long stop() waits for the last words before going with what it has.
const STOP_WAIT_MS=4000;

// While hands-free listens with the phone's recognition, the composer's voice button
// leaves the bridge's events alone.
let handsFreeListening=false;

// One utterance for hands-free: listens until you pause, and resolves to what you
// said, or null when nothing was said for `idleMs` or it was called off.
export function listenNative({signal,pauseMs=PAUSE_MS,idleMs=30000,maxMs=60000,onWords,onLevel,onStep}:{
  signal:AbortSignal;pauseMs?:number;idleMs?:number;maxMs?:number;onWords:(text:string)=>void;onLevel:(level:number)=>void;
  // For the log: "pause" when you stop talking, "final" when the last words are in.
  onStep?:(step:"pause"|"final",ms:number)=>void;
}):Promise<string|null> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return resolve(null);
    handsFreeListening=true;
    let earlier="", current="", stopping=false, emptyRestarts=0;
    let pause:ReturnType<typeof setTimeout>|undefined, giveUp:ReturnType<typeof setTimeout>|undefined;
    let lastWords=0, stoppedAt=0;
    const heard=()=>join(earlier,current);
    const idle=setTimeout(()=>{if(!heard())end(null,"cancel");},idleMs);
    const max=setTimeout(()=>finishUp(),maxMs);
    function end(result:string|null|Error,post?:"cancel") {
      clearTimeout(idle);clearTimeout(max);clearTimeout(pause);clearTimeout(giveUp);
      window.removeEventListener("afkterm-speech",on);
      signal.removeEventListener("abort",abort);
      if(post)handler()?.postMessage({action:post});
      handsFreeListening=false;
      if(result instanceof Error)reject(result);else resolve(result);
    }
    function abort(){end(null,"cancel");}
    // You paused: ask for the last words, and go with what's heard if they don't come.
    function finishUp() {
      if(stopping)return;
      stopping=true;stoppedAt=Date.now();
      onStep?.("pause",stoppedAt-lastWords);
      handler()?.postMessage({action:"stop"});
      giveUp=setTimeout(()=>end(heard() || null,"cancel"),3000);
    }
    function on(e:globalThis.Event) {
      const d=(e as CustomEvent<Event>).detail;
      if(d.type==="level")onLevel(d.level);
      else if(d.type==="partial"){
        if(stopping)return;
        if(startedOver(current,d.text))earlier=join(earlier,current);
        const before=heard();
        current=d.text;
        if(heard()!==before){
          onWords(heard());
          lastWords=Date.now();
          clearTimeout(pause);
          if(heard())pause=setTimeout(finishUp,pauseAfter(heard(),pauseMs));
        }
      }
      else if(d.type==="final"){
        if(d.text.trim())current=d.text;
        if(stopping)onStep?.("final",Date.now()-stoppedAt);
        if(heard())end(heard());
        else if(stopping)end(null);
        // Recognition stopped by itself before you said anything: listen again.
        else if(++emptyRestarts<=MAX_EMPTY_RESTARTS)handler()?.postMessage({action:"start"});
        else end(null);
      }
      else if(d.type==="error"){
        if(heard())end(heard(),"cancel");
        else if(/^Listening stopped/.test(d.message) && ++emptyRestarts<=MAX_EMPTY_RESTARTS)handler()?.postMessage({action:"start"});
        else end(new Error(d.message),"cancel");
      }
    }
    window.addEventListener("afkterm-speech",on);
    signal.addEventListener("abort",abort);
    handler()?.postMessage({action:"start"});
  });
}

export function useNativeVoice(onError:(message:string)=>void) {
  const [state,setState]=useState<VoiceState>("idle");
  const [level,setLevel]=useState(0);
  const [seconds,setSeconds]=useState(0);
  const [partial,setPartial]=useState("");
  const started=useRef(0);
  // Refs hold the truth, so handlers and stop() never act on a stale render.
  const phase=useRef<VoiceState>("idle");
  const earlier=useRef("");   // words from stretches that recognition already finished
  const current=useRef("");   // the stretch being recognized now
  const emptyRestarts=useRef(0);
  const waiting=useRef<((text:string)=>void)|null>(null);
  const deadline=useRef(0);
  const report=useRef(onError);report.current=onError;

  const heard=()=>join(earlier.current,current.current);
  const enter=(s:VoiceState)=>{phase.current=s;setState(s);if(s==="idle")setLevel(0);};
  const post=(body:unknown)=>handler()?.postMessage(body);

  // Ends the recording and hands what was heard to the waiting stop(), if any.
  const finish=()=>{
    clearTimeout(deadline.current);
    const done=waiting.current;waiting.current=null;
    const text=heard();
    earlier.current="";current.current="";
    enter("idle");
    done?.(text);
  };
  // Recognition stopped by itself while you're still talking: keep the words, listen again.
  const restart=(message?:string)=>{
    earlier.current=heard();current.current="";
    if(!earlier.current && ++emptyRestarts.current>MAX_EMPTY_RESTARTS){
      finish();
      if(message)report.current(message);
      return;
    }
    post({action:"start"});
  };

  useEffect(()=>{
    const on=(e:globalThis.Event)=>{
      if(handsFreeListening)return;
      const d=(e as CustomEvent<Event>).detail;
      if(d.type==="started"){if(phase.current==="idle")post({action:"cancel"});}
      else if(d.type==="level")setLevel(d.level);
      else if(d.type==="partial"){
        if(phase.current==="idle")return;
        if(startedOver(current.current,d.text))earlier.current=join(earlier.current,current.current);
        current.current=d.text;
        if(d.text.trim())emptyRestarts.current=0;
        setPartial(heard());
      }
      else if(d.type==="final"){
        if(phase.current==="idle")return;
        if(d.text.trim())current.current=d.text;
        setPartial(heard());
        if(waiting.current)finish();
        else restart();
      }
      else if(d.type==="error"){
        if(phase.current==="idle")return;
        if(waiting.current){finish();return;}
        // "Listening stopped…" is recognition giving up mid-recording; anything else
        // (permission, no recognizer) won't fix itself by trying again.
        if(/^Listening stopped/.test(d.message))restart(d.message);
        else {const words=heard();finish();if(!words)report.current(d.message);}
      }
    };
    window.addEventListener("afkterm-speech",on);
    return ()=>{window.removeEventListener("afkterm-speech",on);post({action:"cancel"});};
  },[]);
  // The timer, while listening.
  useEffect(()=>{
    if(state!=="recording")return;
    const t=setInterval(()=>setSeconds(Math.floor((Date.now()-started.current)/1000)),250);
    return ()=>clearInterval(t);
  },[state]);

  async function start() {
    if(phase.current!=="idle")return;
    started.current=Date.now();
    earlier.current="";current.current="";emptyRestarts.current=0;
    setSeconds(0);setLevel(0);setPartial("");enter("recording");
    // A small buzz once it's really recording, so you know when to talk.
    post({action:"start",buzz:true});
  }
  function cancel() {
    post({action:"cancel"});
    clearTimeout(deadline.current);
    const done=waiting.current;waiting.current=null;done?.("");
    earlier.current="";current.current="";
    enter("idle");setPartial("");
  }
  // Resolves to everything that was said, or "" if nothing was.
  function stop():Promise<string> {
    if(phase.current==="idle")return Promise.resolve("");
    if(Date.now()-started.current<500 && !heard()){cancel();return Promise.resolve("");}
    const previous=waiting.current;
    enter("transcribing");
    return new Promise<string>(resolve=>{
      waiting.current=text=>{previous?.(text);resolve(text);};
      deadline.current=window.setTimeout(finish,STOP_WAIT_MS);
      post({action:"stop"});
    });
  }
  return {state,level,seconds,partial,start,stop,cancel,wake:()=>{}};
}

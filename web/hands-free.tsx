import { useEffect, useRef, useState } from "react";
import { agentName, api, errorMessage, useStoredState, type ClaudeView } from "./api";
import { activity, command, groupParts, heardNothing, newSpeech, reached, speechParts, type Speech, type SpeechState, userIds, withHandsFreeNote } from "./speech-text";
import { SpeechDetector } from "./speech-detector";
import { holdNativeAudio, listenNative, nativeSpeech, releaseNativeAudio } from "./native-speech";
import { answerPrompt, answerQuestion, describePrompt, describeQuestion, fullLabel, pendingPlan, plainLabel, promptDetails, questionDetails, questionHint, reviewAnswers, type Reply } from "./voice-answer";
import type { Prompt, Question, QuestionAnswer } from "./api";

// Hands-free: talk to Claude in one tab and hear its replies. While Claude isn't
// speaking, the mic listens; a pause ends what you said, and it's sent. In the iPhone
// app the phone's own recognition writes it down as you talk; in a browser, Whisper
// on the Mac does. When Claude's turn ends, its reply is read aloud in parts, with
// the sentence being read shown large enough to glance at. When Claude asks
// something (a question, a permission, a plan), it's read out with its options and
// what you say back answers it.

// How long a reply must hold still before it's read: long enough that Claude's next
// words, a tool call or the end of its turn can arrive first. It was 1.5 seconds,
// which was most of what the app itself added to the wait.
const SETTLE=400;

// iOS only lets a page make sound or speak after a tap, so this runs in the tap
// that turns hands-free on.
let audio:AudioContext|null=null;
export function unlockAudio() {
  audio??=new AudioContext();
  void audio.resume().catch(()=>{});
  // A silent buffer and an empty utterance, so both kinds of playback are allowed later.
  try {const s=audio.createBufferSource();s.buffer=audio.createBuffer(1,1,22050);s.connect(audio.destination);s.start();} catch {}
  try {speechSynthesis.cancel();speechSynthesis.speak(new SpeechSynthesisUtterance(""));} catch {}
}
export const handsFreeSupported=()=>!!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder!=="undefined" && "speechSynthesis" in window;

function beep(freqs:number[],ms=90) {
  if(!audio)return;
  let at=audio.currentTime;
  for(const freq of freqs){
    const osc=audio.createOscillator(), gain=audio.createGain();
    osc.frequency.value=freq;gain.gain.setValueAtTime(.0001,at);
    gain.gain.exponentialRampToValueAtTime(.15,at+.01);gain.gain.exponentialRampToValueAtTime(.0001,at+ms/1000);
    osc.connect(gain).connect(audio.destination);osc.start(at);osc.stop(at+ms/1000+.02);
    at+=ms/1000;
  }
}
// iOS stops a backgrounded page unless it's playing sound, so while hands-free is in
// the background the page plays noise too faint to hear (about -66 dBFS). Pure
// silence doesn't count as playing.
let keepAlive:AudioBufferSourceNode|null=null;
function startKeepAlive():boolean {
  if(!audio || keepAlive)return !!keepAlive;
  try {
    const buffer=audio.createBuffer(1,audio.sampleRate*2,audio.sampleRate);
    const data=buffer.getChannelData(0);
    for(let i=0;i<data.length;i++)data[i]=(Math.random()*2-1)*.0005;
    const source=audio.createBufferSource();source.buffer=buffer;source.loop=true;
    source.connect(audio.destination);source.start();
    keepAlive=source;
    return true;
  } catch {return false;}
}
function stopKeepAlive() {
  try {keepAlive?.stop();} catch {}
  keepAlive=null;
}

const sentSound=()=>beep([660,880]), missedSound=()=>beep([440,330],120), errorSound=()=>beep([300,220],160);
// You said stop: a clear falling pair, unlike any other sound here.
const stopSound=()=>beep([784,392],110);
// While Claude works: a spoken word on what it's doing after this long with
// nothing said, then again after the longer gap.
const FIRST_STATUS_MS=12000, STATUS_EVERY_MS=60000;

// The Mac's voice when it's set up, asked once per app load.
let macVoice:Promise<boolean>|null=null;
const hasMacVoice=()=>macVoice??=api.me().then(me=>!!me.speech,()=>{macVoice=null;return false;});

// The phone's best English voice: one you downloaded (Premium, then Enhanced) beats the default.
function phoneVoice() {
  const voices=speechSynthesis.getVoices().filter(v=>/^en[-_]/i.test(v.lang));
  const rank=(v:SpeechSynthesisVoice)=>(/premium/i.test(v.voiceURI+v.name)?0:/enhanced/i.test(v.voiceURI+v.name)?1:2)+(/^en[-_]US/i.test(v.lang)?0:.5);
  return voices.sort((a,b)=>rank(a)-rank(b))[0];
}
async function speakOnPhone(text:string,signal:AbortSignal,started?:()=>void):Promise<void> {
  if(signal.aborted)return;
  await releaseNativeAudio();
  return new Promise(resolve=>{
    if(signal.aborted)return resolve();
    const u=new SpeechSynthesisUtterance(text);
    const voice=phoneVoice();if(voice){u.voice=voice;u.lang=voice.lang;}
    // iOS sometimes never fires `end`, so give up after the time the words should take.
    const timer=setTimeout(done,text.split(/\s+/).length*600+4000);
    function done(){clearTimeout(timer);signal.removeEventListener("abort",abort);resolve();}
    function abort(){speechSynthesis.cancel();done();}
    u.onend=done;u.onerror=done;u.onstart=()=>started?.();
    signal.addEventListener("abort",abort);
    speechSynthesis.speak(u);
  });
}
async function play(data:ArrayBuffer,signal:AbortSignal,started?:()=>void) {
  if(!audio || signal.aborted)return;
  await releaseNativeAudio();
  // The phone's recognition takes over the audio session while it listens, which
  // can leave the page's audio paused.
  await audio.resume().catch(()=>{});
  const buffer=await audio.decodeAudioData(data);
  if(signal.aborted)return;
  if(audio.state!=="running")throw new Error("audio paused");
  await new Promise<void>(resolve=>{
    const source=audio!.createBufferSource();source.buffer=buffer;source.connect(audio!.destination);
    const timer=setTimeout(done,buffer.duration*1000+2000);
    function done(){clearTimeout(timer);signal.removeEventListener("abort",abort);resolve();}
    function abort(){try{source.stop();}catch{}done();}
    source.onended=done;
    signal.addEventListener("abort",abort);
    started?.();
    source.start();
  });
}

const sentences=(part:string)=>part.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map(s=>s.trim()).filter(Boolean) ?? [part];

export type Phase="listening"|"hearing"|"transcribing"|"speaking"|"waiting-on-you"|"error";
// `asking` is what Claude is asking, shown with its `choices` while you answer.
interface Display {phase:Phase;level:number;heard:string;sentence:string;before:string;note:string;error:string;asking:string;choices:string[];doing:string}

// Something on screen waiting for your answer.
type Decision={kind:"question";q:Question}|{kind:"prompt";p:Prompt}|{kind:"menu"};
function decisionOf(view:ClaudeView|undefined):Decision|null {
  if(view?.question)return {kind:"question",q:view.question};
  if(view?.prompt)return {kind:"prompt",p:view.prompt};
  return view?.menu?{kind:"menu"}:null;
}
// Changes when what's asked changes: a new question, another tab, an answer checked.
function decisionKey(d:Decision|null) {
  if(!d)return "";
  if(d.kind==="question")return `q:${d.q.prompt}:${!!d.q.review}:${d.q.tabs.map(t=>+t.answered).join("")}:${d.q.options.map(o=>+o.checked).join("")}`;
  return d.kind==="prompt"?`p:${d.p.text}`:"menu";
}

// The last thing Claude said in its own words, once its turn is over.
function reply(view:ClaudeView|undefined) {
  if(!view || view.working || view.prompt || view.question || view.menu)return null;
  const last=view.messages.findLast(m=>m.role!=="tool");
  return last?.role==="assistant"?last:null;
}

class Loop {
  closed=false;
  view?:ClaudeView;
  private heard:SpeechState={spoken:new Map(),finished:new Set()};
  private queue:Speech[]=[];
  private signature="";
  private startedAt=Date.now();
  private more:string[]=[];
  private lastParts:string[]=[];
  private listening:AbortController|null=null;
  private talking=false;
  private speaking:AbortController|null=null;
  private wake?:()=>void;
  private detector=new SpeechDetector();
  private loggedFloor=false;
  private settle?:ReturnType<typeof setTimeout>;
  private lock:WakeLockSentinel|null=null;
  private events:string[]=[];
  private flush?:ReturnType<typeof setInterval>;
  private decision="";
  private changed=new Set<()=>void>();
  private ticker?:ReturnType<typeof setInterval>;
  private quietSince=Date.now();
  private lastStatus=0;
  private doing="";
  // When you last sent something that nothing has answered yet, and when the
  // conversation was last read over a plain request.
  private waitingSince=0;
  // For the log: when the last message went out, and when a reply was queued to be read.
  private sentAt=0;
  private queuedAt=0;
  private lastRefresh=0;
  constructor(private hooks:{
    send:(text:string,now?:boolean)=>Promise<void>;stop:()=>void;exit:()=>void;bargeIn:()=>boolean;show:(d:Partial<Display>)=>void;
    // Press Enter in Claude's box, and read the conversation again over a plain request.
    submit:()=>void;refresh:()=>Promise<void>;
    answer:(prompt:string,answer:QuestionAnswer)=>Promise<boolean>;choose:(p:Prompt,key:string)=>Promise<boolean>;
  }){}
  private get agent(){return agentName(this.view?.agent);}

  // A trail of what happened, sent to the Mac's log: names and sizes, never words.
  private log(event:string) {
    this.events.push(`${new Date().toISOString().slice(11,23)} ${event}`.slice(0,120));
    if(this.events.length>=40)this.send();
  }
  private send() {
    if(!this.events.length)return;
    const events=this.events;this.events=[];
    void api.handsFreeLog(events).catch(()=>{});
  }

  start(view:ClaudeView|undefined) {
    void api.warmVoice();
    this.view=view;
    this.decision=decisionKey(decisionOf(view));
    // Only what Claude says from now on is read.
    for(const m of view?.messages ?? [])if(m.role==="assistant")this.heard.finished.add(m.id);
    this.log(`start working=${!!view?.working} messages=${view?.messages.length ?? 0} app=${nativeSpeech()} talk-over=${this.hooks.bargeIn()}`);
    void this.keepAwake();
    document.addEventListener("visibilitychange",this.visible);
    window.addEventListener("afkterm-speech",this.appNote);
    holdNativeAudio(true);
    this.flush=setInterval(()=>this.send(),4000);
    this.ticker=setInterval(()=>this.whileWorking(),500);
    // Loads the Mac's voice now, so the first reply doesn't wait for it.
    void hasMacVoice().then(mac=>{if(mac)void api.speak("Ready.").catch(()=>{});});
    void this.run();
  }
  close() {
    this.log("exit");this.send();
    this.closed=true;clearTimeout(this.settle);clearInterval(this.flush);clearInterval(this.ticker);
    this.listening?.abort();this.speaking?.abort();
    document.removeEventListener("visibilitychange",this.visible);
    window.removeEventListener("afkterm-speech",this.appNote);
    holdNativeAudio(false);stopKeepAlive();
    void this.lock?.release().catch(()=>{});
    this.wake?.();
  }
  private visible=()=>{
    this.log(`visibility ${document.visibilityState}`);
    if(document.visibilityState==="visible"){stopKeepAlive();void this.keepAwake();}
    else this.log(`keep-alive ${startKeepAlive()?"playing":"failed"} audio=${audio?.state ?? "none"}`);
    this.send();
  };
  // What the iPhone app reports about the mic in the background.
  private appNote=(e:globalThis.Event)=>{
    const d=(e as CustomEvent<{type?:string;text?:string}>).detail;
    if(d?.type==="note")this.log(`ios ${d.text ?? ""}`);
  };
  private async keepAwake() {
    try {this.lock=await navigator.wakeLock?.request("screen") ?? null;} catch {}
  }

  // Claude's words count once the transcript has held still for a moment.
  update(view:ClaudeView|undefined) {
    this.view=view;
    const last=view?.messages.findLast(m=>m.role==="assistant");
    const signature=`${last?.id}:${last?.text.length}:${reply(view)?.id}`;
    if(signature!==this.signature){
      this.signature=signature;clearTimeout(this.settle);
      this.settle=setTimeout(()=>this.collect(),SETTLE);
    }
    // Something new to answer, or answered on the screen: stop listening for the old one.
    const decision=decisionKey(decisionOf(view));
    if(decision!==this.decision){
      this.decision=decision;
      if(!this.talking)this.listening?.abort();
      if(!view?.menu)this.wake?.();
    }
    for(const f of this.changed)f();
  }
  // Waits for the screen to show something else after an answer, up to `ms`.
  private until(done:()=>boolean,ms=5000) {
    return new Promise<void>(resolve=>{
      const check=()=>{if(done() || this.closed){clearTimeout(timer);this.changed.delete(check);resolve();}};
      const timer=setTimeout(()=>{this.changed.delete(check);resolve();},ms);
      this.changed.add(check);check();
    });
  }
  private collect() {
    // The view open when hands-free started can be a moment behind the transcript,
    // so whatever shows up in the first few seconds is old, not new.
    if(Date.now()<this.startedAt+4000){
      for(const m of this.view?.messages ?? [])if(m.role==="assistant")this.heard.finished.add(m.id);
      return;
    }
    const items=newSpeech(this.view?.messages ?? [],reply(this.view)?.id ?? null,this.heard);
    if(!items.length)return;
    this.waitingSince=0;
    // A newer update replaces one that hasn't been read yet.
    this.queue=[...this.queue.filter(q=>q.final || !items.some(i=>!i.final)),...items];
    const after=this.sentAt?` after=${Date.now()-this.sentAt}ms`:"";
    this.sentAt=0;this.queuedAt=Date.now();
    for(const i of items)this.log(`${i.final?"reply":"update"} sentences=${i.sentences.length} talking=${this.talking}${after}`);
    // Interrupt listening, unless you're in the middle of saying something.
    if(!this.talking)this.listening?.abort();
  }
  // While Claude works and nobody's talking: show what it's doing,
  // and after a long quiet stretch say it out loud.
  private whileWorking() {
    const view=this.view, now=Date.now();
    // The live connection to the Mac can go quiet without the phone noticing, most
    // often when the signal drops. If nothing has come back after you sent something,
    // ask for the conversation directly instead of waiting on it.
    if(this.waitingSince){
      if(now-this.waitingSince>90000)this.waitingSince=0;
      else if(now-this.waitingSince>=5000 && now-this.lastRefresh>=5000){this.lastRefresh=now;this.log("refresh");void this.hooks.refresh().catch(()=>{});}
    }
    // Waiting on an answer counts as working even when the screen doesn't show it.
    const working=(!!view?.working || this.waitingSince>0) && !view?.prompt && !view?.question;
    const doing=working && view?.working?activity(view?.messages ?? []):"";
    if(doing!==this.doing){this.doing=doing;this.hooks.show({doing});}
    if(!working || this.speaking || this.talking){this.quietSince=now;return;}
    const quiet=now-this.quietSince;
    if(quiet>=FIRST_STATUS_MS && now-this.lastStatus>=STATUS_EVERY_MS && !this.queue.length){
      this.lastStatus=now;
      this.log("status");
      this.queue.push({id:`status:${now}`,sentences:[`Still working.${doing?` ${doing}.`:""}`],final:false});
      this.listening?.abort();
    }
  }
  // Tapping the screen while Claude is speaking skips the rest.
  skip() {if(this.speaking){this.log("skip");this.more=[];this.speaking.abort();}}

  private async run() {
    while(!this.closed){
      try {
        const next=this.queue.shift();
        if(next){
          if(!this.hooks.bargeIn()){await this.sayItem(next);continue;}
          // Talking over Claude: listen while it speaks, and stop it when you start.
          const speaking=this.sayItem(next);
          const clip=await this.listen(true);
          await speaking;
          if(clip)await this.handle(await this.transcribe(clip));
          continue;
        }
        const decision=decisionOf(this.view);
        if(decision?.kind==="menu"){
          this.hooks.show({phase:"waiting-on-you",asking:"",choices:[]});
          this.log("waiting-on-you menu");
          await this.sayOnce(`${this.agent} is showing a menu that can't be read out. Answer it on the screen.`);
          if(this.view?.menu && !this.view.prompt && !this.view.question)await new Promise<void>(resolve=>{this.wake=resolve;});
          this.wake=undefined;continue;
        }
        if(decision)await this.announce(decision);
        else this.hooks.show({asking:"",choices:[]});
        const text=await this.hear();
        if(text!==null)await this.handle(text);
      } catch(e) {
        errorSound();
        this.log(`error ${errorMessage(e).slice(0,80)}`);
        if(!this.noMacVoice && nativeSpeech() && /Voice input isn't set up/.test(errorMessage(e))){
          this.noMacVoice=true;
          this.log("talk-over off: no whisper on the Mac, using the phone's listening");
          await this.sayOnce("Talk over needs voice input set up on the Mac, so I'm listening on the phone instead. Say that again.");
          continue;
        }
        if(e instanceof DOMException && e.name==="NotAllowedError"){
          this.hooks.show({phase:"error",error:"Microphone access was denied. Allow it for this site, then turn hands-free on again."});
          return;
        }
        // The app's speech recognition or microphone is turned off in Settings.
        if(/is off for afkterm/.test(errorMessage(e))){this.hooks.show({phase:"error",error:errorMessage(e)});return;}
        this.hooks.show({phase:"error",error:errorMessage(e)});
        await new Promise(r=>setTimeout(r,3000));
      }
    }
  }

  private sayItem(item:Speech) {
    if(!item.final)return this.say([item.sentences.join(" ")],false);
    const parts=groupParts(item.sentences);
    if(parts.length)this.lastParts=parts;
    return this.say(parts);
  }
  // Reads the first part sentence by sentence, then offers the rest.
  private async say(parts:string[],offerMore=true) {
    if(!parts.length)return;
    const controller=this.speaking=new AbortController();
    const signal=controller.signal;
    const lines=sentences(parts[0]);
    const mac=await hasMacVoice();
    this.log(`speak voice=${mac?"mac":"phone"} sentences=${lines.length} parts=${parts.length}`);
    // The Mac's audio for the next sentence is fetched while this one plays.
    const fetched=new Map<number,Promise<ArrayBuffer|null>>();
    const fetchLine=(i:number)=>{
      if(!mac || i>=lines.length)return;
      if(!fetched.has(i))fetched.set(i,api.speak(lines[i],signal).catch(e=>{this.log(`mac-voice-failed ${errorMessage(e).slice(0,60)}`);return null;}));
    };
    fetchLine(0);fetchLine(1);
    // The first sound of a reply, timed from when it was ready to be read.
    const started=()=>{if(this.queuedAt){this.log(`first-audio ${Date.now()-this.queuedAt}ms`);this.queuedAt=0;}};
    for(const [i,line] of lines.entries()){
      if(signal.aborted)break;
      this.hooks.show({phase:"speaking",sentence:line,before:i?lines[i-1]:"",note:""});
      fetchLine(i+1);fetchLine(i+2);
      const data=mac?await fetched.get(i):null;
      if(data)await play(data,signal,started).catch(()=>speakOnPhone(line,signal,started));
      else await speakOnPhone(line,signal,started);
    }
    if(offerMore)this.more=signal.aborted?[]:parts.slice(1);
    if(offerMore && this.more.length){
      this.hooks.show({sentence:"There's more. Want to hear it?",before:lines.at(-1) ?? ""});
      const offer="There's more. Want to hear it?";
      const data=mac?await api.speak(offer,signal).catch(()=>null):null;
      if(data)await play(data,signal).catch(()=>{});else await speakOnPhone(offer,signal);
    }
    if(this.speaking===controller)this.speaking=null;
    this.log(`speak-done aborted=${signal.aborted} more=${this.more.length}`);
  }
  private asked=new Set<string>();
  private async sayOnce(text:string) {
    const key=decisionKey(decisionOf(this.view)) || text;
    if(this.asked.has(key))return;
    this.asked.add(key);
    this.hooks.show({sentence:text,before:""});
    this.speaking=new AbortController();
    await speakOnPhone(text,this.speaking.signal);
    this.speaking=null;
  }

  private async transcribe(clip:Blob) {
    this.hooks.show({phase:"transcribing",note:""});
    const text=(await api.transcribe(clip)).text.trim();
    this.log(`transcribed chars=${text.length}`);
    return text;
  }
  // The phone's recognition in the app, unless you talk over Claude: that needs the
  // mic open while it speaks, with echo cancelling, which the browser's recording has.
  // Talk over records for whisper on the Mac; without it set up there, the phone listens instead.
  private native() {return nativeSpeech() && (!this.hooks.bargeIn() || this.noMacVoice);}
  private noMacVoice=false;
  // One thing you say, as text: null when nothing was said or listening was called off.
  private async hear():Promise<string|null> {
    if(!this.native()){
      const clip=await this.listen();
      return clip?this.transcribe(clip):null;
    }
    this.hooks.show({phase:"listening",level:0});
    const controller=this.listening=new AbortController();
    try {
      const text=await listenNative({
        signal:controller.signal,
        onLevel:level=>this.hooks.show({level}),
        onStep:(step,ms)=>this.log(`${step==="pause"?"end-of-speech after":"final in"} ${ms}ms`),
        onWords:words=>{
          if(!this.talking){this.talking=true;this.log("onset");}
          this.hooks.show({phase:"hearing",heard:words,note:""});
        },
      });
      this.log(`heard chars=${text?.length ?? 0}`);
      return text;
    } finally {
      this.talking=false;
      if(this.listening===controller)this.listening=null;
    }
  }

  // Reads out what's being asked, once per question.
  private async announce(d:Exclude<Decision,{kind:"menu"}>) {
    const key=decisionKey(d);
    if(d.kind==="question")this.hooks.show({asking:d.q.review?"Ready to send your answers":d.q.prompt,choices:d.q.review?reviewAnswers(d.q):d.q.options.map((o,i)=>`${i+1}. ${plainLabel(o.label)}`)});
    else this.hooks.show({asking:d.p.question || `${this.agent} is asking`,choices:d.p.options.map(o=>`${o.key}. ${plainLabel(fullLabel(o))}`)});
    if(this.asked.has(key))return;
    this.asked.add(key);
    // "Yes" now answers the question, not an earlier offer to read more.
    this.more=[];
    this.hooks.show({heard:"",note:""});
    this.log(`asking ${d.kind}`);
    const plan=d.kind==="prompt" && !!pendingPlan(this.view?.messages ?? []);
    await this.speakText(d.kind==="question"?describeQuestion(d.q,this.agent):describePrompt(d.p,this.agent,plan));
  }
  private speakText(text:string) {return this.say([text],false);}

  private async handle(text:string) {
    if(!text || heardNothing(text)){
      // Say so, rather than going quietly back to listening.
      this.log(`dropped ${text?"noise":"empty"}`);
      missedSound();
      this.hooks.show({phase:"listening",note:"Didn't catch that. Say it again?"});
      return;
    }
    this.hooks.show({heard:text,sentence:"",before:""});
    const offeringMore=this.more.length>0;
    const said=command(text,offeringMore);
    if(said)this.log(`command ${said}`);
    if(said==="exit"){this.hooks.exit();return;}
    if(said==="stop"){await this.stopClaude();return;}
    if(said==="more"){await this.say(this.more);return;}
    if(said==="no-more"){this.more=[];return;}
    const decision=decisionOf(this.view);
    if(decision && decision.kind!=="menu"){await this.decide(decision,text);return;}
    if(said==="repeat"){await this.say(this.lastParts);return;}
    this.more=[];
    const busy=!!this.view?.working;
    // While Claude works, what you say steers it right away (Claude Code's "send now").
    // A single word could be a stray one from the room, so that waits its turn.
    const now=busy && text.trim().split(/\s+/).length>=2;
    const before=userIds(this.view?.messages ?? []);
    await this.hooks.send(withHandsFreeNote(text),now);
    this.log(`sent busy=${busy} now=${now}`);
    sentSound();
    this.waitingSince=this.sentAt=Date.now();
    // The Mac's voice may have gone to sleep during a long job; wake it while Claude works.
    void api.warmVoice();
    // While Claude is busy a message waits its turn, so it isn't in the conversation yet.
    if(!busy)void this.confirm(text,before);
    if(now)this.hooks.show({note:`Sent now. ${this.agent} will take it right away.`});
    else if(busy)this.hooks.show({note:`Sent. ${this.agent} will get to it when it finishes what it's doing.`});
  }

  // Makes sure what you said reached Claude. The message can land in Claude's box
  // without being sent; Enter sends it. If it still hasn't gone through, you're told.
  private async confirm(text:string,before:Set<string>) {
    const there=()=>reached(this.view?.messages ?? [],text,before);
    await this.until(there,1500);
    if(there() || this.closed)return;
    await this.hooks.refresh().catch(()=>{});
    await this.until(there,300);
    if(there() || this.closed)return;
    this.log("resubmit");
    this.hooks.submit();
    await this.until(there,2000);
    if(there() || this.closed){if(there())this.log("resubmit-worked");return;}
    await this.hooks.refresh().catch(()=>{});
    await this.until(there,800);
    if(there() || this.closed || this.view?.working)return;
    this.log("not-delivered");
    this.waitingSince=0;
    errorSound();
    this.hooks.show({note:"That didn't go through. Say it again?"});
    this.queue.push({id:`lost:${Date.now()}`,sentences:["That message didn't go through. Say it again."],final:false});
    this.listening?.abort();
  }

  // "Stop": everything here goes quiet, Claude gets Escape, and you hear whether it took.
  private async stopClaude() {
    this.queue=[];this.more=[];this.speaking?.abort();
    stopSound();
    const busy=!!this.view?.working;
    this.hooks.stop();
    this.log(`stop busy=${busy}`);
    if(!busy){this.hooks.show({note:"Stopped."});await this.speakText(`Stopped. ${this.agent} wasn't working on anything.`);return;}
    this.hooks.show({note:"Stopping…"});
    await this.until(()=>!this.view?.working,4000);
    if(this.view?.working){
      this.log("stop didn't take");
      this.hooks.show({note:`${this.agent} is still going. Say stop again.`});
      await this.speakText(`${this.agent} is still going. Say stop again.`);
      return;
    }
    // Claude's own "Interrupted" isn't worth reading back.
    for(const m of this.view?.messages ?? [])if(m.role==="assistant")this.heard.finished.add(m.id);
    this.hooks.show({note:"Stopped."});
    await this.speakText(`Stopped. What should ${this.agent} do instead?`);
  }

  // Your answer to a question or menu on screen.
  private async decide(d:Exclude<Decision,{kind:"menu"}>,text:string) {
    this.more=[];
    const plan=d.kind==="prompt"?pendingPlan(this.view?.messages ?? []):null;
    const reply:Reply=d.kind==="question"?answerQuestion(text,d.q):answerPrompt(text,d.p,!!plan);
    this.log(`answer ${reply.kind}`);
    if(reply.kind==="repeat"){this.asked.delete(decisionKey(d));return;}
    if(reply.kind==="details"){await this.speakText(d.kind==="question"?questionDetails(d.q):promptDetails(d.p));return;}
    if(reply.kind==="plan"){const parts=plan?speechParts(plan):[];if(parts.length)this.lastParts=parts;await this.say(parts);return;}
    if(reply.kind==="unclear"){missedSound();this.hooks.show({note:reply.hint});await this.speakText(reply.hint);return;}
    const key=decisionKey(d);
    let ok=true;
    if(reply.kind==="answer"){
      for(const a of reply.answers)if(!(ok=await this.hooks.answer(d.kind==="question"?d.q.prompt:"",a)))break;
    } else if(d.kind==="prompt")ok=await this.hooks.choose(d.p,reply.key);
    if(!ok){errorSound();await this.speakText("That didn't go through. Try again, or answer on the screen.");return;}
    sentSound();
    this.hooks.show({note:reply.said,asking:"",choices:[]});
    // Wait for the screen to move on, so the same question isn't read or answered twice.
    await this.until(()=>decisionKey(decisionOf(this.view))!==key);
    await this.speakText(reply.said);
    if(reply.kind==="choose" && reply.then){
      await this.until(()=>!this.view?.prompt);
      await this.hooks.send(withHandsFreeNote(reply.then));
      this.log("sent after-choice");
    }
  }

  // One utterance: the mic is on only while listening, so iOS plays Claude's
  // voice through the speaker rather than the earpiece.
  private async listen(overSpeech=false):Promise<Blob|null> {
    if(!overSpeech)this.hooks.show({phase:"listening",level:0});
    const controller=this.listening=new AbortController();
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
    try {
      if(controller.signal.aborted || this.closed)return null;
      audio??=new AudioContext();
      void audio.resume().catch(()=>{});
      const analyser=audio.createAnalyser();analyser.fftSize=1024;
      const source=audio.createMediaStreamSource(stream);source.connect(analyser);
      const recorder=new MediaRecorder(stream);
      const chunks:Blob[]=[];
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.start(250);
      const samples=new Float32Array(analyser.fftSize);
      const detector=this.detector;detector.reset();
      const spoke=await new Promise<boolean>(resolve=>{
        const finish=(v:boolean)=>{controller.signal.removeEventListener("abort",abort);resolve(v);};
        const abort=()=>finish(false);
        controller.signal.addEventListener("abort",abort);
        const calibrated=!!detector.floor;
        let wasSpeaking=overSpeech;
        const tick=()=>{
          if(controller.signal.aborted)return;
          analyser.getFloatTimeDomainData(samples);
          let sum=0;for(const v of samples)sum+=v*v;
          const speaking=!!this.speaking;
          const event=detector.push(Math.sqrt(sum/samples.length),Date.now(),speaking);
          if(wasSpeaking && !speaking)this.hooks.show({phase:"listening"});
          wasSpeaking=speaking;
          if(event!=="calibrating" && !calibrated && !this.loggedFloor){this.loggedFloor=true;this.log(`calibrated floor=${detector.floor.toFixed(4)}`);}
          if(!speaking)this.hooks.show({level:detector.level});
          if(event==="onset" && speaking){this.log("talked-over");this.more=[];this.speaking?.abort();}
          if(event==="onset"){this.talking=true;this.hooks.show({phase:"hearing",note:""});this.log("onset");}
          if(event==="pause" || event==="max"){this.log(`end ${event}`);return finish(true);}
          if(event==="idle")return finish(false);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const stopped=new Promise<void>(r=>{recorder.onstop=()=>r();});
      recorder.stop();await stopped;
      source.disconnect();
      const clip=spoke && chunks.length?new Blob(chunks,{type:recorder.mimeType}):null;
      if(spoke)this.log(`clip bytes=${clip?.size ?? 0} ms=${Date.now()-detector.talkingSince}`);
      return clip;
    } finally {
      this.talking=false;
      stream.getTracks().forEach(t=>t.stop());
      if(this.listening===controller)this.listening=null;
    }
  }
}

export function HandsFree({view,send,stop,exit,answer,choose,submit,refresh}:{
  view:ClaudeView|undefined;send:(text:string,now?:boolean)=>Promise<void>;stop:()=>void;exit:()=>void;submit:()=>void;refresh:()=>Promise<void>;
  answer:(prompt:string,answer:QuestionAnswer)=>Promise<boolean>;choose:(p:Prompt,key:string)=>Promise<boolean>;
}) {
  const name=agentName(view?.agent);
  const [d,setD]=useState<Display>({phase:"listening",level:0,heard:"",sentence:"",before:"",note:"",error:"",asking:"",choices:[],doing:""});
  const loop=useRef<Loop|null>(null);
  // Off by default: with the mic on, an iPhone without headphones plays speech
  // through the quiet earpiece. Fine in the car or with AirPods.
  const [talkOver,setTalkOver]=useStoredState("hands-free-talk-over",false);
  const hooks=useRef({send,stop,exit,talkOver,answer,choose,submit,refresh});hooks.current={send,stop,exit,talkOver,answer,choose,submit,refresh};
  useEffect(()=>{
    const l=new Loop({
      send:(t,now)=>hooks.current.send(t,now),stop:()=>hooks.current.stop(),exit:()=>hooks.current.exit(),bargeIn:()=>hooks.current.talkOver,
      answer:(p,a)=>hooks.current.answer(p,a),choose:(p,k)=>hooks.current.choose(p,k),
      submit:()=>hooks.current.submit(),refresh:()=>hooks.current.refresh(),
      show:p=>setD(d=>({...d,...(p.phase && p.phase!=="error"?{error:""}:{}),...p})),
    });
    loop.current=l;l.start(view);
    return ()=>l.close();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{loop.current?.update(view);},[view]);
  const working=!!view?.working;
  const listening=d.phase==="listening" || d.phase==="hearing";
  const asking=!!d.asking && d.phase!=="error" && d.phase!=="waiting-on-you";
  const label=d.phase==="error"?"Something went wrong"
    :d.phase==="speaking"?name
    :d.phase==="transcribing"?"Got it"
    :d.phase==="waiting-on-you"?`${name} needs you`
    :asking?`${name} is asking`
    :d.phase==="hearing"?"Listening"
    :working?`${name} is working`:"Listening";
  const hint=d.phase==="speaking"?(talkOver?"Talk to interrupt, or tap to skip":"Tap to skip")
    :d.phase==="waiting-on-you"?"Answer on screen, then hands-free carries on"
    :asking?`${view?.question?questionHint(view.question):view?.prompt?.options.some(o=>/^no\b/i.test(o.label))?"Say yes, no, or a number.":"Say a number."} “Repeat” reads it again.`
    :working?"Say “stop” to interrupt":"Pause when you're done";
  // The big text: what Claude is saying, else what you just said, else a note.
  const big=d.phase==="error"?d.error
    :d.phase==="speaking" || d.phase==="waiting-on-you"?d.sentence
    :d.phase==="transcribing"?"…"
    :d.note || d.heard;
  return <div className="handsfree" data-phase={d.phase} onClick={()=>loop.current?.skip()}>
    <div className="handsfree-top">
      <span className="handsfree-dot" />
      <span className="handsfree-label">{label}</span>
      <button type="button" className="handsfree-toggle" aria-pressed={talkOver} onClick={e=>{e.stopPropagation();setTalkOver(!talkOver);}}>Talk over: {talkOver?"on":"off"}</button>
      <button type="button" className="handsfree-exit" onClick={e=>{e.stopPropagation();exit();}}>Exit</button>
    </div>
    <div className="handsfree-words">
      {d.phase==="speaking" && d.before && <p className="handsfree-before">{d.before}</p>}
      {big && <p className="handsfree-big" data-who={d.phase==="speaking" || d.phase==="waiting-on-you"?"claude":d.note?"note":"you"}>{big}</p>}
      {d.phase==="listening" && !asking && working && <div className="handsfree-working" aria-live="polite">
        <span className="handsfree-bars" aria-hidden="true"><i /><i /><i /></span>
        <p>{d.doing || "Thinking"}…</p>
      </div>}
      {!big && listening && !asking && !working && <p className="handsfree-big handsfree-quiet">Talk to {name}</p>}
      {asking && <div className="handsfree-asking">
        {!big && <p className="handsfree-question">{d.asking}</p>}
        <ol className="handsfree-choices">{d.choices.map((c,i)=><li key={i}>{c}</li>)}</ol>
      </div>}
    </div>
    <div className="handsfree-bottom">
      <div className="handsfree-meter"><span style={{transform:`scaleX(${listening?Math.max(.02,d.level):0})`}} /></div>
      <p className="handsfree-hint">{hint}</p>
    </div>
  </div>;
}

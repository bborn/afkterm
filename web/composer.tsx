import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, errorMessage, type InputSkill, type Upload } from "./api";
import { CloseIcon, EditIcon, MicIcon, PlusIcon, SendIcon } from "./icons";
import { useVoice, useVoiceAvailable } from "./voice";
import { nativeSpeech } from "./native-speech";
import { HOLD_MS, pressEnd, slideCancels, type Press } from "./push-to-talk";
import { AttachmentTile, draggingFiles, kindOf, namedFile } from "./attachments";

// `preview` is a local copy of an image, shown until it's sent.
type Attachment = { id:string; name:string; upload?:Upload; error?:string; preview?:string };
const finePointer=()=>window.matchMedia("(pointer: fine)").matches;

// The message box. In Claude mode it sends one bracketed paste plus Enter, with
// attachment paths; in terminal mode it types the text and presses Enter.
export function Composer({sessionId,mode,agent="Claude",disabled,sendNow=false,sendClaude,sendText}:{
  agent?:string;
  // The agent is busy and can take a message right away (Claude's ctrl+enter).
  sendNow?:boolean;
  sessionId:string; mode:"claude"|"terminal"; disabled:boolean;
  sendClaude:(text:string,files:Upload[],now?:boolean)=>Promise<void>;
  sendText:(text:string)=>Promise<void>;
}) {
  const draftKey=`draft:${sessionId}`;
  const [text,setText]=useState(()=>localStorage.getItem(draftKey) || "");
  const [files,setFiles]=useState<Attachment[]>([]);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [skills,setSkills]=useState<InputSkill[]|null>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const picker=useRef<HTMLInputElement>(null);
  const voiceAvailable=useVoiceAvailable();
  const voice=useVoice(setError);

  const [cleared,setCleared]=useState<string|null>(null);
  const [multiline,setMultiline]=useState(false);
  useEffect(()=>{if(cleared===null)return;const t=setTimeout(()=>setCleared(null),5000);return ()=>clearTimeout(t);},[cleared]);
  // More than one line, typed or wrapped.
  useEffect(()=>{
    const el=input.current;if(!el){setMultiline(false);return;}
    const css=getComputedStyle(el);
    setMultiline(text.includes("\n") || el.scrollHeight>parseFloat(css.lineHeight)*1.6+parseFloat(css.paddingTop)+parseFloat(css.paddingBottom));
  },[text]);
  useEffect(()=>{try{text?localStorage.setItem(draftKey,text):localStorage.removeItem(draftKey);}catch{}},[text,draftKey]);
  useLayoutEffect(()=>{
    const el=input.current;if(!el)return;
    el.style.height="auto";
    el.style.height=`${Math.min(el.scrollHeight,Math.max(120,(window.visualViewport?.height || window.innerHeight)*.4))}px`;
  },[text]);

  // Slash suggestions while typing the first word.
  const slash=mode==="claude" && /^\/[\w:.\/-]*$/.test(text)?text.slice(1).toLowerCase():null;
  useEffect(()=>{
    if(slash===null || skills)return;
    api.skills(sessionId).then(r=>setSkills(r.skills),()=>setSkills([]));
  },[slash,skills,sessionId]);
  const suggestions=slash===null || !skills?[]:skills
    .filter(s=>s.command.toLowerCase().includes(slash) || s.label.toLowerCase().includes(slash))
    .sort((a,b)=>Number(!a.command.toLowerCase().startsWith(slash))-Number(!b.command.toLowerCase().startsWith(slash)))
    .slice(0,8);

  // Files dragged in from another app (on an iPhone, the screenshot that floats in
  // the corner) can land anywhere on the page.
  const [dropping,setDropping]=useState(false);
  const attachRef=useRef<(list:File[])=>void>(()=>{});
  useEffect(()=>{
    let depth=0;
    const enter=(e:DragEvent)=>{if(!draggingFiles(e))return;e.preventDefault();depth++;setDropping(true);};
    const over=(e:DragEvent)=>{if(!draggingFiles(e))return;e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect=mode==="claude"?"copy":"none";};
    const leave=(e:DragEvent)=>{if(!draggingFiles(e))return;depth=Math.max(0,depth-1);if(!depth)setDropping(false);};
    const drop=(e:DragEvent)=>{
      if(!draggingFiles(e))return;
      e.preventDefault();depth=0;setDropping(false);
      if(mode!=="claude"){setError("Switch to chat to attach files.");return;}
      attachRef.current(Array.from(e.dataTransfer?.files || []));
    };
    window.addEventListener("dragenter",enter);window.addEventListener("dragover",over);
    window.addEventListener("dragleave",leave);window.addEventListener("drop",drop);
    return ()=>{
      window.removeEventListener("dragenter",enter);window.removeEventListener("dragover",over);
      window.removeEventListener("dragleave",leave);window.removeEventListener("drop",drop);
    };
  },[mode]);

  async function attach(list:FileList|File[]|null) {
    if(disabled)return;
    setError("");
    for(const file of Array.from(list || []).slice(0,10-files.length).map(f=>namedFile(f))){
      const id=crypto.randomUUID();
      const preview=kindOf(file.name)==="image" || file.type.startsWith("image/")?URL.createObjectURL(file):undefined;
      setFiles(f=>[...f,{id,name:file.name,preview}]);
      try {const upload=await api.upload(sessionId,file);setFiles(f=>f.map(a=>a.id===id?{...a,upload}:a));}
      catch(e){setFiles(f=>f.map(a=>a.id===id?{...a,error:errorMessage(e)}:a));}
    }
  }

  attachRef.current=list=>void attach(list);

  const uploading=files.some(f=>!f.upload && !f.error);
  const ready=files.filter(f=>f.upload).map(f=>f.upload!);
  const canSend=!disabled && !sending && !uploading && (mode==="claude"?!!text.trim() || ready.length>0:text.length>0);

  // Clear right away so sending feels instant; put the draft back if it fails.
  async function send(spoken?:string,now=false) {
    if(spoken===undefined?!canSend:disabled || sending || uploading)return;
    const draft={text:spoken ?? text,files};
    setSending(true);setError("");setText("");setFiles([]);
    input.current?.focus();
    try {
      if(mode==="claude")await sendClaude(draft.text.trim(),ready,now && sendNow);
      else await sendText(draft.text);
    } catch(e){
      setError(errorMessage(e));
      setText(current=>current || draft.text);setFiles(current=>current.length?current:draft.files);
    }
    finally{setSending(false);}
  }

  // Voice: the mic shows while the box is empty. Hold it to talk and let go to send,
  // like Claude's push-to-talk; tap it to record hands-off, then stop to send or to edit.
  const showMic=mode==="claude" && voiceAvailable && !text && !files.length;
  // On the iPhone app the words arrive as you talk. They go straight into the message
  // box, which is saved as a draft, so they're kept whatever happens to the recording.
  const spokenSoFar=useRef("");
  useEffect(()=>{
    if(voice.state==="idle" || !voice.partial)return;
    spokenSoFar.current=voice.partial;
    setText(voice.partial);
  },[voice.partial,voice.state]);
  function startVoice() {
    spokenSoFar.current="";
    return voice.start();
  }
  async function finishVoice(edit:boolean) {
    setError("");
    const spoken=((await voice.stop()) || spokenSoFar.current).trim();
    spokenSoFar.current="";
    // (Whisper on the Mac reports its own problems.)
    if(!spoken){setText("");if(nativeSpeech() && voice.seconds>0)setError("Didn't catch that. Try again a little closer to the mic.");return;}
    setText(spoken);
    if(edit)input.current?.focus();
    else await send(spoken);
  }
  // Cancelling clears the box, with Undo for a few seconds in case it was a slip.
  function cancelVoice() {
    const spoken=spokenSoFar.current.trim();
    spokenSoFar.current="";
    voice.cancel();
    setText("");
    if(spoken)setCleared(spoken);
  }

  // The press in progress. The talk button stays the same element while held, so
  // the pointer capture survives the composer switching to the recording row.
  const press=useRef<Press & {id:number;starting:Promise<void>}|null>(null);
  // Set by a press so the click that follows it is skipped; cleared if no click comes (a slid-off touch).
  const pressed=useRef(0);
  const [held,setHeld]=useState(false);
  const [cancelling,setCancelling]=useState(false);
  function pressDown(e:React.PointerEvent<HTMLButtonElement>) {
    if(e.button!==0 || press.current || voice.state!=="idle" || disabled || !showMic || sending)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setError("");
    // Started here, in the gesture, so getUserMedia and the AudioContext are allowed.
    press.current={id:e.pointerId,at:Date.now(),x:e.clientX,y:e.clientY,starting:startVoice()};
    pressed.current=Date.now();
    setHeld(true);setCancelling(false);
  }
  async function pressUp(e:{pointerId:number;clientX:number;clientY:number},lost=false) {
    const p=press.current;if(!p || p.id!==e.pointerId)return;
    press.current=null;setHeld(false);setCancelling(false);
    const token=pressed.current;setTimeout(()=>{if(pressed.current===token)pressed.current=0;},500);
    voice.wake();
    // A system sheet (the first mic prompt) or a lost touch: keep recording with the stop buttons showing.
    const end=lost?"tap":pressEnd(p,Date.now(),e.clientX,e.clientY);
    await p.starting;
    if(end==="cancel")cancelVoice();
    else if(end==="send")await finishVoice(false);
  }

  // Holding the empty message box works like holding the mic: a much bigger target.
  // A tap still just opens the keyboard. The box goes away once recording starts,
  // so the rest of the press is followed on the window.
  const fieldPress=useRef<{id:number;x:number;y:number;timer:number}|null>(null);
  function fieldDown(e:React.PointerEvent<HTMLTextAreaElement>) {
    if(e.button!==0 || e.pointerType==="mouse" || !showMic || voice.state!=="idle" || disabled || sending || press.current)return;
    const {pointerId:id,clientX:x,clientY:y}=e, at=Date.now();
    const timer=window.setTimeout(()=>{
      fieldPress.current=null;
      input.current?.blur();
      setError("");
      press.current={id,at,x,y,starting:startVoice()};
      setHeld(true);setCancelling(false);
      const move=(ev:PointerEvent)=>{const p=press.current;if(p && ev.pointerId===id)setCancelling(slideCancels(p,ev.clientX,ev.clientY));};
      const up=(ev:PointerEvent)=>{
        if(ev.pointerId!==id)return;
        off();void pressUp(ev,ev.type==="pointercancel");
      };
      const off=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",up);window.removeEventListener("pointercancel",up);};
      window.addEventListener("pointermove",move);window.addEventListener("pointerup",up);window.addEventListener("pointercancel",up);
    },HOLD_MS);
    fieldPress.current={id,x,y,timer};
  }
  // Moving (a scroll or a text selection) or letting go early makes it an ordinary touch.
  function fieldEnd(e:React.PointerEvent<HTMLTextAreaElement>,moved=false) {
    const f=fieldPress.current;if(!f || f.id!==e.pointerId)return;
    if(moved && Math.hypot(e.clientX-f.x,e.clientY-f.y)<10)return;
    clearTimeout(f.timer);fieldPress.current=null;
  }

  const voiceOn=voice.state!=="idle" || held;

  // iOS starts its own long press on the box (the magnifier, text selection, the
  // Paste menu) and focuses it, which gets in the way of holding to talk. While a
  // hold can record, the touch's default is turned off, and a quick tap focuses the
  // box by hand so the keyboard still opens. React's touch handlers can't do this:
  // they're passive.
  const holdable=useRef(false);
  holdable.current=canHold();
  function canHold() {return showMic && voice.state==="idle" && !disabled && !sending && !press.current;}
  useEffect(()=>{
    const el=input.current;if(!el)return;
    let tap:{at:number;x:number;y:number}|null=null;
    const start=(e:TouchEvent)=>{
      tap=null;
      if(!holdable.current || document.activeElement===el || e.touches.length!==1)return;
      e.preventDefault();
      const t=e.touches[0]!;tap={at:Date.now(),x:t.clientX,y:t.clientY};
    };
    const end=(e:TouchEvent)=>{
      const t=tap;tap=null;
      const touch=e.changedTouches[0];
      if(!t || !touch || Date.now()-t.at>=HOLD_MS || Math.hypot(touch.clientX-t.x,touch.clientY-t.y)>=10)return;
      el.focus();
    };
    el.addEventListener("touchstart",start,{passive:false});
    el.addEventListener("touchend",end);
    return ()=>{el.removeEventListener("touchstart",start);el.removeEventListener("touchend",end);};
  },[voiceOn]);
  const talk=held || (showMic && !sending && !voiceOn);
  const seconds=`${Math.floor(voice.seconds/60)}:${String(voice.seconds%60).padStart(2,"0")}`;

  return <div className="composer">
    {dropping && <div className="drop-overlay" aria-hidden="true"><span>{mode==="claude"?`Drop to attach for ${agent}`:"Switch to chat to attach files"}</span></div>}
    {!voiceOn && suggestions.length>0 && <div className="suggestions" role="listbox">
      {suggestions.map(s=><button key={s.command} type="button" role="option" className="suggestion" onMouseDown={e=>e.preventDefault()} onClick={()=>{setText(`/${s.command} `);input.current?.focus();}}>
        <span className="suggestion-command">/{s.command}{s.hint && <span className="suggestion-hint"> {s.hint}</span>}</span>
        <span className="suggestion-desc">{s.description}</span>
      </button>)}
    </div>}
    {error && <p className="composer-error" role="alert">{error}</p>}
    {sendNow && mode==="claude" && !voiceOn && canSend && <div className="send-now-row">
      <span className="send-now-hint">Send queues it until {agent} is done.</span>
      <button type="button" className="send-now" onMouseDown={e=>e.preventDefault()} onClick={()=>void send(undefined,true)}>Send now{finePointer()?<kbd>⌃↵</kbd>:null}</button>
    </div>}
    {!voiceOn && files.length>0 && <div className="tiles">{files.map(f=><AttachmentTile key={f.id} name={f.name} src={f.preview}
      state={f.error?"error":f.upload?"ready":"uploading"} error={f.error}
      remove={()=>{if(f.preview)URL.revokeObjectURL(f.preview);setFiles(list=>list.filter(a=>a.id!==f.id));}} />)}</div>}
    {voiceOn && text && <Transcript text={text} />}
    <div className={voiceOn?"composer-row voice-row":"composer-row"}>
      {voiceOn?<>
        {!held && <button type="button" className="round-button attach" aria-label="Cancel recording" disabled={voice.state==="transcribing"} onClick={cancelVoice}><CloseIcon /></button>}
        <div className="voice-meter" data-state={voice.state} data-cancel={cancelling || undefined} aria-live="polite">
          {voice.state==="transcribing"?<span className="voice-hint">Transcribing…</span>:<>
            <span className="voice-dot" style={{transform:`scale(${1+voice.level*1.2})`}} />
            <span>{seconds}</span>
            <span className="voice-hint truncate">{cancelling?"Release to cancel":!held?"Listening…":"Release to send, slide ← to cancel"}</span>
          </>}
        </div>
        {!held && <button type="button" className="round-button attach" aria-label="Stop and edit" disabled={voice.state==="transcribing"} onClick={()=>void finishVoice(true)}><EditIcon /></button>}
      </>:<>
        {mode==="claude" && <>
          <button type="button" className="round-button attach" aria-label="Attach files" disabled={disabled || files.length>=10} onClick={()=>picker.current?.click()}><PlusIcon /></button>
          <input ref={picker} type="file" multiple hidden onChange={e=>{void attach(e.target.files);e.target.value="";}} />
        </>}
        <div className="field" data-clear={multiline || cleared!==null || undefined}>
        <textarea ref={input} rows={1} value={text} maxLength={16000} enterKeyHint={mode==="terminal"?"send":"enter"}
          placeholder={mode==="claude"?`Message ${agent}`:"Type a command"}
          autoCapitalize={mode==="terminal"?"off":"sentences"} autoCorrect={mode==="terminal"?"off":"on"} spellCheck={mode==="claude"}
          onChange={e=>setText(e.target.value)}
          onPointerDown={fieldDown} onPointerMove={e=>fieldEnd(e,true)} onPointerUp={e=>fieldEnd(e)} onPointerCancel={e=>fieldEnd(e)}
          onContextMenu={e=>{if(fieldPress.current || held)e.preventDefault();}}
          // A copied screenshot pastes in as a file.
          onPaste={e=>{
            const pasted=Array.from(e.clipboardData.files);
            if(!pasted.length || mode!=="claude")return;
            e.preventDefault();void attach(pasted);
          }}
          onKeyDown={e=>{
            if(e.key!=="Enter" || e.nativeEvent.isComposing)return;
            // Like Claude: Enter queues while it's working, ctrl+Enter sends now.
            if(e.ctrlKey && sendNow && mode==="claude"){e.preventDefault();void send(undefined,true);return;}
            if(e.metaKey || e.ctrlKey || ((finePointer() || mode==="terminal") && !e.shiftKey)){e.preventDefault();void send();}
          }} />
          {/* Clearing a long draft by holding delete is slow on a phone. Undo stays for a few seconds after. */}
          {cleared!==null && !text?<button type="button" className="field-clear" data-undo onClick={()=>{setText(cleared);setCleared(null);input.current?.focus();}}>Undo</button>
            :multiline && <button type="button" className="field-clear" aria-label="Clear message" onMouseDown={e=>e.preventDefault()} onClick={()=>{setCleared(text);setText("");input.current?.focus();}}><CloseIcon /></button>}
        </div>
      </>}
      {/* One button in one place for talk, stop-and-send and send, so a held press keeps its element. */}
      <button type="button" className="round-button send" data-talk={talk || undefined} data-held={held || undefined}
        aria-label={held?"Release to send":talk?"Talk":voiceOn?"Stop and send":"Send"}
        disabled={talk?disabled && !held:voiceOn?voice.state==="transcribing":!canSend}
        onPointerDown={pressDown}
        onPointerMove={e=>{const p=press.current;if(p && p.id===e.pointerId)setCancelling(slideCancels(p,e.clientX,e.clientY));}}
        onPointerUp={e=>void pressUp(e)}
        onPointerCancel={e=>void pressUp(e,true)}
        onLostPointerCapture={e=>void pressUp(e,true)}
        // Keep the drawer swipe from starting under a held mic.
        onTouchStart={e=>{if(talk)e.stopPropagation();}}
        onContextMenu={e=>{if(talk || held)e.preventDefault();}}
        onClick={()=>{
          // The click after a press was already handled by the press; keyboard clicks have no press.
          if(pressed.current){pressed.current=0;return;}
          if(talk){setError("");void startVoice();}
          else if(voiceOn)void finishVoice(false);
          else void send();
        }}>
        {talk?<MicIcon />:voice.state==="transcribing" || sending?"…":<SendIcon />}
      </button>
    </div>
  </div>;
}

// What you've said so far, while recording, kept scrolled to the newest words.
function Transcript({text}:{text:string}) {
  const box=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{const el=box.current;if(el)el.scrollTop=el.scrollHeight;},[text]);
  return <div ref={box} className="voice-transcript" aria-live="polite">{text}</div>;
}

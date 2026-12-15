// What hands-free mode reads aloud from one of Claude's messages: the prose, never
// code or tables, split into parts of about 20 seconds so you can stop after one.

const WORDS_PER_PART=55; // about 20 seconds at a normal speaking pace
const CODE="Followed by a code block.", TABLE="Followed by a table.";

const basename=(path:string)=>path.replace(/\/+$/,"").split("/").pop() || path;

function inlineCode(code:string) {
  if(/^[~.]?\/|\/\w/.test(code) && !/\s/.test(code))return basename(code);
  return code.length<=30?code:"";
}

export function speakable(markdown:string):string {
  const lines:string[]=[];
  let fence=false, table=false;
  for(const raw of markdown.replace(/\r/g,"").split("\n")){
    if(/^\s*(```|~~~)/.test(raw)){
      if(!fence)lines.push(CODE);
      fence=!fence;continue;
    }
    if(fence)continue;
    const isTable=/^\s*\|.*\|\s*$/.test(raw);
    if(isTable){if(!table)lines.push(TABLE);table=true;continue;}
    table=false;
    let line=raw.trim();
    if(!line){lines.push("");continue;}
    line=line.replace(/^#{1,6}\s+/,"").replace(/^>\s?/,"")
      .replace(/^[-*•]\s+(\[[ x]\]\s+)?/i,"").replace(/^(\d+)[.)]\s+/,"$1, ");
    line=line.replace(/!\[[^\]]*\]\([^)]*\)/g,"")
      .replace(/\[([^\]]+)\]\([^)]*\)/g,"$1")
      .replace(/`([^`]+)`/g,(_,code:string)=>inlineCode(code))
      .replace(/https?:\/\/\S+/g,"a link")
      .replace(/(?:~|\.{1,2})?(?:\/[\w.@+-]+){2,}\/?/g,path=>basename(path))
      .replace(/(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\1/g,"$2")
      .replace(/\s+([,.;:!?])/g,"$1").replace(/\s{2,}/g," ").trim();
    // A list item or heading without its own full stop still ends a sentence when spoken.
    if(line && !/[.!?:,;]$/.test(line))line+=".";
    if(line)lines.push(line);
  }
  const text=lines.join(" ").replace(/(Followed by a (?:code block|table)\.)(\s+\1)+/g,"$1").replace(/\s+/g," ").trim();
  return text===CODE || text===TABLE?`The reply is ${text==="Followed by a code block."?"a code block":"a table"}.`:text;
}

export function speechSentences(markdown:string):string[] {
  const text=speakable(markdown);
  if(!text)return [];
  return text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map(s=>s.trim()).filter(Boolean) ?? [text];
}
const words=(s:string)=>s.split(/\s+/).length;

// Sentences grouped into parts of about 20 seconds each.
export function groupParts(sentences:string[]):string[] {
  const parts:string[]=[];let part:string[]=[],n=0;
  for(const sentence of sentences){
    if(part.length && n+words(sentence)>WORDS_PER_PART){parts.push(part.join(" "));part=[];n=0;}
    part.push(sentence);n+=words(sentence);
  }
  if(part.length)parts.push(part.join(" "));
  return parts;
}
export const speechParts=(markdown:string)=>groupParts(speechSentences(markdown));

// Claude's updates while it works, a sentence or two each; its last message in full.
const UPDATE_WORDS=35;
export interface SpeechState {spoken:Map<string,number>;finished:Set<string>}
export interface Speech {id:string;sentences:string[];final:boolean}
export function newSpeech(messages:{id:string;role:string;text:string}[],finalId:string|null,state:SpeechState):Speech[] {
  const out:Speech[]=[];
  for(const m of messages){
    if(m.role!=="assistant" || state.finished.has(m.id))continue;
    const sentences=speechSentences(m.text);
    if(m.id===finalId){
      // The rest of it, if its start was already read as an update.
      out.push({id:m.id,sentences:sentences.slice(state.spoken.get(m.id) ?? 0),final:true});
      state.finished.add(m.id);
    } else if(!state.spoken.has(m.id)){
      const update:string[]=[];
      for(const s of sentences){if(update.length && update.reduce((n,x)=>n+words(x),0)+words(s)>UPDATE_WORDS)break;update.push(s);}
      out.push({id:m.id,sentences:update,final:false});
      state.spoken.set(m.id,update.length);
    }
  }
  // Behind on updates, only the latest is worth hearing.
  const updates=out.filter(s=>!s.final);
  return out.filter(s=>s.final || s===updates.at(-1)).filter(s=>s.sentences.length || s.final);
}

const normalize=(text:string)=>text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu," ").replace(/\s+/g," ").trim();

// Whisper writes these for a clip with no speech in it.
const NOISE=/^(?:you|thank you|thanks|thanks for watching|thank you for watching|bye|hmm|uh|um|music|silence|blank audio)?$/;
export const heardNothing=(text:string)=>NOISE.test(normalize(text)) || /^[\[(].*[\])]$/.test(text.trim());

export type Command="stop"|"repeat"|"exit"|"more"|"no-more";
// A short spoken command, or null for something to send to Claude.
export function command(text:string,offeringMore:boolean):Command|null {
  const t=normalize(text).replace(/^(?:hey |ok |okay |please )/,"").replace(/ please$/,"");
  if(/^(?:stop|stop stop|stop claude|stop it|stop that|stop now|stop working|interrupt|escape|abort|abort that|cancel that)$/.test(t))return "stop";
  if(/^(?:repeat|repeat that|say that again|what did you say|come again)$/.test(t))return "repeat";
  if(/^(?:exit|exit hands free|stop hands free|end hands free|hands free off|turn off hands free)$/.test(t))return "exit";
  if(offeringMore){
    if(/^(?:yes|yeah|yep|yup|sure|more|keep going|go on|go ahead|continue|read more|read it|ok|okay)$/.test(t))return "more";
    if(/^(?:no|nope|no thanks|that's enough|enough|skip|skip it)$/.test(t))return "no-more";
  }
  return null;
}

// What Claude is doing right now, from its latest tool call this turn: "Running the
// test suite", "Editing layout.css". Empty when it's only thinking.
export function activity(messages:{role:string;name?:string;text:string;status?:string}[]):string {
  const last=messages.at(-1);
  if(!last || last.role!=="tool" || last.status==="completed" && last.name==="Output")return "";
  let input:Record<string,unknown>={};
  try {input=JSON.parse(last.text) as Record<string,unknown>;} catch {}
  const str=(k:string)=>typeof input[k]==="string"?(input[k] as string).trim():"";
  const file=basename(str("file_path") || str("path") || str("notebook_path"));
  const lower=(s:string)=>s.charAt(0).toLowerCase()+s.slice(1);
  switch(last.name){
    case "Bash": {
      const what=speakable(str("description")).replace(/\.$/,"");
      if(what)return `Running ${lower(what).replace(/^run(?:ning)? /,"")}`;
      // The command itself, at most its program's name: arguments are paths and flags.
      const program=str("command").split(/\s+/)[0]?.split("/").pop() ?? "";
      if(program==="cd")return "Changing folders";
      return /^[a-z][\w-]{1,15}$/.test(program)?`Running ${program}`:"Running a command";
    }
    case "Read": return file?`Reading ${file}`:"Reading a file";
    case "Edit": case "MultiEdit": return file?`Editing ${file}`:"Editing a file";
    case "Write": return file?`Writing ${file}`:"Writing a file";
    case "Grep": case "Glob": return "Searching the code";
    case "WebSearch": return "Searching the web";
    case "WebFetch": return "Reading a web page";
    case "Task": case "Agent": return str("description")?`Running a helper: ${lower(str("description"))}`:"Running a helper";
    case "TodoWrite": return "Updating its to-do list";
    default: return last.name && last.name!=="Output"?`Using ${last.name.replace(/^mcp__\w+__/,"").replace(/[_-]+/g," ")}`:"";
  }
}

// Added to what you say in hands-free, so the agent writes for listening. The chat
// leaves it off when showing your message.
export const HANDS_FREE_NOTE="(Hands-free: I'm listening, not reading. Reply in a few short sentences that read well aloud. Leave out file paths, code, commands and tables unless I ask for them.)";
export const withHandsFreeNote=(text:string)=>`${text}\n\n${HANDS_FREE_NOTE}`;

// Whether what you just said has reached Claude: a message of yours that wasn't in the
// conversation before, with your words at its start. `before` is userIds() from before sending.
export const userIds=(messages:{id:string;role:string}[])=>new Set(messages.filter(m=>m.role==="user").map(m=>m.id));
const squash=(text:string)=>text.replace(/\s+/g," ").trim();
export function reached(messages:{id:string;role:string;text:string}[],said:string,before:Set<string>):boolean {
  const start=squash(said).slice(0,60);
  return messages.some(m=>m.role==="user" && !before.has(m.id) && squash(m.text).startsWith(start));
}
export const withoutHandsFreeNote=(text:string)=>text.endsWith(HANDS_FREE_NOTE)?text.slice(0,-HANDS_FREE_NOTE.length).trimEnd():text;

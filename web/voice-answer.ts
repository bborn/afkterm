import type { Prompt, Question, QuestionAnswer } from "../server/contract";
import { speakable } from "./speech-text";

// Hands-free answers to what Claude asks: its AskUserQuestion dialog and its
// numbered menus (permission, plan approval). What's on screen is read out, and
// what you say back is matched to an option, a few spoken words, or your own answer.

const normalize=(text:string)=>text.toLowerCase().replace(/[’‘]/g,"'").replace(/[^\p{L}\p{N}' ]/gu," ").replace(/\s+/g," ").trim();

const NUMBERS:Record<string,number>={one:1,won:1,first:1,two:2,second:2,three:3,third:3,four:4,fourth:4,five:5,fifth:5,six:6,sixth:6,seven:7,seventh:7,eight:8,eighth:8,nine:9,ninth:9};
const ORDINALS=new Set(["first","second","third","fourth","fifth","sixth","seventh","eighth","ninth"]);
// Speech recognition hears "two" and "four" as these after "option" or on their own.
const SOUNDALIKES:Record<string,number>={to:2,too:2,for:4};
const FILLER=new Set("option options number numbers choice the a go with pick choose select please i i'll ill take let's lets let me do say it's its is um uh okay ok and plus also answer".split(" "));

function numberWord(words:string[],i:number):number|undefined {
  const w=words[i], prev=words[i-1];
  if(/^\d+$/.test(w))return Number(w);
  const ordinal=/^(\d)(?:st|nd|rd|th)$/.exec(w);
  if(ordinal)return Number(ordinal[1]);
  if(w in NUMBERS)return NUMBERS[w];
  if(w in SOUNDALIKES && (words.length===1 || prev==="option" || prev==="number"))return SOUNDALIKES[w];
  return undefined;
}
// "two", "option 2", "the second one", "one and three": the numbers said, or null
// when anything else was said too.
export function numbersIn(text:string):number[]|null {
  const words=normalize(text).split(" ").filter(Boolean);
  const out:number[]=[];
  for(let i=0;i<words.length;i++){
    // "the second one", "number two one"? Only the first counts.
    if(words[i]==="one" && i>0 && (ORDINALS.has(words[i-1]) || /^\d/.test(words[i-1])))continue;
    const n=numberWord(words,i);
    if(n!==undefined){out.push(n);continue;}
    if(FILLER.has(words[i]))continue;
    return null;
  }
  return out.length?out:null;
}
// A number to start, then more words: "two, but make it shorter".
function leadingNumber(text:string):{n:number;rest:string}|null {
  const words=normalize(text).split(" ");
  let i=0;
  if(words[0]==="option" || words[0]==="number")i=1;
  const n=numberWord(words,i);
  if(n===undefined || words.length<=i+1)return null;
  const rest=text.replace(/^\s*(?:(?:option|number)\s+)?[\w']+(?:\s+one\b)?[\s,.:;!?-]*/i,"").trim();
  return rest?{n,rest}:null;
}

const STOP=new Set("the a an and or to of for with in on it this that is be i you we let's lets go do just".split(" "));
const content=(text:string)=>normalize(text).split(" ").filter(w=>w.length>1 && !STOP.has(w));
const NEGATION=/\b(?:no|not|don't|dont|never|nope|without)\b/;
// Labels as Claude shows them, minus the key hints.
export const plainLabel=(label:string)=>label.replace(/\s*\((?:recommended|esc|shift\+tab|tab)\)/gi,"").replace(/\s+/g," ").trim();
const spokenLabel=(label:string)=>/\(recommended\)/i.test(label)?`${plainLabel(label)}, recommended`:plainLabel(label);

// Which label was said, by its words: most of them, nothing much else, no added "not".
export function matchLabel(text:string,labels:string[]):number {
  const said=content(text);
  if(!said.length)return -1;
  const scores=labels.map(l=>{
    const want=content(plainLabel(l));
    return want.length?want.filter(w=>said.includes(w)).length/want.length:0;
  });
  const best=Math.max(...scores), i=scores.indexOf(best);
  if(best<.6 || scores.filter(s=>s===best).length>1)return -1;
  if(said.length>content(plainLabel(labels[i])).length+2)return -1;
  if(NEGATION.test(normalize(text)) && !NEGATION.test(normalize(labels[i])))return -1;
  return i;
}
const RECOMMENDED=/^(?:(?:go with|pick|take|choose|use|do)\s+)?(?:the |your )?(?:recommended(?: one| option)?|recommendation|what you recommend|whatever you recommend|your pick|your choice)$/;

export type Reply=
  | {kind:"answer";answers:QuestionAnswer[];said:string}
  | {kind:"choose";key:string;said:string;then?:string}
  | {kind:"repeat"}
  | {kind:"details"}
  | {kind:"plan"}
  | {kind:"unclear";hint:string};

const REPEAT=/^(?:repeat|repeat that|repeat the question|read it again|say that again|say it again|again|what are the options|what were the options|read the options|options|what was the question)$/;
const DETAILS=/^(?:details|more details|tell me more|explain|explain the options|what do they mean|read the details|more info|what's the difference)$/;

export function answerQuestion(text:string,q:Question):Reply {
  const t=normalize(text);
  if(REPEAT.test(t))return {kind:"repeat"};
  if(DETAILS.test(t))return {kind:"details"};
  if(/^(?:cancel|cancel it|never mind|nevermind|dismiss|forget it)$/.test(t))return {kind:"answer",answers:[{op:"cancel"}],said:"Cancelled the question."};
  if(q.chat && /^(?:chat about (?:it|this)|let's (?:chat|talk) about (?:it|this)|let's discuss(?: it| this)?)$/.test(t))return {kind:"answer",answers:[{op:"chat"}],said:"Okay, go ahead."};
  if(q.review){
    if(/^(?:submit|submit it|submit them|submit answers|submit the answers|yes|yeah|yep|send|send it|looks good|confirm|go|go ahead|do it|ok|okay)$/.test(t))return {kind:"answer",answers:[{op:"submit"}],said:"Submitted."};
    if(/^(?:back|go back|previous|change|change it|change something)$/.test(t))return {kind:"answer",answers:[{op:"tab",direction:-1}],said:"Going back."};
    return {kind:"unclear",hint:"Say submit, or go back."};
  }
  if(q.tabs.length>1 || q.submitTab){
    if(/^(?:skip|skip it|skip this|skip this one|skip that|next|next question|pass)$/.test(t))return {kind:"answer",answers:[{op:"tab",direction:1}],said:"Skipped."};
    if(/^(?:back|go back|previous|previous question|last question)$/.test(t))return {kind:"answer",answers:[{op:"tab",direction:-1}],said:"Going back."};
  }
  const labels=q.options.map(o=>o.label);
  const valid=(n:number)=>n>=1 && n<=labels.length;
  let picked:number[]|null=numbersIn(text);
  if(picked && !picked.every(valid))picked=null;
  if(!picked){
    const recommended=RECOMMENDED.test(t)?labels.findIndex(l=>/\(recommended\)/i.test(l)):-1;
    const matched=recommended>=0?recommended:matchLabel(text,labels);
    if(matched>=0)picked=[matched+1];
  }
  if(picked && q.multiSelect){
    const want=new Set(picked);
    const answers:QuestionAnswer[]=q.options.flatMap((o,i)=>o.checked!==want.has(i+1)?[{op:"toggle" as const,index:i}]:[]);
    if(q.submit)answers.push({op:"next"});
    return {kind:"answer",answers,said:`Picked ${picked.map(n=>plainLabel(labels[n-1])).join(", and ")}.`};
  }
  if(picked?.length===1)return {kind:"answer",answers:[{op:"select",index:picked[0]-1}],said:`Picked ${plainLabel(labels[picked[0]-1])}.`};
  // An option and a note for Claude, where the dialog takes notes.
  const lead=leadingNumber(text);
  if(lead && valid(lead.n) && !q.multiSelect && q.notes)
    return {kind:"answer",answers:[{op:"select",index:lead.n-1,notes:lead.rest}],said:`Picked ${plainLabel(labels[lead.n-1])}, with your note.`};
  if(q.other)return {kind:"answer",answers:[q.multiSelect?{op:"next",other:text.trim()}:{op:"other",text:text.trim()}],said:"Sent your answer."};
  return {kind:"unclear",hint:q.multiSelect?"Say the numbers you want.":"Say an option number."};
}

// Claude's numbered menus: a wrapped line of a label continues in lowercase.
export const fullLabel=(o:Prompt["options"][number])=>o.detail && /^[a-z]/.test(o.detail)?`${o.label} ${o.detail}`:o.label;
const YES=/^(?:yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|go for it|approve|approved|allow|allow it|proceed|sounds good|run it|ship it|fine|that's fine|yes please)\b/;
const NO=/^(?:no|nope|nah|don't|do not|deny|reject|wait|hold on)\b/;
const ALWAYS=/\b(?:don't ask|dont ask|always|every time|from now on|auto accept|auto-accept|for the session|for this session)\b/;
const PLAN=/^(?:read (?:me )?the plan|what's the plan|what is the plan|the plan|hear the plan|read it|read the plan out)$/;

export function answerPrompt(text:string,p:Prompt,hasPlan=false):Reply {
  const t=normalize(text);
  if(REPEAT.test(t))return {kind:"repeat"};
  if(DETAILS.test(t) || /^(?:what is it|what's it doing|what command|which command|what does it want)$/.test(t))return {kind:"details"};
  if(hasPlan && PLAN.test(t))return {kind:"plan"};
  const labels=p.options.map(fullLabel);
  const choose=(i:number,then?:string):Reply=>({kind:"choose",key:p.options[i].key,said:`${plainLabel(labels[i])}.`,...(then?{then}:{})});
  const nums=numbersIn(text);
  if(nums?.length===1 && nums[0]>=1 && nums[0]<=labels.length)return choose(nums[0]-1);
  const yes=labels.findIndex(l=>/^yes\b/i.test(l));
  const always=labels.findIndex(l=>/^yes\b/i.test(l) && /don't ask|always|allow all|auto-accept|for this session|during this session/i.test(l));
  const no=labels.findIndex(l=>/^no\b/i.test(l));
  // Anything said after the yes or no goes to Claude as a message.
  const rest=(word:RegExp)=>{
    const after=text.trim().replace(new RegExp(word.source.replace("^","^\\W*"),"i"),"").replace(/^[\s,.:;!-]+/,"").trim();
    return content(after).length>=3?after:undefined;
  };
  if(YES.test(t) && yes>=0){
    if(ALWAYS.test(t) && always>=0)return choose(always);
    return choose(yes,rest(YES));
  }
  if(ALWAYS.test(t) && always>=0 && !NO.test(t))return choose(always);
  if(NO.test(t) && no>=0)return choose(no,rest(NO));
  const matched=matchLabel(text,labels);
  if(matched>=0)return choose(matched);
  return {kind:"unclear",hint:yes>=0 && no>=0?"Say yes, no, or an option number.":"Say an option number."};
}

const sentence=(s:string)=>{const t=s.trim();return !t || /[.!?:]$/.test(t)?t:`${t}.`;};

// Each answer on the review step, named by its tab ("Layout") rather than its whole question.
export function reviewAnswers(q:Question):string[] {
  const answers=q.review?.answers ?? [];
  const short=(text:string)=>(/^[^?.!]*[?.!]/.exec(text)?.[0] ?? text).trim();
  return answers.map((a,i)=>`${answers.length===q.tabs.length?q.tabs[i].label:short(a.question)}: ${a.answer || "No answer"}`);
}
// What to say back, for the hint under a question.
export function questionHint(q:Question) {
  return q.review?"Say submit, or go back.":q.multiSelect?"Say the numbers you want.":q.other?"Say a number, or your own answer.":"Say a number.";
}

export function describeQuestion(q:Question,agent:string):string {
  if(q.review){
    const answers=reviewAnswers(q).map(a=>sentence(speakable(a))).join(" ");
    return `Ready to send your answers. ${answers} Say submit, or go back.`;
  }
  const options=q.options.map((o,i)=>`Option ${i+1}, ${sentence(speakable(spokenLabel(o.label)))}`).join(" ");
  return `${agent} is asking. ${sentence(speakable(q.prompt))} ${options} ${questionHint(q)}`;
}
export function questionDetails(q:Question):string {
  const lines=q.options.map((o,i)=>`Option ${i+1}, ${plainLabel(o.label)}${o.detail?`: ${sentence(speakable(o.detail))}`:"."}`);
  return `${lines.join(" ")} ${q.multiSelect?"Say the numbers you want.":"Say a number."}`;
}

// What the menu is about: the box's title and its first lines, above the question.
function promptSubject(p:Prompt) {
  const first=p.question.split("\n")[0];
  const at=first?p.text.indexOf(first):-1;
  const lines=(at>0?p.text.slice(0,at):"").split("\n").map(l=>l.trim()).filter(Boolean);
  if(!lines.length)return "";
  const [title,...what]=lines;
  const words=speakable(what.join(" ")).split(/\s+/).filter(Boolean);
  const short=words.slice(0,18).join(" ")+(words.length>18?", and more":"");
  return [sentence(speakable(title)),sentence(short)].filter(Boolean).join(" ");
}
export function describePrompt(p:Prompt,agent:string,hasPlan=false):string {
  const labels=p.options.map(fullLabel);
  const options=labels.map((l,i)=>`${i+1}, ${sentence(speakable(spokenLabel(l)))}`).join(" ");
  const yesNo=labels.some(l=>/^yes\b/i.test(l)) && labels.some(l=>/^no\b/i.test(l));
  const intro=hasPlan?`${agent} has a plan ready. Say "read the plan" to hear it.`:`${agent} is asking.`;
  return [intro,promptSubject(p),sentence(speakable(p.question)),options,yesNo?"Say yes, no, or a number.":"Say a number."].filter(Boolean).join(" ");
}
export function promptDetails(p:Prompt):string {
  return sentence(speakable(p.text.split("\n").filter(l=>!/^\s*(?:[❯›>]\s*)?[1-9][.)]\s/.test(l)).join("\n"))) || "There's nothing more on screen.";
}

// The plan Claude wants approved, from its ExitPlanMode call after your last message.
export function pendingPlan(messages:{role:string;name?:string;text:string}[]):string|null {
  for(let i=messages.length-1;i>=0;i--){
    const m=messages[i];
    if(m.role==="user")return null;
    if(m.role==="tool" && m.name==="ExitPlanMode"){
      try {const plan=(JSON.parse(m.text) as {plan?:unknown}).plan;return typeof plan==="string" && plan.trim()?plan:null;}
      catch {
        // A long plan is cut short in the transcript view, so its JSON doesn't close.
        const cut=/"plan":\s*"((?:[^"\\]|\\.)*)/.exec(m.text)?.[1]?.replace(/\\[^"\\/bfnrtu]?$/,"");
        try {return cut?JSON.parse(`"${cut}"`) as string:null;} catch {return null;}
      }
    }
  }
  return null;
}

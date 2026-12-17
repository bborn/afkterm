import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

// Front Office agents put a long draft for a decision in a .md file and run `ask-draft FILE`,
// which opens it in Herdr's markdown viewer beside the terminal. The AskUserQuestion dialog
// then says "the draft in the viewer on the right". The phone has no viewer, so the question
// card shows the draft itself.
//
// Herdr doesn't tell other programs which file a viewer pane shows, so the files come from the
// transcript: every `ask-draft` command run since the last dialog was answered or cancelled.

const MAX_DRAFT=64*1024;
const MAX_DRAFTS=4;

// The .md files the pending dialog refers to, oldest first, as absolute paths.
export function pendingDrafts(transcript:string):string[] {
  let drafts:string[]=[];
  const asks=new Set<string>();
  for(const line of transcript.split("\n")) {
    let r:any;
    try {r=JSON.parse(line);} catch {continue;}
    if(!r || typeof r!=="object" || r.isSidechain)continue;
    const content=r.message?.content;
    if(!Array.isArray(content))continue;
    for(const b of content) {
      if(b?.type==="tool_use" && b.name==="AskUserQuestion" && typeof b.id==="string")asks.add(b.id);
      // Answered, cancelled or bounced by a hook: the drafts before it belong to that dialog.
      else if(b?.type==="tool_result" && asks.has(b.tool_use_id))drafts=[];
      else if(b?.type==="tool_use" && b.name==="Bash" && typeof b.input?.command==="string") {
        const cwd=typeof r.cwd==="string"?r.cwd:homedir();
        for(const path of draftArgs(b.input.command,cwd))if(!drafts.includes(path))drafts.push(path);
      }
    }
  }
  return drafts.slice(-MAX_DRAFTS);
}

// The FILE arguments of `ask-draft` in a shell command. Agents often write the draft and open it in
// one command (`f=/tmp/x.md && cat > "$f" <<'EOF' … EOF && ask-draft "$f"`), so a $variable is
// looked up in the command's own assignments.
export function draftArgs(command:string,cwd:string):string[] {
  // Heredoc bodies are draft text, not commands.
  const script=command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g,"");
  const vars=new Map<string,string>();
  for(const m of script.matchAll(/(?:^|[\s;&|(])(\w+)=("[^"]*"|'[^']*'|[^\s;&|)]+)/g))vars.set(m[1],unquote(m[2]));
  const expand=(raw:string)=>{
    let arg=unquote(raw);
    if(!raw.startsWith("'"))arg=arg.replace(/\$\{?(\w+)\}?/g,(_,name:string)=>name==="HOME"?homedir():vars.get(name) ?? "\0");
    if(arg.includes("\0") || !arg.trim())return undefined;
    if(arg==="~" || arg.startsWith("~/"))arg=homedir()+arg.slice(1);
    return isAbsolute(arg)?arg:resolve(cwd,arg);
  };
  const out:string[]=[];
  // Only where it starts a command, so `grep ask-draft FILE` doesn't count. A `cd` earlier in the
  // command moves where a relative FILE is.
  for(const m of script.matchAll(/(?:^|[;&|(\n])\s*(cd|(?:\S*\/)?ask-draft)\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/g)) {
    const path=expand(m[2]);
    if(m[1]==="cd"){if(path)cwd=path;continue;}
    if(path)out.push(path);
  }
  return out;
}
const unquote=(s:string)=>/^(["']).*\1$/s.test(s)?s.slice(1,-1):s;

// Each draft's text, skipping any that are gone or aren't Markdown.
export async function readDrafts(paths:string[]):Promise<{path:string;text:string}[]> {
  const out:{path:string;text:string}[]=[];
  for(const path of paths) {
    if(!/\.(?:md|markdown)$/i.test(path))continue;
    try {
      const file=await open(path,"r");
      try {
        const stat=await file.stat();if(!stat.isFile())continue;
        const buffer=Buffer.alloc(Math.min(stat.size,MAX_DRAFT));
        const {bytesRead}=await file.read(buffer,0,buffer.length,0);
        let text=buffer.subarray(0,bytesRead).toString("utf8");
        if(stat.size>MAX_DRAFT)text+="\n\n… (the rest of the draft is on the Mac)";
        out.push({path,text});
      } finally {await file.close();}
    } catch {}
  }
  return out;
}

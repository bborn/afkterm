import { execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ClaudeView } from "./contract";
import { transcriptMessages } from "./claude-view";
import { liveClaudeState } from "./claude-session";
import { quickReplies } from "./replies";

// Claude running on another machine in a terminal that is running `ssh host`: its saved
// conversation is on that machine, so read it over SSH. The right Claude is the one whose
// SSH_CONNECTION carries this ssh process's local port. Linux hosts only (it reads /proc).

// ssh options that take a value, from ssh(1).
const WITH_VALUE=new Set("BbcDEeFIiJLlmOoPpRSWw".split(""));
// The options worth passing on to our own connection, so it reaches the same account.
const KEEP=new Set(["F","i","J","l","o","p"]);

export interface SshTarget {destination:string;options:string[]}
export function sshTarget(argv:string[]):SshTarget|null {
  if((argv[0] ?? "").split("/").at(-1)!=="ssh")return null;
  const options:string[]=[];
  for(let i=1;i<argv.length;i++){
    const arg=argv[i];
    if(arg==="--"){const d=argv[i+1];return d && !d.startsWith("-")?{destination:d,options}:null;}
    if(!arg.startsWith("-") || arg==="-")return {destination:arg,options};
    // Flags can be grouped ("-tA"); a value-taking flag ends the group and takes the rest or the next arg.
    for(let j=1;j<arg.length;j++){
      const flag=arg[j];
      if(!WITH_VALUE.has(flag))continue;
      const value=arg.slice(j+1) || argv[++i];
      if(value===undefined)return null;
      if(KEEP.has(flag))options.push(`-${flag}`,value);
      break;
    }
  }
  return null;
}

// Runs on the remote host. Args: local port, last seen version, last seen pid.
// Prints "pid sessionId version" then, if the transcript changed, its last 2MB.
export const REMOTE_SCRIPT=String.raw`
port=$1; seen=$2; last=$3
matches() { [ -r /proc/$1/environ ] && tr '\0' '\n' < /proc/$1/environ | grep -q "^SSH_CONNECTION=[^ ]* $port "; }
root_of() { r=$(tr '\0' '\n' < /proc/$1/environ 2>/dev/null | sed -n 's/^CLAUDE_CONFIG_DIR=//p' | head -1); [ -n "$r" ] || r=$HOME/.claude; echo "$r"; }
pid=""
if [ -n "$last" ] && [ -d /proc/$last ] && matches "$last"; then pid=$last; else
  for f in "$HOME"/.claude*/sessions/*.json; do
    p=$(basename "$f" .json); case $p in *[!0-9]*|"") continue;; esac
    [ -d /proc/$p ] && matches "$p" && { pid=$p; break; }
  done
fi
[ -n "$pid" ] || { echo "none"; exit 0; }
root=$(root_of "$pid"); meta="$root/sessions/$pid.json"
sid=$(sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p' "$meta"); cwd=$(sed -n 's/.*"cwd":"\([^"]*\)".*/\1/p' "$meta")
file="$root/projects/$(printf %s "$cwd" | sed 's/[^a-zA-Z0-9]/-/g')/$sid.jsonl"
[ -f "$file" ] || file=$(ls "$root"/projects/*/"$sid".jsonl 2>/dev/null | head -1)
[ -n "$sid" ] && [ -f "$file" ] || { echo "none"; exit 0; }
version=$(stat -c %s:%Y "$file")
echo "$pid $sid $version"
[ "$version" = "$seen" ] || tail -c 2097152 "$file"
`;

async function localPort(pid:number,signal:AbortSignal) {
  try {
    const {stdout}=await promisify(execFile)("/usr/sbin/lsof",["-a","-p",String(pid),"-i","TCP","-n","-P","-F","n"],{signal,timeout:2000});
    return /^n.*?:(\d+)->/m.exec(stdout)?.[1] ?? null;
  } catch {return null;}
}

const SOCKETS=join(homedir(),".afkterm","ssh");
function runRemote(target:SshTarget,args:string[],signal:AbortSignal):Promise<string> {
  return new Promise((resolve,reject)=>{
    // A shared connection kept open for a minute, so the once-a-second look costs one round trip.
    const child=spawn("ssh",["-o","BatchMode=yes","-o","ConnectTimeout=5","-o","ControlMaster=auto","-o",`ControlPath=${SOCKETS}/%C`,"-o","ControlPersist=60",
      ...target.options,"-T","--",target.destination,"sh","-s","--",...args.map(a=>`'${a.replace(/'/g,"")}'`)],{signal,stdio:["pipe","pipe","ignore"]});
    const chunks:Buffer[]=[];
    const timer=setTimeout(()=>child.kill(),8000);
    child.stdout.on("data",(c:Buffer)=>chunks.push(c));
    child.on("error",reject);
    child.on("close",code=>{clearTimeout(timer);code===0?resolve(Buffer.concat(chunks).toString("utf8")):reject(Error(`ssh exited ${code}`));});
    child.stdin.end(REMOTE_SCRIPT);
  });
}

const cache=new Map<string,{pid:string;sessionId:string;version:string;partial:boolean;messages:ClaudeView["messages"]}>();
// The conversation for the Claude at the other end of local ssh process `pid`, or null.
export async function sshClaudeTranscript(pid:number,argv:string[],signal:AbortSignal):Promise<ClaudeView|null> {
  const target=sshTarget(argv);
  if(!target)return null;
  const port=await localPort(pid,signal);
  if(!port)return null;
  await mkdir(SOCKETS,{recursive:true,mode:0o700});
  const key=`${pid}:${port}`;
  const known=cache.get(key);
  const out=await runRemote(target,[port,known?.version ?? "",known?.pid ?? ""],signal);
  const newline=out.indexOf("\n");
  const head=(newline<0?out:out.slice(0,newline)).trim().split(" ");
  if(head.length!==3 || !/^\d+$/.test(head[0])){cache.delete(key);return null;}
  const [remotePid,sessionId,version]=head;
  let entry=known?.version===version && known.sessionId===sessionId?known:undefined;
  if(!entry){
    const body=out.slice(newline+1);
    const size=Number(version.split(":")[0]);
    const partial=size>2097152;
    const text=partial?body.slice(body.indexOf("\n")+1):body;
    entry={pid:remotePid,sessionId,version,partial,messages:transcriptMessages(text,sessionId)};
    cache.set(key,entry);
    if(cache.size>16)cache.delete(cache.keys().next().value!);
  }
  if(!entry.messages.length)return null;
  return {agent:"claude",source:"transcript",identity:`${target.destination}:${sessionId}`,messages:entry.messages,working:false,menu:false,
    notice:entry.partial || entry.messages.length>=120?"Showing recent conversation history.":undefined};
}

// The chat view for that Claude, with what the screen shows it waiting on; null when it can't be read.
export async function sshClaudeView(pid:number,argv:string[],text:string,signal:AbortSignal):Promise<ClaudeView|null> {
  const view=await sshClaudeTranscript(pid,argv,signal).catch(()=>null);
  if(!view)return null;
  const live=liveClaudeState(text);
  const idle=!live.working && !live.prompt && !live.question && !live.menu;
  return {...view,...live,...(idle?{replies:quickReplies(view.messages)}:{})};
}

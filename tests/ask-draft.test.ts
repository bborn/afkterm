import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { draftArgs, pendingDrafts, readDrafts } from "../server/ask-draft";

const entry=(content:unknown[],extra:object={})=>JSON.stringify({type:"assistant",cwd:"/work",message:{content},...extra});
const bash=(id:string,command:string)=>entry([{type:"tool_use",id,name:"Bash",input:{command}}]);
const ask=(id:string)=>entry([{type:"tool_use",id,name:"AskUserQuestion",input:{questions:[]}}]);
const result=(id:string,is_error=false)=>JSON.stringify({type:"user",message:{content:[{type:"tool_result",tool_use_id:id,content:"x",is_error}]}});

test("draftArgs reads a literal, quoted, relative or home path",()=>{
  assert.deepEqual(draftArgs("ask-draft /tmp/a.md","/w"),["/tmp/a.md"]);
  assert.deepEqual(draftArgs("ask-draft 'my draft.md'","/w"),["/w/my draft.md"]);
  assert.deepEqual(draftArgs("cd x && ~/.local/bin/ask-draft ~/d.md","/w"),[`${homedir()}/d.md`]);
});

test("draftArgs looks up a variable set in the same command and skips the heredoc body",()=>{
  const command=`f=/private/tmp/s/dan-reply.md && cat > $f <<'EOF'\n# Reply\n\nask-draft /not/this.md\nEOF\nask-draft "$f"`;
  assert.deepEqual(draftArgs(command,"/w"),["/private/tmp/s/dan-reply.md"]);
  assert.deepEqual(draftArgs(`ask-draft "$HOME/x.md"`,"/w"),[`${homedir()}/x.md`]);
  assert.deepEqual(draftArgs(`ask-draft "$unknown"`,"/w"),[]);
  assert.deepEqual(draftArgs("grep ask-draft HOW-TO.md","/w"),[]);
  assert.deepEqual(draftArgs("cd /p/drafts && cat > go.md <<'EOF'\nx\nEOF\nask-draft go.md 2>&1 | tail -1","/w"),["/p/drafts/go.md"]);
});

test("pendingDrafts keeps only drafts opened since the last dialog was answered",()=>{
  const transcript=[
    bash("b1","ask-draft /tmp/old.md"),ask("q1"),result("q1"),
    bash("b2","ask-draft notes/new.md"),bash("b3","ask-draft notes/new.md"),ask("q2"),
  ].join("\n");
  assert.deepEqual(pendingDrafts(transcript),["/work/notes/new.md"]);
  assert.deepEqual(pendingDrafts(transcript+"\n"+result("q2",true)),[]);
});

test("pendingDrafts ignores sub-agents and partial lines",()=>{
  const transcript=['{"partial',bash("b1","ask-draft /tmp/a.md").replace('"type"','"isSidechain":true,"type"')].join("\n");
  assert.deepEqual(pendingDrafts(transcript),[]);
});

test("readDrafts reads Markdown files and skips missing or other files",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"ask-draft-"));
  await writeFile(join(dir,"a.md"),"# Draft\n\nHello");
  await writeFile(join(dir,"b.txt"),"no");
  const drafts=await readDrafts([join(dir,"a.md"),join(dir,"b.txt"),join(dir,"gone.md")]);
  assert.deepEqual(drafts,[{path:join(dir,"a.md"),text:"# Draft\n\nHello"}]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { activity, command, withHandsFreeNote, withoutHandsFreeNote, heardNothing, newSpeech, reached, speakable, speechParts, userIds } from "../web/speech-text";

test("reads the prose and says where code and tables were, without reading them",()=>{
  const said=speakable("Fixed the **login** redirect in `/Users/bruno/app/src/auth/session.ts`.\n\n```ts\nconst x=1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nWant me to push?");
  assert.equal(said,"Fixed the login redirect in session.ts. Followed by a code block. Followed by a table. Want me to push?");
  assert.equal(speakable("```sh\nnpm test\n```"),"The reply is a code block.");
});

test("lists, headings, links and long inline code read as sentences",()=>{
  assert.equal(speakable("## Changes\n- Added a test\n- Ran `npm test`\n1. See [the docs](https://x.dev) at https://x.dev/a"),
    "Changes. Added a test. Ran npm test. 1, See the docs at a link.");
  assert.equal(speakable("Run `git rebase --onto origin/main feature~3 feature` first."),"Run first.");
});

test("splits a long reply into parts of about 20 seconds",()=>{
  const sentence="This sentence has exactly ten words in it for counting.";
  const parts=speechParts(Array(12).fill(sentence).join(" "));
  assert.equal(parts.length,3);
  assert.ok(parts.every(p=>p.split(" ").length<=55));
  assert.deepEqual(speechParts("Short one."),["Short one."]);
  assert.deepEqual(speechParts(""),[]);
});

test("ignores Whisper's noise words, and knows the few spoken commands",()=>{
  assert.equal(heardNothing("Thank you."),true);
  assert.equal(heardNothing("[BLANK_AUDIO]"),true);
  assert.equal(heardNothing("Thank you, now run the tests"),false);
  assert.equal(command("Stop.",false),"stop");
  assert.equal(command("Repeat that, please",false),"repeat");
  assert.equal(command("Exit hands-free.",false),"exit");
  assert.equal(command("Yeah.",true),"more");
  assert.equal(command("Yeah.",false),null);
  assert.equal(command("No thanks",true),"no-more");
  assert.equal(command("Stop using the old API",false),null);
});

test("updates while Claude works are short; the last message is read in full, without repeating its start",()=>{
  const state={spoken:new Map<string,number>(),finished:new Set<string>(["old"])};
  const msg=(id:string,text:string,role="assistant")=>({id,role,text});
  const long="Checking the logs now. Then I'll look at the detector code and see why the pause never ends. After that I'll run the tests again and report back with what I find. It should not take more than a few minutes, I think.";
  const first=newSpeech([msg("old","Earlier."),msg("u1","yes go","user"),msg("a1",long),msg("t","{}","tool")],null,state);
  assert.deepEqual(first.map(s=>[s.id,s.final,s.sentences.length]),[["a1",false,3]]);
  assert.deepEqual(newSpeech([msg("a1",long)],null,state),[]);
  // Two updates arrive while one was being read: only the newer is spoken.
  const behind=newSpeech([msg("a1",long),msg("a2","Found it."),msg("a3","Fixing it now.")],null,state);
  assert.deepEqual(behind.map(s=>s.id),["a3"]);
  // The turn ends on a message whose start was read as an update.
  const last=newSpeech([msg("a3","Fixing it now."),msg("a4",long)],"a4",state);
  assert.deepEqual(last.map(s=>[s.id,s.final]),[["a4",true]]);
  assert.equal(last[0].sentences.length,4);
  const resumed=newSpeech([msg("a5",long)],null,state);
  assert.equal(resumed[0].sentences.length,3);
  assert.deepEqual(newSpeech([msg("a5",long)],"a5",state)[0].sentences,["It should not take more than a few minutes, I think."]);
});

test("what Claude is doing, from its latest tool call",()=>{
  const tool=(name:string,input:object,status="pending")=>({role:"tool",name,text:JSON.stringify(input),status});
  assert.equal(activity([tool("Bash",{command:"npm test",description:"Run the test suite"})]),"Running the test suite");
  assert.equal(activity([tool("Bash",{command:"git status --short"})]),"Running git");
  assert.equal(activity([tool("Bash",{command:"cd /Users/me/Projects/some/long/place && ls"})]),"Changing folders");
  assert.equal(activity([tool("Bash",{command:"ls",description:"List files in /Users/me/Projects/some/long/place"})]),"Running list files in place");
  assert.equal(activity([tool("Edit",{file_path:"/home/me/app/src/layout.css"})]),"Editing layout.css");
  assert.equal(activity([tool("mcp__claude_ai_Linear__get_issue",{})]),"Using get issue");
  assert.equal(activity([{role:"assistant",text:"Thinking it over"}]),"");
});

test("the ways of saying stop",()=>{
  for(const said of ["Stop.","stop stop","Stop that!","abort","Cancel that."])assert.equal(command(said,false),"stop",said);
  assert.equal(command("stop using the old API",false),null);
});

test("the hands-free note comes off when your message is shown", () => {
  assert.equal(withoutHandsFreeNote(withHandsFreeNote("fix the build")),"fix the build");
  assert.equal(withoutHandsFreeNote("fix the build"),"fix the build");
});

test("tells whether what you said reached Claude",()=>{
  const user=(id:string,text:string)=>({id,role:"user",text});
  const before=userIds([user("a","hello"),{id:"b",role:"assistant",text:"hi"}]);
  assert.equal(reached([user("a","hello")],"hello",before),false);
  // Your earlier message with the same words isn't this one.
  assert.equal(reached([user("a","hello"),user("c","hello\n\n(Hands-free: ...)")],"hello",before),true);
  assert.equal(reached([user("a","hello"),user("c","something else")],"hello",before),false);
  assert.equal(reached([user("c","fix  the\nlogin form please")],"fix the login form please",new Set()),true);
});

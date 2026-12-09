import test from "node:test";
import assert from "node:assert/strict";
import type { Prompt, Question } from "../server/contract";
import { answerPrompt, answerQuestion, describePrompt, describeQuestion, matchLabel, numbersIn, pendingPlan, reviewAnswers } from "../web/voice-answer";

const question=(o:Partial<Question>={}):Question=>({
  tabs:[{label:"Pricing",answered:false}],submitTab:false,prompt:"Which plan should the trial start on?",multiSelect:false,
  options:[{key:"1",label:"Starter (Recommended)",checked:false},{key:"2",label:"Growth",checked:false},{key:"3",label:"Skip the trial",checked:false}],
  other:{key:"4",text:"",checked:false},cursor:"option:0",...o,
});
const permission:Prompt={question:"Do you want to proceed?",text:"Bash command\n\n  rm -rf build\n  Remove the old build\n\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask\n     again for rm\n  3. No, and tell Claude what to do differently (esc)",
  options:[{key:"1",label:"Yes",selected:true},{key:"2",label:"Yes, and don't ask",detail:"again for rm",selected:false},{key:"3",label:"No, and tell Claude what to do differently (esc)",selected:false}]};

test("numbers said in the ways people say them",()=>{
  assert.deepEqual(numbersIn("two"),[2]);
  assert.deepEqual(numbersIn("Option 3."),[3]);
  assert.deepEqual(numbersIn("the second one"),[2]);
  assert.deepEqual(numbersIn("go with number one"),[1]);
  assert.deepEqual(numbersIn("one and three"),[1,3]);
  assert.deepEqual(numbersIn("to"),[2]);
  assert.deepEqual(numbersIn("option for"),[4]);
  assert.equal(numbersIn("for the billing page"),null);
  assert.equal(numbersIn("two of them are wrong"),null);
});

test("an option is matched by its words, unless more or a 'not' was said",()=>{
  const labels=["Send (Recommended)","Edit","Skip"];
  assert.equal(matchLabel("send it",labels),0);
  assert.equal(matchLabel("Skip.",labels),2);
  assert.equal(matchLabel("don't send",labels),-1);
  assert.equal(matchLabel("send it to the whole list after lunch tomorrow",labels),-1);
});

test("a spoken answer to a question picks an option, or goes in as your own answer",()=>{
  const q=question();
  assert.deepEqual(answerQuestion("two",q),{kind:"answer",answers:[{op:"select",index:1}],said:"Picked Growth."});
  assert.deepEqual(answerQuestion("Growth.",q),{kind:"answer",answers:[{op:"select",index:1}],said:"Picked Growth."});
  assert.deepEqual(answerQuestion("go with your recommendation",q),{kind:"answer",answers:[{op:"select",index:0}],said:"Picked Starter."});
  assert.deepEqual(answerQuestion("Start them on Growth but with a 30 day trial",q),
    {kind:"answer",answers:[{op:"other",text:"Start them on Growth but with a 30 day trial"}],said:"Sent your answer."});
  assert.equal(answerQuestion("repeat that",q).kind,"repeat");
  assert.equal(answerQuestion("tell me more",q).kind,"details");
  assert.deepEqual(answerQuestion("never mind",q),{kind:"answer",answers:[{op:"cancel"}],said:"Cancelled the question."});
  assert.equal(answerQuestion("seven",question({other:undefined})).kind,"unclear");
});

test("several picks check and uncheck to match, then move on",()=>{
  const q=question({multiSelect:true,submit:"Submit",options:[{key:"1",label:"Email",checked:true},{key:"2",label:"SMS",checked:false},{key:"3",label:"Push",checked:false}]});
  assert.deepEqual(answerQuestion("two and three",q),{kind:"answer",answers:[{op:"toggle",index:0},{op:"toggle",index:1},{op:"toggle",index:2},{op:"next"}],said:"Picked SMS, and Push."});
});

test("an option with a note, where the dialog takes notes",()=>{
  const q=question({preview:"",notes:{text:"",editing:false}});
  assert.deepEqual(answerQuestion("Two, but only for the annual plan",q),{kind:"answer",answers:[{op:"select",index:1,notes:"but only for the annual plan"}],said:"Picked Growth, with your note."});
});

test("several questions: skip, go back, and submit at the end",()=>{
  const tabs=[{label:"Plan",answered:true},{label:"Seats",answered:false}];
  assert.deepEqual(answerQuestion("skip",question({tabs})).kind==="answer" && answerQuestion("skip",question({tabs})),{kind:"answer",answers:[{op:"tab",direction:1}],said:"Skipped."});
  const review=question({tabs,submitTab:true,review:{answers:[{question:"Which plan should the trial start on? It decides the price.",answer:"Growth"},{question:"How many seats?",answer:""}],message:""}});
  assert.deepEqual(answerQuestion("submit",review),{kind:"answer",answers:[{op:"submit"}],said:"Submitted."});
  assert.deepEqual(answerQuestion("go back",review),{kind:"answer",answers:[{op:"tab",direction:-1}],said:"Going back."});
  assert.equal(answerQuestion("Growth",review).kind,"unclear");
  assert.equal(describeQuestion(review,"Claude"),"Ready to send your answers. Plan: Growth. Seats: No answer. Say submit, or go back.");
  assert.deepEqual(reviewAnswers({...review,tabs:[tabs[0]]}),["Which plan should the trial start on?: Growth","How many seats?: No answer"]);
});

test("permission menus: yes, always, no with what to do instead",()=>{
  assert.deepEqual(answerPrompt("yes",permission),{kind:"choose",key:"1",said:"Yes."});
  assert.deepEqual(answerPrompt("Yeah, go ahead.",permission),{kind:"choose",key:"1",said:"Yes."});
  assert.deepEqual(answerPrompt("yes and don't ask again",permission),{kind:"choose",key:"2",said:"Yes, and don't ask again for rm."});
  assert.deepEqual(answerPrompt("No, delete only the dist folder instead",permission),
    {kind:"choose",key:"3",said:"No, and tell Claude what to do differently.",then:"delete only the dist folder instead"});
  assert.deepEqual(answerPrompt("no",permission),{kind:"choose",key:"3",said:"No, and tell Claude what to do differently."});
  assert.deepEqual(answerPrompt("three",permission),{kind:"choose",key:"3",said:"No, and tell Claude what to do differently."});
  assert.equal(answerPrompt("what command",permission).kind,"details");
  assert.equal(answerPrompt("purple",permission).kind,"unclear");
});

test("questions and menus are read out with their options",()=>{
  assert.equal(describeQuestion(question(),"Claude"),
    "Claude is asking. Which plan should the trial start on? Option 1, Starter, recommended. Option 2, Growth. Option 3, Skip the trial. Say a number, or your own answer.");
  assert.equal(describePrompt(permission,"Claude"),
    "Claude is asking. Bash command. rm -rf build Remove the old build. Do you want to proceed? 1, Yes. 2, Yes, and don't ask again for rm. 3, No, and tell Claude what to do differently. Say yes, no, or a number.");
});

test("a plan waiting for approval is found, even when cut short",()=>{
  const tool=(text:string)=>({role:"tool",name:"ExitPlanMode",text});
  assert.equal(pendingPlan([{role:"user",text:"plan it"},tool(JSON.stringify({plan:"# Plan\n1. Do it"}))]),"# Plan\n1. Do it");
  assert.equal(pendingPlan([tool('{\n  "plan": "# Plan\\n1. Do the first')]),"# Plan\n1. Do the first");
  assert.equal(pendingPlan([tool(JSON.stringify({plan:"old"})),{role:"user",text:"no"}]),null);
});

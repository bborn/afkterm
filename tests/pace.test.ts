import test from "node:test";
import assert from "node:assert/strict";
import { Pace, parsePace } from "../server/pace";
import { fakePace } from "../server/fake";

test("reads the usage-pace output and drops fields it doesn't use",async()=>{
  const d=parsePace(await fakePace());
  assert.deepEqual(d.accounts.map(a=>a.name),["Personal","Work"]);
  assert.equal(d.agy[1].idle,true);
  assert.equal((d.accounts[0] as Record<string,unknown>).uuid,undefined);
  const long=parsePace(JSON.stringify({now:1,accounts:[{name:"A",used:5,series:Array.from({length:900},(_,i)=>[i/900,100-i/9])}]}));
  assert.equal(long.accounts[0].series.length,240);
  assert.deepEqual(long.accounts[0].series.at(-1),[899/900,100-899/9]);
});

test("reports the command's own error and bad output",()=>{
  assert.throws(()=>parsePace('{"error":"ssh mona failed","now":1}'),/ssh mona failed/);
  assert.throws(()=>parsePace("Traceback"),/didn't print JSON/);
  assert.throws(()=>parsePace('{"now":1,"accounts":[{"used":3}]}'),/expected format/);
});

test("runs the command at most every 5 minutes and keeps the last numbers on failure",async()=>{
  let clock=0,runs=0,fail=false;
  const pace=new Pace(async()=>{runs++;if(fail)throw new Error("offline");return JSON.stringify({now:runs,accounts:[{name:"A",used:runs}]});},5*60*1000,()=>clock);
  const [a,b]=await Promise.all([pace.get(),pace.get()]);
  assert.equal(runs,1);assert.equal(a.data?.accounts[0].used,1);assert.equal(b.data?.accounts[0].used,1);
  clock=60000;await pace.get();assert.equal(runs,1);
  await pace.get(true);assert.equal(runs,2);            // a refresh 15s+ after the last run
  clock=60000+5000;await pace.get(true);assert.equal(runs,2);
  fail=true;clock=10*60*1000;
  const stale=await pace.get();
  assert.equal(stale.error,"offline");assert.equal(stale.data?.accounts[0].used,2);
});

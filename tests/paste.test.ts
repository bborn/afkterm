import test from "node:test";
import assert from "node:assert/strict";
import { bracketed, pasteAndSubmit } from "../server/paste";

test("Enter goes on its own, after the paste has been taken in",async()=>{
  const steps:string[]=[];let pasted=0;
  await pasteAndSubmit(async()=>{steps.push("paste");pasted=Date.now();},async()=>{steps.push("enter");assert.ok(Date.now()-pasted>=40);},50);
  assert.deepEqual(steps,["paste","enter"]);
});

test("a failed paste never presses Enter",async()=>{
  const steps:string[]=[];
  await assert.rejects(pasteAndSubmit(async()=>{throw Error("gone");},async()=>{steps.push("enter");},1),/gone/);
  assert.deepEqual(steps,[]);
});

test("the paste is bracketed so newlines stay in the message",()=>{
  assert.equal(bracketed("a\nb"),"\x1b[200~a\nb\x1b[201~");
});

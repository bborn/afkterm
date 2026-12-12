import test from "node:test";
import assert from "node:assert/strict";
import { sshTarget } from "../server/ssh-claude";

test("finds the destination and the options that pick the account",()=>{
  assert.deepEqual(sshTarget(["ssh","dev@box"]),{destination:"dev@box",options:[]});
  assert.deepEqual(sshTarget(["/usr/bin/ssh","-tA","-p","2222","-i","/k","-o","User=dev","box"]),{destination:"box",options:["-p","2222","-i","/k","-o","User=dev"]});
  assert.deepEqual(sshTarget(["ssh","-lroot","box","claude"]),{destination:"box",options:["-l","root"]});
  assert.deepEqual(sshTarget(["ssh","-L","8000:localhost:8000","box"]),{destination:"box",options:[]});
  assert.equal(sshTarget(["ssh","-p"]),null);
  assert.equal(sshTarget(["mosh","box"]),null);
});

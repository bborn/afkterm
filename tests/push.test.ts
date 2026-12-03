import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionSchema, type Session } from "../server/contract";
import { generateKeyPairSync, verify } from "node:crypto";
import { ApnsError, bearer, keyIdFromName, payload, saveApns, loadApns, type ApnsMessage } from "../server/apns";
import { Push } from "../server/push";

const agent=(id:string,attention:Session["attention"],turn=1,ask="")=>sessionSchema.parse({
  id,name:id,tabName:`🛠️ ${id}`,windowId:1,windowName:"",tabIndex:1,paneIndex:1,tty:"",profile:"",cwd:"/",
  processing:false,atPrompt:true,selected:false,claude:true,attention,ask,turn,
});
const sub=(n:number)=>({subscription:{endpoint:`https://web.push.apple.com/${n}`,keys:{p256dh:"k",auth:"a"}}});

function setup() {
  const file=join(mkdtempSync(join(tmpdir(),"afkterm-push-")),"push.json");
  const sent:{endpoint:string;body:{title:string;body:string;badge:number;url:string}}[]=[];
  let fail:number|null=null;
  const push=new Push(file,async(s,payload)=>{
    if(fail!==null)throw Object.assign(new Error("gone"),{statusCode:fail});
    sent.push({endpoint:s.endpoint,body:JSON.parse(payload)});
  });
  return {file,push,sent,failWith:(status:number|null)=>{fail=status;}};
}

test("tells a phone when an agent starts needing you or finishes a new turn, once",async()=>{
  const {push,sent}=setup();
  push.on(sub(1),true);
  await push.check([agent("Sales",null),agent("Eng","blocked")]);
  assert.equal(sent.length,0,"the first look after a restart is quiet");
  await push.check([agent("Sales","done",2),agent("Eng","blocked",1,"answer: Ship it?")]);
  assert.deepEqual(sent.map(s=>[s.body.title,s.body.body,s.body.badge]),[["🛠️ Sales","Done",2]]);
  await push.check([agent("Sales","done",2),agent("Eng",null)]);
  await push.check([agent("Sales","done",3),agent("Eng","blocked",1,"answer: Ship it?")]);
  assert.deepEqual(sent.slice(1).map(s=>s.body.body),["Done","answer: Ship it?"]);
  assert.equal(sent[2].body.url,"/s/Eng");
});

test("phones that only want blocked agents, or have afkterm open, aren't told",async()=>{
  const {push,sent}=setup();
  const quiet=push.on(sub(1),false);
  const open=push.on(sub(2),true);
  await push.check([agent("A",null),agent("B",null)]);
  push.touch(open,1000);
  await push.check([agent("A","done",2),agent("B","blocked")],5000);
  assert.deepEqual(sent.map(s=>[s.endpoint,s.body.title]),[[sub(1).subscription.endpoint,"🛠️ B"]]);
  assert.ok(push.has(quiet));
});

test("a phone that removed the app is forgotten, and the key stays private",async()=>{
  const {file,push,failWith}=setup();
  const id=push.on(sub(1),true);
  assert.equal(push.on(sub(1),false),id,"turning it on again keeps one entry");
  await push.check([agent("A",null)]);
  failWith(410);
  await push.check([agent("A","blocked")]);
  assert.equal(push.phones,0);
  assert.equal(statSync(file).mode & 0o777,0o600);
  const again=new Push(file,async()=>{});
  assert.equal(again.publicKey,JSON.parse(readFileSync(file,"utf8")).vapid.publicKey);
});

test("the iPhone app is told through Apple, and forgotten when Apple says it's gone",async()=>{
  const file=join(mkdtempSync(join(tmpdir(),"afkterm-push-")),"push.json");
  const told:[string,string,ApnsMessage][]=[];
  let gone=false;
  const push=new Push(file,async()=>{throw new Error("web push isn't used here");},undefined,async(token,env,m)=>{
    if(gone)throw new ApnsError(410,"Unregistered");
    told.push([token,env,m]);
  });
  const token="ab".repeat(32);
  const id=push.on({app:{token,env:"production"}},false);
  assert.equal(push.on({app:{token:"cd".repeat(32),env:"production"}},false,id),id,"a new token from the same phone replaces the old one");
  await push.check([agent("A",null),agent("B",null)]);
  await push.check([agent("A","blocked",1,"answer: Ship it?"),agent("B","done",2)]);
  assert.deepEqual(told.map(([t,e,m])=>[t,e,m.title,m.body,m.urgent,m.badge]),[["cd".repeat(32),"production","🛠️ A","answer: Ship it?",true,2]]);
  gone=true;
  await push.check([agent("A",null),agent("B",null)]);
  await push.check([agent("A","blocked"),agent("B",null)]);
  assert.equal(push.phones,0);
});

test("an Apple push key is kept privately and signs a token Apple can check",()=>{
  const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"P-256"});
  const dir=mkdtempSync(join(tmpdir(),"afkterm-apns-"));
  const keyFile=join(dir,"AuthKey_ABC123DEFG.p8");
  writeFileSync(keyFile,privateKey.export({type:"pkcs8",format:"pem"}));
  assert.equal(keyIdFromName(keyFile),"ABC123DEFG");
  const file=join(dir,"apns.json");
  saveApns({keyFile,teamId:"7YBX3359H4"},file);
  assert.equal(statSync(file).mode & 0o777,0o600);
  const config=loadApns(file)!;
  assert.equal(config.keyId,"ABC123DEFG");
  assert.equal(config.topic,"com.bborn.afkterm");
  const [head,claims,signature]=bearer(config,privateKey,1_700_000_000_000).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head,"base64url").toString()),{alg:"ES256",kid:"ABC123DEFG"});
  assert.deepEqual(JSON.parse(Buffer.from(claims,"base64url").toString()),{iss:"7YBX3359H4",iat:1_700_000_000});
  assert.ok(verify("sha256",Buffer.from(`${head}.${claims}`),{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url")));
  assert.deepEqual(payload({title:"A",body:"Done",tag:"s1",url:"/s/s1",badge:1,urgent:false}),
    {aps:{alert:{title:"A",body:"Done"},badge:1,sound:"default","thread-id":"s1"},tag:"s1",url:"/s/s1"});
});

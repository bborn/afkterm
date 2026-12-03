import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { connect, constants, type ClientHttp2Session } from "node:http2";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { CONFIG_DIR } from "./config";

// Notifications for the afkterm iPhone app, sent straight to Apple's push
// service. You make a key in your Apple developer account (Keys → Apple Push
// Notifications service) and give it to `afkterm apns`; the Mac signs each
// request with it.

export const APNS_FILE=join(CONFIG_DIR,"apns.json");
export const DEFAULT_TOPIC="com.bborn.afkterm";

const fileSchema=z.object({
  keyId:z.string().regex(/^[A-Z0-9]{10}$/),
  teamId:z.string().regex(/^[A-Z0-9]{10}$/),
  topic:z.string().min(1),
  key:z.string().includes("PRIVATE KEY"),
});
export type ApnsConfig=z.infer<typeof fileSchema>;
export const apnsEnv=z.enum(["production","development"]);
export type ApnsEnv=z.infer<typeof apnsEnv>;

export type ApnsMessage={title:string;body:string;tag:string;url:string;badge:number;urgent:boolean};
export type ApnsSend=(token:string,env:ApnsEnv,message:ApnsMessage)=>Promise<void>;

// AuthKey_ABC123DEFG.p8 is the name Apple gives the download; the key ID is in it.
export function keyIdFromName(path:string) {
  return /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(basename(path))?.[1];
}

export function saveApns({keyFile,keyId,teamId,topic=DEFAULT_TOPIC}:{keyFile:string;keyId?:string;teamId:string;topic?:string},file=APNS_FILE) {
  const key=readFileSync(keyFile,"utf8");
  createPrivateKey(key);   // throws on anything that isn't a key
  const config=fileSchema.parse({keyId:keyId ?? keyIdFromName(keyFile),teamId,topic,key});
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  writeFileSync(file,JSON.stringify(config,null,2)+"\n",{mode:0o600});
  chmodSync(file,0o600);
  return config;
}

export function loadApns(file=APNS_FILE):ApnsConfig|null {
  try {return fileSchema.parse(JSON.parse(readFileSync(file,"utf8")));} catch {return null;}
}

export function payload(m:ApnsMessage) {
  return {
    aps:{alert:{title:m.title,body:m.body},badge:m.badge,sound:"default","thread-id":m.tag},
    tag:m.tag, url:m.url,
  };
}

// The signed token Apple asks for. It's good for an hour; Apple wants a new one
// no more than every 20 minutes, so it's kept for 40.
export function bearer(config:ApnsConfig,key:KeyObject,now=Date.now()) {
  const part=(value:object)=>Buffer.from(JSON.stringify(value)).toString("base64url");
  const head=`${part({alg:"ES256",kid:config.keyId})}.${part({iss:config.teamId,iat:Math.floor(now/1000)})}`;
  return `${head}.${sign("sha256",Buffer.from(head),{key,dsaEncoding:"ieee-p1363"}).toString("base64url")}`;
}

export class ApnsError extends Error {
  constructor(public statusCode:number,public reason:string){super(`APNs ${statusCode} ${reason}`);}
  // The app was removed, or notifications were turned off for it.
  get gone(){return this.statusCode===410 || this.reason==="BadDeviceToken" || this.reason==="Unregistered";}
}

export function apnsSender(config:ApnsConfig):ApnsSend {
  const key=createPrivateKey(config.key);
  let token={value:"",at:0};
  const sessions=new Map<ApnsEnv,ClientHttp2Session>();
  const session=(env:ApnsEnv)=>{
    const open=sessions.get(env);
    if(open && !open.closed && !open.destroyed)return open;
    const fresh=connect(env==="production"?"https://api.push.apple.com":"https://api.sandbox.push.apple.com");
    fresh.on("error",()=>sessions.delete(env));
    fresh.on("close",()=>sessions.delete(env));
    // Don't keep afkterm alive just for an idle connection.
    fresh.unref();
    sessions.set(env,fresh);
    return fresh;
  };
  return (device,env,message)=>new Promise((resolve,reject)=>{
    const now=Date.now();
    if(now-token.at>40*60*1000)token={value:bearer(config,key,now),at:now};
    const req=session(env).request({
      [constants.HTTP2_HEADER_METHOD]:"POST",
      [constants.HTTP2_HEADER_PATH]:`/3/device/${device}`,
      authorization:`bearer ${token.value}`,
      "apns-topic":config.topic,
      "apns-push-type":"alert",
      "apns-priority":message.urgent?"10":"5",
      "apns-expiration":String(Math.floor(now/1000)+3600),
      // A newer alert for the same agent replaces the older one on the phone.
      "apns-collapse-id":message.tag.slice(0,64),
    });
    let status=0, body="";
    req.setTimeout(15000,()=>req.close(constants.NGHTTP2_CANCEL));
    req.on("response",headers=>{status=Number(headers[constants.HTTP2_HEADER_STATUS]);});
    req.on("data",chunk=>{body+=chunk;});
    req.on("end",()=>{
      if(status===200)return resolve();
      let reason="";
      try {reason=(JSON.parse(body) as {reason?:string}).reason ?? "";} catch { /* No body. */ }
      // An old token goes with this error; get a new one next time.
      if(reason==="ExpiredProviderToken")token.at=0;
      reject(new ApnsError(status,reason));
    });
    req.on("error",reject);
    req.end(JSON.stringify(payload(message)));
  });
}

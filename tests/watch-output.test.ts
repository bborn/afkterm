import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frame, watchOutput } from "../server/hc";

// A herdr-core stand-in: hello, terminal.get, an observe attach on channel 7, then whatever the test sends.
async function fakeCore(onAttach:(socket:Socket,params:any)=>void) {
  const path=join(await mkdtemp(join(tmpdir(),"hc-")),"core.sock");
  const seen:{credits:number[];closed:boolean}={credits:[],closed:false};
  const server=createServer(socket=>{
    let buffer=Buffer.alloc(0),hello=false;
    socket.on("data",chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      if(!hello){
        const nl=buffer.indexOf(10);if(nl<0)return;
        buffer=buffer.subarray(nl+1);hello=true;
        socket.write(JSON.stringify({jsonrpc:"2.0",id:1,result:{}})+"\n");
      }
      while(buffer.length>=9){
        const channel=buffer.readUInt32LE(0),kind=buffer.readUInt8(4),length=buffer.readUInt32LE(5);
        if(buffer.length<9+length)return;
        const payload=buffer.subarray(9,9+length);buffer=buffer.subarray(9+length);
        if(channel===7){if(kind===1)seen.credits.push(payload.readUInt32LE(0));if(kind===2)seen.closed=true;continue;}
        const req=JSON.parse(payload.toString());
        const reply=(result:unknown)=>socket.write(frame(0,0,Buffer.from(JSON.stringify({jsonrpc:"2.0",id:req.id,result}))));
        if(req.method==="terminal.get")reply({cols:120,rows:40,state:"live"});
        if(req.method==="terminal.attach"){reply({channel:7,resize_notifications:true,automatic_input:false,terminal:{}});onAttach(socket,req.params);}
      }
    });
  });
  await new Promise<void>(r=>server.listen(path,r));
  return {path,seen,close:()=>server.close()};
}
const until=async(ok:()=>boolean)=>{for(let i=0;i<100 && !ok();i++)await new Promise(r=>setTimeout(r,10));assert.ok(ok());};

test("reports each draw, credits what it read, and attaches only to watch",async()=>{
  let attach:any, socket!:Socket;
  const core=await fakeCore((s,params)=>{attach=params;socket=s;});
  let draws=0;const ends:string[]=[];
  const stop=watchOutput(core.path,"t5",()=>draws++,reason=>ends.push(reason));
  await until(()=>!!socket);
  assert.deepEqual(attach,{terminal:"t5",cols:120,rows:40,observe:true,resize_notifications:true});
  socket.write(frame(7,0,Buffer.from("hello")));
  socket.write(frame(7,3,Buffer.from([120,0,40,0])));      // a resize isn't a draw
  socket.write(frame(7,0,Buffer.from("world!")));
  await until(()=>draws===2 && core.seen.credits.length===2);
  assert.deepEqual(core.seen.credits,[5,6]);
  stop();
  await until(()=>core.seen.closed);
  assert.deepEqual(ends,[]);                                // stopping isn't an ending to report
  core.close();
});

test("tells the caller when the core closes the stream",async()=>{
  let socket!:Socket;
  const core=await fakeCore(s=>{socket=s;});
  const ends:string[]=[];
  watchOutput(core.path,"t5",()=>{},reason=>ends.push(reason));
  await until(()=>!!socket);
  socket.write(frame(7,2,Buffer.from("{}")));
  await until(()=>ends.length===1);
  assert.equal(ends[0],"stream closed");
  core.close();
});

test("tells the caller when there's no core to watch",async()=>{
  const ends:string[]=[];
  watchOutput(join(tmpdir(),"no-such-core.sock"),"t5",()=>{},reason=>ends.push(reason));
  await until(()=>ends.length===1);
});

import { execFile } from "node:child_process";
import { z } from "zod";

// Weekly usage against even pace, from a command you choose (`afkterm pace <command>`).
// The command prints JSON: {now, accounts:[…], agy?:[…]}, one entry per account or
// model group with how much of its week is used, how far ahead of or behind an even
// pace that is, and when it resets. It's the format of the usage-pace Herdr mod's fetch.py.

const num=z.number().finite();
const ts=num.nullable().optional();
const accountSchema=z.object({
  name:z.string().max(60),
  compact_name:z.string().max(60).optional(),
  idle:z.boolean().default(false),
  used:num,                        // % of the week used
  delta:num.default(0),            // used minus even pace; above 0 is behind
  reset:ts,                        // unix seconds
  runs_out:ts,                     // when the current burn rate hits 100%
  rate:num.nullable().optional(),  // % per day lately
  need:num.nullable().optional(),  // % per day that lasts to reset
  five:z.object({used:num,reset:ts}).nullable().optional(),   // the 5-hour window
  series:z.array(z.tuple([num,num])).max(2000).default([]),  // [fraction of week, % left]
  proj:z.tuple([num,num]).nullable().optional(),              // where the burn rate leads
  error:z.string().max(300).nullable().optional(),
}).transform(a=>({...a,series:thin(a.series,240)}));
const outputSchema=z.object({
  now:num,
  accounts:z.array(accountSchema).max(20).default([]),
  agy:z.array(accountSchema).max(20).default([]),
});
export type PaceData=z.infer<typeof outputSchema>;
export type PaceAccount=PaceData["accounts"][number];

// Keep the shape of a long series with fewer points; the last one always stays.
function thin<T>(points:T[],max:number) {
  if(points.length<=max)return points;
  const step=points.length/max;
  const out=Array.from({length:max-1},(_,i)=>points[Math.floor(i*step)]);
  return [...out,points.at(-1)!];
}

export function parsePace(stdout:string):PaceData {
  let value:unknown;
  try {value=JSON.parse(stdout);} catch {throw new Error("The pace command didn't print JSON.");}
  const error=(value as {error?:unknown})?.error;
  if(typeof error==="string")throw new Error(error.slice(0,200));
  const parsed=outputSchema.safeParse(value);
  if(!parsed.success)throw new Error(`The pace command's output isn't in the expected format: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

export type PaceRunner=()=>Promise<string>;
export const commandRunner=(argv:string[]):PaceRunner=>()=>new Promise((resolve,reject)=>{
  execFile(argv[0],argv.slice(1),{timeout:60000,maxBuffer:4*1024*1024},(error,stdout,stderr)=>{
    if(error)reject(new Error((String(stderr).trim().split("\n").at(-1) || error.message).slice(0,200)));
    else resolve(String(stdout));
  });
});

// Runs the command at most every 5 minutes, and only when a phone asks.
export class Pace {
  private last:{data:PaceData|null;error:string|null;at:number}|null=null;
  private running:Promise<void>|null=null;
  constructor(private run:PaceRunner,private every=5*60*1000,private now=()=>Date.now()){}

  async get(refresh=false) {
    const fresh=this.last && this.now()-this.last.at<(refresh?15000:this.every);
    if(!fresh)await (this.running??=this.fetch().finally(()=>{this.running=null;}));
    const {data,error,at}=this.last!;
    return {data,error,at};
  }

  private async fetch() {
    try {this.last={data:parsePace(await this.run()),error:null,at:this.now()};}
    // Keep showing the last good numbers, marked stale.
    catch(e){this.last={data:this.last?.data ?? null,error:e instanceof Error?e.message:String(e),at:this.now()};}
  }
}

import { useEffect, useState } from "react";
import { api, errorMessage, useStoredState, type PaceAccount, type PaceData } from "./api";

// Weekly usage against even pace (`afkterm pace`), above the tab list. Folded, one
// line per account; open, a chart of what's left over the week for each: 100% at the
// start, 0 at reset. The dashed diagonal is even pace, so above it lasts the week.

const POLL_MS=5*60*1000;
const FIVE_HIGH=75;   // the 5-hour window turns red here, as in the Herdr mod

function dur(sec:number) {
  if(sec<=0)return "now";
  const d=Math.floor(sec/86400),h=Math.floor(sec%86400/3600),m=Math.floor(sec%3600/60);
  return d>0?`${d}d ${h}h`:h>0?`${h}h ${m}m`:`${m}m`;
}
function day(ts:number) {
  const d=new Date(ts*1000);
  return d.toLocaleString(undefined,{weekday:"short",hour:"numeric",minute:d.getMinutes()?"2-digit":undefined});
}
const ago=(ms:number)=>{const s=Math.max(0,Math.round((Date.now()-ms)/1000));return s<60?"just now":`${dur(s)} ago`;};

type State={data:PaceData|null;error:string|null;at:number}|null;

export function PacePanel() {
  const [state,setState]=useState<State>(null);
  const [configured,setConfigured]=useState(true);
  const [loading,setLoading]=useState(false);
  const [open,setOpen]=useStoredState("pace-open",false);
  const [,tick]=useState(0);

  const load=async(refresh=false)=>{
    setLoading(true);
    try {
      const r=await api.pace(refresh);
      if(!r.configured){setConfigured(false);return;}
      setState({data:r.data,error:r.error,at:r.at});
    } catch(e){setState(s=>({data:s?.data ?? null,error:errorMessage(e),at:s?.at ?? Date.now()}));}
    finally{setLoading(false);}
  };
  useEffect(()=>{
    void load();
    const poll=setInterval(()=>{if(document.visibilityState==="visible")void load();},POLL_MS);
    const clock=setInterval(()=>tick(n=>n+1),30000);
    const back=()=>{if(document.visibilityState==="visible")void load();};
    document.addEventListener("visibilitychange",back);
    return ()=>{clearInterval(poll);clearInterval(clock);document.removeEventListener("visibilitychange",back);};
  },[]);

  if(!configured)return null;
  const d=state?.data;
  const now=Math.floor(Date.now()/1000);
  const active=d?[...d.accounts,...d.agy.filter(a=>!a.idle && a.reset!=null)]:[];
  const status=loading?"Updating…":state?.error?"stale":state?ago(state.at):"";

  return <section className="pace" data-open={open || undefined} aria-label="Weekly pace">
    <button type="button" className="pace-header" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <span>{open?"▾":"▸"} Weekly pace</span>
      <span className="pace-status" data-stale={!!state?.error || undefined}>{status}</span>
    </button>
    {!d && state?.error && <p className="pace-error">{state.error}</p>}
    {d && !open && <div className="pace-rows">{active.map(a=><Compact key={`${a.compact_name ?? a.name}`} a={a} now={now} />)}</div>}
    {d && open && <div className="pace-accounts">
      {d.accounts.map(a=><Account key={`c-${a.name}`} a={a} now={now} />)}
      {d.agy.length>0 && <p className="pace-divider">Antigravity</p>}
      {d.agy.map(a=><Account key={`agy-${a.name}`} a={a} now={now} />)}
      {state?.error && <p className="pace-error">Couldn't update: {state.error}</p>}
      <button type="button" className="pace-refresh" disabled={loading} onClick={()=>void load(true)}>{loading?"Updating…":"Refresh"}</button>
    </div>}
  </section>;
}

const left=(a:PaceAccount)=>`${Math.round(100-a.used)}% left`;
const behind=(a:PaceAccount)=>a.delta>0;

function Verdict({a,now}:{a:PaceAccount;now:number}) {
  if(a.runs_out)return <span className="pace-bad">out in {dur(a.runs_out-now)}</span>;
  if(a.five && a.five.used>=FIVE_HIGH)return <span className="pace-bad">5h {Math.round(a.five.used)}%</span>;
  return <span className="pace-good">ok</span>;
}

function Compact({a,now}:{a:PaceAccount;now:number}) {
  return <div className="pace-row">
    <span className="pace-name">{a.compact_name ?? a.name}</span>
    <span>{left(a)}</span>
    <span className={behind(a)?"pace-bad":"pace-good"}>{behind(a)?"−":"+"}{Math.abs(Math.round(a.delta))} vs pace</span>
    <span className="pace-end"><Verdict a={a} now={now} /></span>
  </div>;
}

function Account({a,now}:{a:PaceAccount;now:number}) {
  if(a.idle || a.reset==null)return <div className="pace-row">
    <span className="pace-name">{a.name}</span><span className="pace-dim">{left(a)}</span><span className="pace-end pace-dim">idle</span>
  </div>;
  const ok=a.rate!=null && a.need!=null && a.rate<=a.need;
  return <div className="pace-account">
    <div className="pace-row">
      <span className="pace-name">{a.name}</span>
      <span>{left(a)}</span>
      <span className={behind(a)?"pace-bad":"pace-good"}>{Math.abs(Math.round(a.delta))} {behind(a)?"behind":"ahead of"} pace</span>
      <span className="pace-end">{a.runs_out?<span className="pace-bad">out in {dur(a.runs_out-now)}</span>:<span className="pace-good">lasts to reset</span>}</span>
    </div>
    <Chart a={a} />
    {a.five && <div className="pace-five">
      <span className="pace-dim">5h</span>
      <span className="pace-bar"><span data-high={a.five.used>=FIVE_HIGH || undefined} style={{width:`${Math.min(100,Math.max(0,a.five.used))}%`}} /></span>
      <span className={a.five.used>=FIVE_HIGH?"pace-bad":"pace-good"}>{Math.round(a.five.used)}%</span>
      <span className="pace-dim">{a.five.reset?`resets ${day(a.five.reset)}`:"idle"}</span>
    </div>}
    <div className="pace-row pace-small">
      <span className={ok?"pace-good":"pace-bad"}>{a.rate!=null && a.need!=null?`burn ${Math.round(a.rate)}%/day (budget ${Math.round(a.need)}%/day)`:""}</span>
      <span className="pace-end pace-dim">resets {day(a.reset)}</span>
    </div>
    {a.error && <p className="pace-error">{a.error}</p>}
  </div>;
}

// x: fraction of the week, y: % left. Drawn in a 100×50 box stretched to the width.
function Chart({a}:{a:PaceAccount}) {
  const H=50;
  const y=(r:number)=>(1-r/100)*H;
  const pts=a.series;
  const last=pts.at(-1);
  // Stepped, hour by hour, like the Herdr mod.
  const line=pts.map(([f,r],i)=>i===0?`M${f*100},${y(r)}`:`H${f*100}V${y(r)}`).join("");
  // Stretched to the width, so the dot is drawn outside the SVG to stay round.
  return <div className="pace-chart" aria-hidden="true"><svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none">
    <line x1="0" y1={y(50)} x2="100" y2={y(50)} className="pace-grid" />
    <line x1="0" y1={H} x2="100" y2={H} className="pace-grid" />
    <line x1="0" y1="0" x2="100" y2={H} className="pace-even" />
    {a.proj && last && <line x1={last[0]*100} y1={y(last[1])} x2={a.proj[0]*100} y2={y(a.proj[1])} className="pace-proj" data-bad={!!a.runs_out || undefined} />}
    {pts.length>1 && <path d={line} className="pace-line" />}
  </svg>{last && <span className="pace-dot" style={{left:`${last[0]*100}%`,top:`${y(last[1])/H*100}%`}} />}</div>;
}

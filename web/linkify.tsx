import { Fragment } from "react";

// Plain text with its web addresses as links that open outside afkterm.
// Punctuation that ends a sentence stays out of the link.
const URL=/https?:\/\/[^\s<>"'`]+/g;
export function linkParts(text:string):{text:string;href?:string}[] {
  const parts:{text:string;href?:string}[]=[];
  let at=0;
  for(const m of text.matchAll(URL)){
    let url=m[0];
    while(/[.,;:!?)\]]$/.test(url) && !(url.endsWith(")") && url.split("(").length>url.split(")").length-1))url=url.slice(0,-1);
    if(m.index>at)parts.push({text:text.slice(at,m.index)});
    parts.push({text:url,href:url});
    at=m.index+url.length;
  }
  if(at<text.length)parts.push({text:text.slice(at)});
  return parts;
}
export function Linkify({text}:{text:string}) {
  return <>{linkParts(text).map((p,i)=>p.href
    ?<a key={i} href={p.href} target="_blank" rel="noreferrer" onClick={e=>e.stopPropagation()}>{p.text}</a>
    :<Fragment key={i}>{p.text}</Fragment>)}</>;
}

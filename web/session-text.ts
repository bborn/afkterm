import type { Session } from "../server/contract";

export const tabLabel=(s:Session)=>(s.parent?s.name || "Sub-agent":s.tabName || s.name || "Untitled tab").replace(/^[✳✻✶✢·*]\s*/,"");

// The agent's own title for its conversation, when it says more than the tab's name
// ("Weekly release notes" under "Release"; nothing extra for "Billing" under "💳 Billing").
export function agentSummary(s:Session) {
  if(!s.claude)return "";
  const plain=(t:string)=>t.replace(/[^\p{L}\p{N}]+/gu," ").trim().toLowerCase();
  const tab=plain(tabLabel(s));
  // The terminal's title first (Claude's current one), then the saved automatic title.
  for(const candidate of [s.name,s.title]){
    const title=plain(candidate);
    // Skip a title that only repeats the tab's name, give or take a word ("OL Growth" under "Growth").
    const tabWords=new Set(tab.split(" "));
    const extra=title.split(" ").filter(w=>w && !tabWords.has(w));
    if(!title || title==="claude code" || extra.length<2)continue;
    return candidate.replace(/^[✳✻✶✢·*]\s*/,"").trim();
  }
  return "";
}

// The line under a tab's name: what it's asking you, what it's doing, what the
// conversation is about, or else its folder.
export function subtitle(s:Session,panes:number) {
  if(s.attention==="blocked" && s.ask)return s.ask;
  if(s.claude && s.doing)return s.doing;
  if(s.parent)return ["Sub-agent",s.processing?"Running":"",s.cwd.replace(/^\/Users\/[^/]+/,"~")].filter(Boolean).join(" · ");
  const pane=panes>1?`Pane ${s.paneIndex} · `:"";
  const cwd=s.cwd.replace(/^\/Users\/[^/]+/,"~");
  if(s.claude)return pane+(agentSummary(s) || cwd);
  if(panes>1)return `${pane}${s.name}`;
  return [s.atPrompt?"At prompt":s.processing?"Running":"",cwd].filter(Boolean).join(" · ");
}

import {useLayoutEffect,useRef,useState,type PointerEvent} from "react";
import {ArrowUp,ArrowDown,GripVertical,Star} from "lucide-react";
import {ProjectDialog} from "./ProjectDialog";
import type {RankSection,RankingView,SectionOrder} from "../../../worker/src/project-ranking";
import "./rank-editor.css";

const sections:[RankSection,string][]=[["following","Following"],["not-following","Not following"],["none","New"]];
type Drag={pointer:number; source:number; target:number; start:number; offset:number; centres:number[]; heights:number[]};

export function RankEditor({openerId,groups,names,initialSection,busy,close,save}:{
  openerId:string;groups:RankingView["sections"];names:Map<string,string>;initialSection:RankSection;busy:boolean;
  close:()=>void;save:(section:RankSection,ids:string[])=>void;
}) {
  const [section,setSection]=useState(initialSection);
  const [draft,setDraft]=useState<string[]|null>(null);
  const group=groups[section],dirty=draft!==null && JSON.stringify(draft)!==JSON.stringify(group.ids);
  return <ProjectDialog title="Personal ranking" onClose={close} fallbackFocusId={openerId}>
    <fieldset className="section-ranking" disabled={busy}><legend className="sr-only">Edit listing order</legend>
      <div className="rank-section-choice"><label htmlFor="personal-ranking-section">Section</label><select id="personal-ranking-section" value={section} disabled={dirty} onChange={e=>{setDraft(null);setSection(e.target.value as RankSection);}}>
        {sections.map(([key,label])=><option key={key} value={key}>{label} ({groups[key].members.length})</option>)}
      </select></div>
      <RankRows key={section} group={group} names={names} ranked={draft??group.ids} change={setDraft}/>
      <footer><button type="button" onClick={close}>Cancel</button>
        <button type="button" disabled={!dirty} onClick={()=>save(section,draft!)}>{busy?"Saving…":"Save ranking"}</button></footer>
    </fieldset>
  </ProjectDialog>;
}

function RankRows({group,names,ranked,change}:{group:SectionOrder;names:Map<string,string>;ranked:string[];change:(ids:string[])=>void}) {
  const list=useRef<HTMLOListElement>(null), movedButton=useRef<HTMLButtonElement|null>(null);
  useLayoutEffect(()=>{
    if(movedButton.current?.isConnected)movedButton.current.focus({preventScroll:true});
    movedButton.current=null;
  },[ranked]);
  const gesture=useRef<Drag|null>(null);
  const [drag,draw]=useState<Drag|null>(null), [notice,setNotice]=useState("");
  const preferred=new Set(ranked);
  const ids=[...ranked,...group.members.filter(id=>!preferred.has(id))];
  function move(source:number,target:number,button?:HTMLButtonElement) {
    if(source===target || target<0 || target>=ids.length)return;
    if(button===document.activeElement && button)movedButton.current=button;
    const next=[...ids],id=next.splice(source,1)[0];
    next.splice(target,0,id);
    change(next.slice(0,Math.max(ranked.length,source+1,target+1)));
    setNotice((names.get(id)??"Listing")+" moved to position "+(target+1)+".");
  }
  function begin(e:PointerEvent<HTMLSpanElement>,source:number) {
    if(!e.isPrimary || e.button!==0 || gesture.current || !list.current)return;
    const boxes=Array.from(list.current.children,li=>li.getBoundingClientRect());
    const top=list.current.getBoundingClientRect().top;
    const g={pointer:e.pointerId,source,target:source,start:e.clientY-top,offset:0,
      centres:boxes.map(b=>b.top-top+b.height/2),heights:boxes.map(b=>b.height)};
    e.currentTarget.setPointerCapture(e.pointerId);gesture.current=g;draw(g);
  }
  function position(e:PointerEvent<HTMLSpanElement>) {
    const g=gesture.current;
    if(!g || e.pointerId!==g.pointer || !list.current)return null;
    const offset=e.clientY-list.current.getBoundingClientRect().top-g.start;
    const centre=g.centres[g.source]+offset;
    let target=g.source;
    while(target+1<ids.length && centre>=g.centres[target+1]-g.heights[target+1]*0.25)target++;
    while(target>0 && centre<=g.centres[target-1]+g.heights[target-1]*0.25)target--;
    return {...g,target,offset};
  }
  function clear(){gesture.current=null;draw(null);}
  return <>{ids.length===0?<p>No listings in this section.</p>:
    <ol className="rank-rows" ref={list} aria-label="Listing order">{ids.map((id,i)=>{
      const label=names.get(id)??"Listing unavailable";
      const active=drag?.source===i;
      let dy=0;
      if(drag) {
        if(active)dy=drag.offset;
        else if(i>drag.source && i<=drag.target)dy=-drag.heights[drag.source];
        else if(i<drag.source && i>=drag.target)dy=drag.heights[drag.source];
      }
      return <li key={id} data-rank-id={id} data-lifted={active||undefined} style={{transform:dy?`translateY(${dy}px)`:undefined}}>
        <span className="rank-handle" aria-hidden="true" onPointerDown={e=>begin(e,i)}
          onPointerMove={e=>{const g=position(e);if(g){gesture.current=g;draw(g);}}}
          onPointerUp={e=>{
            // Commit the gap shown by the last move; a touch release can report a
            // different coordinate after scrolling or a composited transform.
            const g=gesture.current;
            if(!g || g.pointer!==e.pointerId)return;
            clear();move(g.source,g.target);
          }}
          onPointerCancel={clear} onLostPointerCapture={clear}><GripVertical size={18}/></span>
        <strong>{label}</strong>
        <button type="button" aria-pressed={preferred.has(id)} aria-label={"Prefer "+label}
          onClick={()=>change(preferred.has(id)?ranked.filter(other=>other!==id):[...ranked,id])}><Star size={16} fill={preferred.has(id)?"currentColor":"none"}/></button>
        <button type="button" aria-disabled={i===0} aria-label={"Move up "+label} onClick={e=>move(i,i-1,e.currentTarget)}><ArrowUp size={16}/></button>
        <button type="button" aria-disabled={i===ids.length-1} aria-label={"Move down "+label} onClick={e=>move(i,i+1,e.currentTarget)}><ArrowDown size={16}/></button>
      </li>;})}</ol>}
    <span role="status" className="sr-only">{notice}</span></>;
}

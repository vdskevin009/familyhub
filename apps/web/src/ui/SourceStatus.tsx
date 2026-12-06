import { useEffect, useState } from "react";
import { ChevronRight, WifiOff } from "lucide-react";
export function useOnline() {
  const [online,setOnline]=useState(()=>navigator.onLine);
  useEffect(()=>{const update=()=>setOnline(navigator.onLine);
    window.addEventListener("online",update);window.addEventListener("offline",update);
    return ()=>{window.removeEventListener("online",update);window.removeEventListener("offline",update);};
  },[]);
  return online;
}
type Source = {id:string;status:string;coverage?:{complete?:boolean|null}|null};
export function SourceStatus({sources,online,checking,configured,extraWarning,onOpen,claims=false}:{sources:Source[];online:boolean;checking:boolean;configured:boolean;extraWarning?:string;onOpen:()=>void;claims?:boolean}) {
  const errors=sources.filter(s=>s.status==="error").length, partial=sources.filter(s=>s.coverage?.complete===false).length;
  const ready=sources.filter(s=>s.status==="ready").length;
  const label=!online?"Offline":checking?"Checking sources…":!configured?"Connect your PC":errors?errors+(errors===1?" source":" sources")+" to review":partial?partial+(partial===1?" partial source":" partial sources"):ready+(ready===1?" source reachable":" sources reachable");
  return <button type="button" className={"today-source-status"+(errors||partial||extraWarning||!online?" caution":"")+(claims&&checking?" claims-source-checking":"")} onClick={onOpen} aria-haspopup="dialog" aria-label={claims?"Sources · "+label:undefined}>
    {!online?<WifiOff size={17} aria-hidden="true"/>:<span className="source-indicators" aria-hidden="true">{sources.map(source=><span key={source.id} className={"source-dot "+source.status}/>)}</span>}
    <span role={claims&&checking?"status":undefined}>{label}{online&&!checking&&extraWarning&&" · "+extraWarning}</span><ChevronRight size={16} aria-hidden="true"/>
  </button>;
}

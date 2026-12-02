import { ChartNoAxesColumnIncreasing, ChevronRight } from "lucide-react";
import type { ProjectRating } from "../project-rating";
import { localDay } from "../opportunity-analysis";

export function ScoreButton({rating,title,onClick}: {rating:ProjectRating;title:string;onClick:()=>void}) {
  return <button type="button" className="project-rating-button" aria-label={`Rating for ${title}: ${rating.score==null?"not rated":rating.score+" out of 100"}`} onClick={onClick}>
    <ChartNoAxesColumnIncreasing aria-hidden="true" size={15}/><strong>{rating.score==null?"Not rated":rating.score+"%"}</strong><ChevronRight aria-hidden="true" size={14}/>
  </button>;
}

const headings = [["strength","Strengths"],["drawback","Drawbacks"],["unknown","Needs verification"],["context","Other documented facts"]] as const;
export function RatingBreakdown({rating}:{rating:ProjectRating}) {
  return <section className="project-rating-panel" aria-label="Rating breakdown">
    <div className="project-rating-header"><div><small>Value and fit</small><strong>{rating.score===null?"Not rated":rating.score+"%"}</strong></div>
      <span>{rating.coverage}% evidence coverage</span></div>
    <p>{rating.score===null?"A current active listing and documented price are needed for a score.":"A shortlist aid, not an appraisal. Missing facts count as neutral and reduce evidence coverage."}</p>
    {headings.map(([state,heading])=>{
      const entries=rating.components.filter(c=>c.state===state);
      return entries.length?<section key={state}><h4>{heading}</h4><ul>{entries.map(c=><li key={c.label}>
        <strong>{c.label}:</strong> {c.detail}
        {c.source?.sourceUrl && c.source.checkedAt && <a className="project-rating-source" href={c.source.sourceUrl} target="_blank" rel="noreferrer">Source · {localDay(Date.parse(c.source.checkedAt))}</a>}
      </li>)}</ul></section>:null;
    })}
  </section>;
}
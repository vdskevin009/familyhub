import { ArrowRight, Landmark, ShoppingBasket } from "lucide-react";
import type { AppView } from "../types";
import { projectArtwork } from "../ui/ProjectBrowse";
import "../property-project.css";

const areas = [
  { id: "property", name: "Property search", description: "Shortlist homes that fit your search." },
  { id: "vehicle", name: "Vehicles", description: "Compare family vehicles and follow offers." },
] as const;

export default function ProjectsView({ onNavigate }: { onNavigate: (view: AppView) => void }) {
  return <section className="property-project projects-overview">
    <h1>Projects</h1>
    <div className="project-tiles"><div className="project-showcase">
      {areas.map(({ id, name, description }) => <button type="button" key={id}
        className={`project-showcase-card project-showcase-${id}`} onClick={() => onNavigate(id)} aria-label={name}>
        <img src={projectArtwork(id)} alt="" decoding="async" />
        <span className="project-showcase-content"><strong>{name}</strong><small>{description}</small></span>
        <span className="project-showcase-arrow"><ArrowRight size={19} aria-hidden="true" /></span>
      </button>)}
    </div>
    <nav className="project-shortcuts" aria-label="Other projects">
      <button type="button" onClick={() => onNavigate("groceries")}><ShoppingBasket size={18} aria-hidden="true" /> Groceries</button>
      <button type="button" onClick={() => onNavigate("mortgage")}><Landmark size={18} aria-hidden="true" /> Mortgage</button>
    </nav></div>
  </section>;
}
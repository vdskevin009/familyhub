import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { CardSkeleton } from "./CardSkeleton";

export type ProjectKind = "property" | "vehicle";
export type ProjectFilter = "all" | "followed" | "unfollowed";
export const projectArtwork = (kind: ProjectKind | "groceries" | "mortgage") => import.meta.env.BASE_URL + "project-art/" + kind + (kind === "groceries" || kind === "mortgage" ? ".svg" : ".webp");

const filters = [["all", "All"], ["followed", "Following"], ["unfollowed", "Not following"]] as const;
export function ProjectFilters({ label, value, onChange }: { label: string; value: ProjectFilter; onChange: (next: ProjectFilter) => void }) {
  return <nav className="property-filters" aria-label={label}>
    {filters.map(([id, text]) => <button type="button" key={id} aria-pressed={value === id} onClick={() => onChange(id)}>{text}</button>)}
  </nav>;
}

export function ProjectSearchDetails({ children }: { children: ReactNode }) {
  return <details className="project-search-details">
    <summary>Search details <ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="property-criteria">{children}</div>
  </details>;
}

export function ProjectCardSkeletons({ label }: { label: string }) {
  return <div className="project-loading" role="status" aria-label={label}>
    <div className="property-grid project-loading-grid" aria-hidden="true">
      {[0, 1].map(index => <div className="property-card project-card-loading" key={index}>
        <div className="project-image-skeleton" />
        <CardSkeleton layout="lines" />
      </div>)}
    </div>
  </div>;
}
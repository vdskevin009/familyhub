import "./card-skeleton.css";

export function CardSkeleton({ layout = "ring" }: { layout?: "ring" | "details" | "lines" }) {
  return <div className={"card-skeleton card-skeleton-" + layout} aria-hidden="true">
    {layout !== "lines" && <span className="card-skeleton-circle" />}
    <span className="card-skeleton-lines"><i /><i /><i /></span>
  </div>;
}

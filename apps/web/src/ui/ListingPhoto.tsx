import { useState } from "react";
import type { PropertyObservation } from "../../../worker/src/property-model";
import { projectArtwork, type ProjectKind } from "./ProjectBrowse";

export function ListingPhoto({ photo, label, kind }: { photo: PropertyObservation["primaryPhoto"]; label: string; kind: ProjectKind }) {
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  if (!photo || status === "failed") return <figure className={`property-photo property-photo-illustration property-photo-${kind}`}>
    <img src={projectArtwork(kind)} alt="" loading="lazy" decoding="async" />
    <figcaption>Illustration · {photo ? "Listing photo unavailable" : "No listing photo"}</figcaption>
  </figure>;
  return <figure className="property-photo">
    {status === "loading" && <span className="listing-photo-loading">Loading photo…</span>}
    <img src={photo.url} alt={`Listing photo · ${label}`} loading="lazy" referrerPolicy="no-referrer"
      onLoad={() => setStatus("ready")} onError={() => setStatus("failed")} />
    <figcaption><a href={photo.sourceUrl} target="_blank" rel="noreferrer">{photo.attribution}</a></figcaption>
  </figure>;
}
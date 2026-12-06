import type { PropertyCard } from "../property-api";

export function PropertyFacts({card}:{card:PropertyCard}) {
  const facts = [["Beds",card.bedrooms.value],["Sq. ft.",card.livingAreaSqFt?.value],["Entrances",card.entranceCount?.value]] as const;
  return <dl className="property-key-facts">{facts.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value==null?"Unknown":value.toLocaleString("en-CA")}</dd></div>)}</dl>;
}

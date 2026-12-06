import type { PropertyObservation, ListedOn } from './property-model.js';
import type { VehicleObservation } from './vehicle-model.js';

type Observation = PropertyObservation | VehicleObservation;
type Value = string | number | boolean;
type Fact = { value: Value; checked: number };
type Facts = Map<string, Fact>;

// Compare displayed facts only. A check time, note, attribution wording or renewed
// photo-URL query is not evidence that the underlying listing changed.
function materialFacts(o: Observation): Facts {
  const facts: Facts = new Map();
  const put = (name: string, value: Value | null, checkedAt: string | null) => {
    if (value !== null && checkedAt) {
      const normalized = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : value;
      facts.set(name, { value: normalized, checked: Date.parse(checkedAt) });
    }
  };
  put('status', o.statusEvidence.value, o.statusEvidence.checkedAt);
  put('price', o.priceCad.value, o.priceCad.checkedAt);
  if ('address' in o) {
    put('address', o.address, o.observedAt);
    for (const key of ['bedrooms','lowerLonsdale','separateEntrances','entranceCount','livingAreaSqFt','monthlyStrataFeeCad'] as const) {
      const fact = o[key];
      if (fact) put(key, fact.value, fact.checkedAt);
    }
    if (o.airbnb.status !== 'unknown') {
      const checked = Math.max(...o.airbnb.evidence.map(e => Date.parse(e.checkedAt)));
      put('airbnb', o.airbnb.status, new Date(checked).toISOString());
    }
  } else {
    put('title', o.title, o.observedAt);
    for (const key of ['year','mileageKm','make','model','trim','location','familySuv','used','greaterVancouver','awd','accidentHistory'] as const) {
      put(key, o[key].value, o[key].checkedAt);
    }
  }
  if (o.primaryPhoto?.sourceUrl === o.url) {
    const image = new URL(o.primaryPhoto.url);
    // Paths are case-sensitive. A URL refresh with only a query or fragment change
    // cannot establish a different photograph.
    facts.set('photo', { value: image.origin + image.pathname, checked: Date.parse(o.primaryPhoto.checkedAt) });
  }
  return facts;
}

/** Project immutable observation history in observedAt order, independently of ingest order. */
export function listingDates(history: Observation[], now: Date): {materialUpdatedAt: string | null; listedOn: ListedOn | undefined} {
  let lastChange: string | null = null;
  let previousTime: number | undefined;
  const known: Facts = new Map();
  const unresolved = new Set<string>();
  let listedOn: ListedOn | undefined;
  let lastPublicationCheck = -Infinity;
  const current = history[history.length - 1];
  if (!current || Date.parse(current.observedAt) > now.getTime()) return { materialUpdatedAt: null, listedOn };
  for (let i = 0; i < history.length;) {
    const first = history[i];
    const time = Date.parse(first.observedAt);
    const facts = materialFacts(first);
    let ambiguous = false;
    // The lexical observation ID is not a clock. Tied, contradictory snapshots
    // cannot establish an order; resume only from the next unambiguous baseline.
    let end = i;
    while (end < history.length && Date.parse(history[end].observedAt) === time) {
      const row = history[end++];
      const published = row.listedOn;
      if (published && row.url === current.url) {
        const checked = Date.parse(published.checkedAt);
        if (checked > lastPublicationCheck) { listedOn = published; lastPublicationCheck = checked; }
        else if (checked === lastPublicationCheck && listedOn?.value !== published.value) listedOn = undefined;
      }
      if (row === first) continue;
      const tied = materialFacts(row);
      if (facts.size !== tied.size) ambiguous = true;
      for (const [key, candidate] of tied) {
        const existing = facts.get(key);
        if (!existing || existing.value !== candidate.value) ambiguous = true;
        else if (candidate.checked > existing.checked) facts.set(key, candidate);
      }
    }
    i = end;
    if (ambiguous) { known.clear(); unresolved.clear(); previousTime = undefined; lastChange = null; continue; }
    for (const [key, fact] of facts) {
      const old = known.get(key);
      if (old && old.value !== fact.value && fact.checked <= old.checked) {
        unresolved.add(key);
        continue;
      }
      unresolved.delete(key);
      if (previousTime !== undefined && old?.value !== fact.value && fact.checked > (old?.checked ?? previousTime)) {
        lastChange = first.observedAt;
      }
      if (!old || fact.checked > old.checked) known.set(key, fact);
    }
    previousTime = time;
  }
  return {materialUpdatedAt: unresolved.size ? null : lastChange, listedOn};
}

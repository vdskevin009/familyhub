// B.C.'s final spring transition, shared with Weekly Spending (#394).
// https://news.gov.bc.ca/releases/2026AG0013-000209
const permanentPacificTime = Date.UTC(2026, 2, 8, 10);
const dateFormat = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Vancouver",year:"numeric",month:"2-digit",day:"2-digit"});
const hourFormat = new Intl.DateTimeFormat("en-GB", {timeZone:"America/Vancouver",hour:"2-digit",hourCycle:"h23"});

export function vancouverDay(now: Date): string {
  return now.getTime() >= permanentPacificTime
    ? new Date(now.getTime() - 7 * 3_600_000).toISOString().slice(0, 10)
    : dateFormat.format(now);
}
export function vancouverHour(now: Date): number {
  return now.getTime() >= permanentPacificTime ? (now.getUTCHours() + 17) % 24 : Number(hourFormat.format(now));
}

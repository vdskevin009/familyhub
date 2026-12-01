const moneyFormats = new Map<string, Intl.NumberFormat>();
export function money(cents: number, currency: string, short = false) {
  const compact = short && Math.abs(cents) >= 100_000;
  const key = currency + (compact ? "-short" : "");
  let formatter = moneyFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-CA", { style: "currency", currency, notation: compact ? "compact" : "standard",
      minimumFractionDigits: 0, maximumFractionDigits: compact ? 1 : 2 });
    moneyFormats.set(key, formatter);
  }
  return formatter.format(cents / 100);
}

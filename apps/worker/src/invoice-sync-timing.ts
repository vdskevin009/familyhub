const phases = [
  "model_catalog", "config_before", "inventory_before", "get_profile", "search_email_ids", "batch_read_email",
  "read_attachment", "read_email", "config_after", "inventory_after", "download_attachment", "cache_attachments", "apply_invoices",
] as const;
type Phase = typeof phases[number];
type Measurements = { count: number; failures: number; totalMs: number; maxMs: number };
type Timing = { elapsedMs: number; phases: Partial<Record<Phase, Measurements>> };

export class InvoiceSyncTimer {
  private readonly startedAt = performance.now();
  private readonly measurements: Timing["phases"] = {};

  async measure<T>(phase: Phase, action: () => Promise<T>): Promise<T> {
    const startedAt = performance.now();
    let succeeded = false;
    try {
      const result = await action();
      succeeded = true;
      return result;
    } finally {
      const elapsed = Math.round(performance.now() - startedAt);
      const stats = this.measurements[phase] ??= { count: 0, failures: 0, totalMs: 0, maxMs: 0 };
      stats.count++;
      if (!succeeded) stats.failures++;
      stats.totalMs += elapsed;
      stats.maxMs = Math.max(stats.maxMs, elapsed);
    }
  }

  snapshot(): Timing | undefined {
    if (Object.keys(this.measurements).length === 0) return;
    return { elapsedMs: Math.round(performance.now() - this.startedAt), phases: this.measurements };
  }
}

export function timeInvoiceSync<T>(timer: InvoiceSyncTimer | undefined, phase: Phase, action: () => Promise<T>): Promise<T> {
  return timer ? timer.measure(phase, action) : action();
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}
function counter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Copy only phase names and bounded counters from disk. Parallel probes can overlap. */
export function readInvoiceSyncTiming(value: unknown): Timing | undefined {
  const timing = record(value);
  const entries = record(timing?.phases);
  if (!timing || !entries || !counter(timing.elapsedMs)) return;
  const measurements: Timing["phases"] = {};
  for (const phase of phases) {
    const stats = record(entries[phase]);
    if (!stats) continue;
    const { count, failures, totalMs, maxMs } = stats;
    if (!counter(count) || count === 0 || !counter(failures) || failures > count ||
        !counter(totalMs) || !counter(maxMs) || maxMs > totalMs || maxMs > timing.elapsedMs) continue;
    measurements[phase] = { count, failures, totalMs, maxMs };
  }
  if (Object.keys(measurements).length === 0) return;
  return { elapsedMs: timing.elapsedMs, phases: measurements };
}

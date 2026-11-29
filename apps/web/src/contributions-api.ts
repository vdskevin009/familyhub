import type { WorkerConfig } from "./types";
import { workerRequestHeaders } from "./worker-transport";
import { validateContributions, type ContributionsSnapshot } from "./contributions";

export async function fetchContributions(config: WorkerConfig, signal: AbortSignal): Promise<ContributionsSnapshot> {
  if (!config.Endpoint || !config.ApiKey) throw new Error("Pair your PC in More to view your contributions.");
  const response = await fetch(config.Endpoint.replace(/\/$/, "") + "/contributions/progress?sourceGoals=1&ownerRules=1", {
    headers: workerRequestHeaders(config, false), cache: "no-store", signal,
  });
  if (!response.ok) throw new Error(response.status === 404 ? "Contributions are unavailable on this PC. Update the worker to continue." : "Contributions are unavailable. Check the connection to your PC, then try again.");
  return validateContributions(await response.json());
}

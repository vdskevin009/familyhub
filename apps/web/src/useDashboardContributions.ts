import { useEffect, useState } from "react";
import type { WorkerConfig } from "./types";
import type { ContributionsSnapshot } from "./contributions";
import { fetchContributions } from "./contributions-api";

type ContributionRead = {
  contributions: ContributionsSnapshot | null;
  contributionsStatus: "loading" | "ready" | "error" | "unpaired";
  contributionsRefreshing: boolean;
};

export function useDashboardContributions(config: WorkerConfig, refreshId: number, enabled = true): ContributionRead {
  const paired = Boolean(config.Endpoint.trim() && config.ApiKey.trim());
  const [read, setRead] = useState<ContributionRead>({
    contributions: null,
    contributionsStatus: paired && enabled ? "loading" : "unpaired",
    contributionsRefreshing: false,
  });

  useEffect(() => {
    if (!enabled || !paired) {
      setRead({ contributions: null, contributionsStatus: "unpaired", contributionsRefreshing: false });
      return;
    }
    let current = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    setRead(last => ({
      contributions: last.contributions,
      contributionsStatus: last.contributions ? last.contributionsStatus : "loading",
      contributionsRefreshing: last.contributions !== null,
    }));
    void fetchContributions(config, controller.signal).then(contributions => {
      if (current) setRead({ contributions, contributionsStatus: "ready", contributionsRefreshing: false });
    }).catch(() => {
      if (current) setRead(last => ({ ...last, contributionsStatus: "error", contributionsRefreshing: false }));
    }).finally(() => clearTimeout(timeout));
    return () => {
      current = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [config.Endpoint, config.ApiKey, enabled, paired, refreshId]);
  return read;
}
import { invoke } from "@tauri-apps/api/core";
import type { LimitWindow, UsageSample } from "./generated";

export const usage = {
  list: (since: string) => invoke<UsageSample[]>("list_usage", { since }),
  refreshLimits: () => invoke<LimitWindow[]>("refresh_usage_limits"),
};

export function mergeUsageSamples(
  current: UsageSample[],
  incoming: UsageSample[],
  cutoff: number,
) {
  const samples = new Map<string, UsageSample>();
  for (const sample of [...current, ...incoming]) {
    if (Date.parse(sample.ts) >= cutoff) {
      samples.set(sample.id ?? `${sample.turn_id}/${sample.ts}`, sample);
    }
  }
  return [...samples.values()];
}

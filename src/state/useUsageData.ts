import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { DesktopSnapshot, UsageSample } from "../ipc";
import { mergeUsageSamples, usage } from "../ipc/usage";
import { RANGE_MS } from "../features/usage/format";
import type { View } from "../features/context";
import { createBrowserPreviewUsage } from "./previewSeed";

/**
 * 用量数据：近 90 天用量样本（打开用量页时读取）和各账号额度
 * （页面可见时每 5 分钟刷新一次，写回 snapshot.limits）。
 */
export function useUsageData({
  ready,
  view,
  pageVisible,
  profileKeys,
  setSnapshot,
}: {
  ready: boolean;
  view: View;
  pageVisible: boolean;
  profileKeys: string;
  setSnapshot: Dispatch<SetStateAction<DesktopSnapshot>>;
}) {
  const [usageSamples, setUsageSamples] = useState<UsageSample[]>(() =>
    isTauri() ? [] : createBrowserPreviewUsage(),
  );
  const [usageStatus, setUsageStatus] = useState<
    "loading" | "ready" | "failed"
  >(isTauri() ? "loading" : "ready");
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const usageHistoryRequest = useRef<Promise<void> | null>(null);
  const usageQuotaRequest = useRef<Promise<void> | null>(null);
  const readUsageHistory = useCallback(() => {
    if (!isTauri()) return Promise.resolve();
    if (usageHistoryRequest.current) return usageHistoryRequest.current;
    const cutoff = Date.now() - RANGE_MS["90d"];
    const request = usage
      .list(new Date(cutoff).toISOString())
      .then(
        (samples) => {
          setUsageSamples((previous) =>
            mergeUsageSamples(previous, samples, cutoff),
          );
          setUsageStatus("ready");
        },
        () => setUsageStatus("failed"),
      )
      .finally(() => {
        usageHistoryRequest.current = null;
      });
    usageHistoryRequest.current = request;
    return request;
  }, []);
  const readUsageLimits = useCallback(() => {
    if (!isTauri()) return Promise.resolve();
    if (usageQuotaRequest.current) return usageQuotaRequest.current;
    const request = usage
      .refreshLimits()
      .then((limits) => {
        setSnapshot((previous) => ({ ...previous, limits }));
      })
      .finally(() => {
        usageQuotaRequest.current = null;
      });
    usageQuotaRequest.current = request;
    return request;
  }, []);
  const refreshUsage = useCallback(async () => {
    setUsageRefreshing(true);
    try {
      await Promise.all([readUsageHistory(), readUsageLimits()]);
    } catch {
      setSnapshot((previous) => ({ ...previous, limits: [] }));
    } finally {
      setUsageRefreshing(false);
    }
  }, [readUsageHistory, readUsageLimits]);
  useEffect(() => {
    if (ready && view === "usage") void readUsageHistory();
  }, [ready, view, readUsageHistory]);
  useEffect(() => {
    if (!ready || !pageVisible || !profileKeys || !isTauri()) return;
    const refresh = () =>
      void readUsageLimits().catch(() => {
        setSnapshot((previous) => ({ ...previous, limits: [] }));
      });
    refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [ready, pageVisible, profileKeys, readUsageLimits]);

  return {
    usageSamples,
    setUsageSamples,
    usageStatus,
    usageRefreshing,
    refreshUsage,
  };
}

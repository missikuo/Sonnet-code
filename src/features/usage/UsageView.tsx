import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import {
  Icon,
  Loader,
  ProviderLogo,
  useDocumentVisible,
} from "../../components/visual";
import type { LimitKind, LimitWindow, Provider, ProviderProfile, UsageSample } from "../../ipc";
import { providerNames, type MenuEntry, type ViewProps } from "../context";
import {
  PROVIDER_COLOR,
  RANGE_LABELS,
  RANGE_MS,
  clampPct,
  formatPct,
  formatResetCountdown,
  formatTokens,
  formatUsd,
  quotaLevelClass,
  safeCost,
  safeNonNegative,
  type UsageRange,
} from "./format";
import { durationMs } from "../../styles/tokens";
import "./usage.css";

export interface UsageViewProps extends ViewProps {
  usageSamples?: UsageSample[];
  onSwitchProfile?: (
    profileId: string,
    options?: { navigate?: boolean },
  ) => Promise<boolean | void> | void;
}

type UsageTab = "cost" | "tokens" | "limits";

interface ChartBucket {
  key: string;
  label: string;
  ts: number;
  byProvider: Record<Provider, number>;
  total: number;
}

interface ProviderStat {
  provider: Provider;
  sessions: number;
  cost: number;
  hasCost: boolean;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensTotal: number;
}

interface ModelRow {
  model: string;
  provider: Provider;
  cost: number;
  hasCost: boolean;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensTotal: number;
  metric: number;
}

const PROVIDERS_ORDER: Provider[] = ["claude_code", "codex", "antigravity"];

const WINDOW_LABELS: Record<LimitKind, string> = {
  session: "5 小时窗口",
  weekly: "本周窗口",
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

const hasOpenOverlay = () =>
  typeof document !== "undefined" &&
  Boolean(
    document.querySelector(
      '.scrim.show, [role="dialog"], [role="menu"], .pal.show, .pop.show',
    ),
  );

const pad2 = (n: number): string => String(n).padStart(2, "0");

const bucketKeyFor = (tsMs: number, range: UsageRange): { key: string; label: string; startTs: number } => {
  const d = new Date(tsMs);
  if (range === "24h") {
    d.setMinutes(0, 0, 0);
    return {
      key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}`,
      label: `${pad2(d.getHours())}:00`,
      startTs: d.getTime(),
    };
  }
  d.setHours(0, 0, 0, 0);
  return {
    key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    label: `${d.getMonth() + 1}/${d.getDate()}`,
    startTs: d.getTime(),
  };
};

export function UsageView(props: UsageViewProps): JSX.Element {
  const {
    snapshot,
    task: activeTask,
    navigate,
    menu,
    notify,
    usageSamples,
    onSwitchProfile,
  } = props;

  const [tab, setTab] = useState<UsageTab>("cost");
  const [range, setRange] = useState<UsageRange>("7d");
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  const [providerFilter, setProviderFilter] = useState<Provider | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const pageVisible = useDocumentVisible();
  const bucketRefs = useRef<Array<SVGRectElement | null>>([]);

  // Keep relative ranges & reset countdowns fresh only while visible
  useEffect(() => {
    if (!pageVisible) return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), durationMs.relativeTimeRefresh);
    return () => window.clearInterval(id);
  }, [pageVisible]);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (hasOpenOverlay()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        navigate("work");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  const profileById = useMemo(() => {
    const map = new Map<string, ProviderProfile>();
    for (const p of snapshot.profiles) map.set(p.id, p);
    return map;
  }, [snapshot.profiles]);

  const taskWorkspaceMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of snapshot.workspaces) {
      for (const t of ws.tasks) {
        map.set(t.id, ws.id);
      }
    }
    return map;
  }, [snapshot.workspaces]);

  const allSamples = usageSamples ?? [];

  const { filteredSamples, invalidTsCount, orphanedInFilterCount } = useMemo(() => {
    const cutoff = nowTick - RANGE_MS[range];
    let invalidTs = 0;
    let orphanedInFilter = 0;
    const out: UsageSample[] = [];

    for (const s of allSamples) {
      const ts = Date.parse(s.ts);
      if (Number.isNaN(ts)) {
        invalidTs += 1;
        continue;
      }
      if (ts < cutoff) continue;
      if (providerFilter !== null) {
        const prov = profileById.get(s.profile_id)?.provider;
        if (prov !== providerFilter) continue;
      }
      if (workspaceFilter !== null) {
        const wsId = taskWorkspaceMap.get(s.task_id);
        if (wsId === undefined) {
          orphanedInFilter += 1;
          continue;
        }
        if (wsId !== workspaceFilter) continue;
      }
      out.push(s);
    }

    return {
      filteredSamples: out,
      invalidTsCount: invalidTs,
      orphanedInFilterCount: orphanedInFilter,
    };
  }, [allSamples, nowTick, range, workspaceFilter, providerFilter, taskWorkspaceMap, profileById]);

  const stats = useMemo(() => {
    let totalCost = 0;
    let costCount = 0;
    let tokensIn = 0;
    let tokensCached = 0;
    let tokensOut = 0;
    let standardTokens = 0;
    let fastTokens = 0;
    let standardCost = 0;
    let fastCost = 0;
    const sessionIds = new Set<string>();

    const provMap = new Map<
      Provider,
      {
        sessions: Set<string>;
        cost: number;
        hasCost: boolean;
        tokensIn: number;
        tokensCached: number;
        tokensOut: number;
      }
    >();

    const modelMap = new Map<
      string,
      {
        model: string;
        provider: Provider;
        cost: number;
        hasCost: boolean;
        tokensIn: number;
        tokensCached: number;
        tokensOut: number;
      }
    >();

    for (const s of filteredSamples) {
      const prov = profileById.get(s.profile_id)?.provider ?? "claude_code";
      const tIn = safeNonNegative(s.tokens_in);
      const tCached = safeNonNegative(s.tokens_cached);
      const tOut = safeNonNegative(s.tokens_out);
      const total = tIn + tCached + tOut;
      const cost = safeCost(s.cost_usd);

      tokensIn += tIn;
      tokensCached += tCached;
      tokensOut += tOut;
      sessionIds.add(s.task_id);

      if (cost !== null) {
        totalCost += cost;
        costCount += 1;
      }

      if (s.speed === "fast") {
        fastTokens += total;
        if (cost !== null) fastCost += cost;
      } else {
        standardTokens += total;
        if (cost !== null) standardCost += cost;
      }

      let pEntry = provMap.get(prov);
      if (!pEntry) {
        pEntry = {
          sessions: new Set<string>(),
          cost: 0,
          hasCost: false,
          tokensIn: 0,
          tokensCached: 0,
          tokensOut: 0,
        };
        provMap.set(prov, pEntry);
      }
      pEntry.sessions.add(s.task_id);
      pEntry.tokensIn += tIn;
      pEntry.tokensCached += tCached;
      pEntry.tokensOut += tOut;
      if (cost !== null) {
        pEntry.cost += cost;
        pEntry.hasCost = true;
      }

      const mKey = `${prov}::${s.model}`;
      let mEntry = modelMap.get(mKey);
      if (!mEntry) {
        mEntry = {
          model: s.model,
          provider: prov,
          cost: 0,
          hasCost: false,
          tokensIn: 0,
          tokensCached: 0,
          tokensOut: 0,
        };
        modelMap.set(mKey, mEntry);
      }
      mEntry.tokensIn += tIn;
      mEntry.tokensCached += tCached;
      mEntry.tokensOut += tOut;
      if (cost !== null) {
        mEntry.cost += cost;
        mEntry.hasCost = true;
      }
    }

    const totalTokens = tokensIn + tokensCached + tokensOut;
    const hasCost = costCount > 0;
    const partialCost = hasCost && costCount < filteredSamples.length;

    const providers: ProviderStat[] = Array.from(provMap.entries())
      .map(([provider, v]) => ({
        provider,
        sessions: v.sessions.size,
        cost: v.cost,
        hasCost: v.hasCost,
        tokensIn: v.tokensIn,
        tokensCached: v.tokensCached,
        tokensOut: v.tokensOut,
        tokensTotal: v.tokensIn + v.tokensCached + v.tokensOut,
      }))
      .sort((a, b) =>
        tab === "cost" && (a.hasCost || b.hasCost)
          ? b.cost - a.cost || b.tokensTotal - a.tokensTotal
          : b.tokensTotal - a.tokensTotal,
      );

    const models: ModelRow[] = Array.from(modelMap.values())
      .map((v) => {
        const tokensTotal = v.tokensIn + v.tokensCached + v.tokensOut;
        return {
          model: v.model,
          provider: v.provider,
          cost: v.cost,
          hasCost: v.hasCost,
          tokensIn: v.tokensIn,
          tokensCached: v.tokensCached,
          tokensOut: v.tokensOut,
          tokensTotal,
          metric: tab === "cost" && hasCost ? v.cost : tokensTotal,
        };
      })
      .sort((a, b) => b.metric - a.metric || b.tokensTotal - a.tokensTotal);

    return {
      totalCost,
      hasCost,
      partialCost,
      tokensIn,
      tokensCached,
      tokensOut,
      totalTokens,
      standardTokens,
      fastTokens,
      standardCost,
      fastCost,
      sessionCount: sessionIds.size,
      providers,
      models,
    };
  }, [filteredSamples, profileById, tab]);

  const chartBuckets = useMemo((): ChartBucket[] => {
    const now = nowTick;
    const count = range === "24h" ? 24 : range === "7d" ? 7 : 30;
    const stepMs =
      range === "24h"
        ? 3_600_000
        : range === "90d"
          ? 3 * 86_400_000
          : 86_400_000;

    const buckets: ChartBucket[] = [];
    const byKey = new Map<string, ChartBucket>();

    if (range === "90d") {
      for (let i = count - 1; i >= 0; i -= 1) {
        const ts = now - i * stepMs;
        const d = new Date(ts);
        d.setHours(0, 0, 0, 0);
        buckets.push({
          key: String(i),
          label: `${d.getMonth() + 1}/${d.getDate()}`,
          ts: d.getTime(),
          byProvider: { claude_code: 0, codex: 0, antigravity: 0 },
          total: 0,
        });
      }
      for (const s of filteredSamples) {
        const ts = Date.parse(s.ts);
        if (Number.isNaN(ts)) continue;
        const prov = profileById.get(s.profile_id)?.provider ?? "claude_code";
        const val =
          tab === "cost"
            ? (safeCost(s.cost_usd) ?? 0)
            : safeNonNegative(s.tokens_in) +
              safeNonNegative(s.tokens_cached) +
              safeNonNegative(s.tokens_out);
        const ageIdx = Math.floor((now - ts) / stepMs);
        const bucketIdx = count - 1 - Math.max(0, Math.min(count - 1, ageIdx));
        const b = buckets[bucketIdx];
        if (b) {
          b.byProvider[prov] += val;
          b.total += val;
        }
      }
      return buckets;
    }

    for (let i = count - 1; i >= 0; i -= 1) {
      const ts = now - i * stepMs;
      const { key, label, startTs } = bucketKeyFor(ts, range);
      if (byKey.has(key)) continue;
      const bucket: ChartBucket = {
        key,
        label,
        ts: startTs,
        byProvider: { claude_code: 0, codex: 0, antigravity: 0 },
        total: 0,
      };
      byKey.set(key, bucket);
      buckets.push(bucket);
    }

    for (const s of filteredSamples) {
      const ts = Date.parse(s.ts);
      if (Number.isNaN(ts)) continue;
      const { key } = bucketKeyFor(ts, range);
      const b = byKey.get(key);
      if (!b) continue;
      const prov = profileById.get(s.profile_id)?.provider ?? "claude_code";
      const val =
        tab === "cost"
          ? (safeCost(s.cost_usd) ?? 0)
          : safeNonNegative(s.tokens_in) +
            safeNonNegative(s.tokens_cached) +
            safeNonNegative(s.tokens_out);
      b.byProvider[prov] += val;
      b.total += val;
    }

    return buckets;
  }, [filteredSamples, profileById, range, nowTick, tab]);

  const activeProvidersInChart = useMemo(() => {
    const active = PROVIDERS_ORDER.filter((p) =>
      chartBuckets.some((b) => b.byProvider[p] > 0),
    );
    return active.length > 0 ? active : [];
  }, [chartBuckets]);

  const handleOpenWorkspaceMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "所有环境",
        checked: workspaceFilter === null,
        run: () => setWorkspaceFilter(null),
      },
      ...snapshot.workspaces.map((ws) => ({
        label: ws.name,
        checked: workspaceFilter === ws.id,
        run: () => setWorkspaceFilter(ws.id),
      })),
    ];
    menu(anchor, entries);
  };

  const handleOpenProviderMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "所有提供方",
        checked: providerFilter === null,
        run: () => setProviderFilter(null),
      },
      ...PROVIDERS_ORDER.map((prov) => ({
        label: providerNames[prov],
        icon: <ProviderLogo provider={prov} size={13} />,
        checked: providerFilter === prov,
        run: () => setProviderFilter(prov),
      })),
    ];
    menu(anchor, entries);
  };

  const handleRefresh = () => {
    setNowTick(Date.now());
    notify("已刷新用量统计");
  };

  const switchToProfile = async (profile: ProviderProfile) => {
    if (!onSwitchProfile) return;
    const result = await onSwitchProfile(profile.id, { navigate: false });
    if (result !== false) {
      notify(`已切换到 ${profile.label}`);
    }
  };

  const selectedWorkspaceName =
    workspaceFilter === null
      ? "所有环境"
      : snapshot.workspaces.find((ws) => ws.id === workspaceFilter)?.name ?? "所有环境";

  const selectedProviderName =
    providerFilter === null ? "所有提供方" : providerNames[providerFilter];

  const isCostMode = tab === "cost";
  const formatMetric = (val: number): string =>
    isCostMode ? formatUsd(val) : formatTokens(val);

  const primaryTotalText =
    filteredSamples.length === 0
      ? isCostMode
        ? "$0.00"
        : "0"
      : isCostMode
        ? stats.hasCost
          ? formatUsd(stats.totalCost)
          : "—"
        : formatTokens(stats.totalTokens);

  const sourceBadgeLabel =
    isCostMode && stats.hasCost
      ? stats.partialCost
        ? "混合估算"
        : "API 估算"
      : "本地统计";

  const totalInput = stats.tokensIn + stats.tokensCached;
  const cacheHitRatio = totalInput > 0 ? stats.tokensCached / totalInput : 0;

  // SVG chart geometry
  const W = 640;
  const H = 220;
  const padL = 58;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const rawMax = Math.max(...chartBuckets.map((b) => b.total), 0);
  const maxVal = rawMax > 0 ? rawMax : isCostMode ? 0.01 : 1;
  const xFor = (i: number): number =>
    chartBuckets.length <= 1
      ? padL + plotW / 2
      : padL + (i / (chartBuckets.length - 1)) * plotW;
  const yFor = (val: number): number => padT + plotH - (val / maxVal) * plotH;

  const yTicks = [0, 0.5, 1].map((t) => ({
    y: padT + plotH * (1 - t),
    label: filteredSamples.length === 0 || rawMax === 0 ? "0" : formatMetric(maxVal * t),
  }));

  const labelStep = Math.max(1, Math.ceil(chartBuckets.length / 6));
  const hoveredBucket =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartBuckets.length
      ? chartBuckets[hoverIdx]
      : null;

  const granularityLabel =
    range === "24h" ? "按小时" : range === "90d" ? "按 3 天" : "按天";

  const renderChart = () => {
    const hasChartData =
      filteredSamples.length > 0 && chartBuckets.some((b) => b.total > 0);
    const totalPath = chartBuckets
      .map((b, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(b.total).toFixed(1)}`)
      .join(" ");
    const areaPath =
      chartBuckets.length > 0
        ? `${totalPath} L${xFor(chartBuckets.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${xFor(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`
        : "";

    const tipAnchorRight = hoverIdx !== null && hoverIdx >= chartBuckets.length * 0.58;
    const tipStyle =
      hoveredBucket && hoverIdx !== null
        ? tipAnchorRight
          ? {
              display: "block",
              right: `${Math.max(2, ((W - xFor(hoverIdx)) / W) * 100 + 2)}%`,
              top: "28px",
            }
          : {
              display: "block",
              left: `${Math.min(62, Math.max(4, (xFor(hoverIdx) / W) * 100 + 2))}%`,
              top: "28px",
            }
        : undefined;

    return (
      <div
        className="usage-chart-wrap"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <div className="usage-chart-head">
          <div className="uct">
            {isCostMode ? "费用趋势" : "Token 趋势"} · {granularityLabel}
          </div>
          {allSamples.length > 0 && filteredSamples.length === 0 && (
            <span className="usage-empty-hint">当前筛选范围内无记录</span>
          )}
        </div>
        <svg
          className="uchart"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={isCostMode ? "费用趋势图，使用左右方向键查看时段" : "Token 趋势图，使用左右方向键查看时段"}
        >
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line className="ugl" x1={padL} y1={tick.y} x2={W - padR} y2={tick.y} />
              <text className="usage-axis-label" x={padL - 8} y={tick.y + 3} textAnchor="end">
                {tick.label}
              </text>
            </g>
          ))}

          {hasChartData && (
            <>
              <path d={areaPath} fill="var(--accent)" opacity="0.12" />
              <path className="uln" d={totalPath} stroke="var(--u-total)" />
              {activeProvidersInChart.length > 1 &&
                activeProvidersInChart.map((prov) => {
                  const pPath = chartBuckets
                    .map(
                      (b, i) =>
                        `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(b.byProvider[prov]).toFixed(1)}`,
                    )
                    .join(" ");
                  return (
                    <path
                      key={prov}
                      className="uln"
                      d={pPath}
                      stroke={PROVIDER_COLOR[prov]}
                      opacity="0.7"
                    />
                  );
                })}
            </>
          )}

          {!hasChartData && (
            <text
              className="usage-chart-empty"
              x={padL + plotW / 2}
              y={padT + plotH / 2}
              textAnchor="middle"
            >
              {isCostMode && filteredSamples.length > 0 && !stats.hasCost
                ? "本地统计未提供费用字段"
                : "暂无用量数据"}
            </text>
          )}

          {chartBuckets.map((b, i) => {
            const showLabel = i % labelStep === 0 || i === chartBuckets.length - 1;
            const colW = plotW / Math.max(1, chartBuckets.length);
            const cx = xFor(i);
            return (
              <g key={b.key}>
                {showLabel && (
                  <text className="usage-axis-label" x={cx} y={H - 8} textAnchor="middle">
                    {b.label}
                  </text>
                )}
                <rect
                  ref={(el) => {
                    bucketRefs.current[i] = el;
                  }}
                  className="usage-bucket-hit"
                  x={cx - colW / 2}
                  y={padT}
                  width={colW}
                  height={plotH}
                  fill="var(--clear)"
                  tabIndex={i === (hoverIdx ?? 0) ? 0 : -1}
                  role="button"
                  aria-label={`${b.label} 合计 ${formatMetric(b.total)}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onFocus={() => setHoverIdx(i)}
                  onBlur={() => setHoverIdx((cur) => (cur === i ? null : cur))}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight") {
                      e.preventDefault();
                      const next = Math.min(chartBuckets.length - 1, i + 1);
                      setHoverIdx(next);
                      bucketRefs.current[next]?.focus();
                    } else if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      const prev = Math.max(0, i - 1);
                      setHoverIdx(prev);
                      bucketRefs.current[prev]?.focus();
                    }
                  }}
                />
              </g>
            );
          })}

          {hoveredBucket && hoverIdx !== null && (
            <line
              className="uhl"
              x1={xFor(hoverIdx)}
              y1={padT}
              x2={xFor(hoverIdx)}
              y2={padT + plotH}
              style={{ opacity: 1 }}
            />
          )}
        </svg>

        {hoveredBucket && tipStyle && (
          <div className="utip usage-utip" style={tipStyle}>
            <div className="tt">{hoveredBucket.label}</div>
            {PROVIDERS_ORDER.filter((p) => hoveredBucket.byProvider[p] > 0).map((p) => (
              <div key={p}>
                <span
                  className="ud"
                  style={{ background: PROVIDER_COLOR[p], flex: "none", width: 6, height: 6 }}
                />
                <span>{providerNames[p]}</span>
                <b>{formatMetric(hoveredBucket.byProvider[p])}</b>
              </div>
            ))}
            <div className="ttot">
              <span>合计</span>
              <b>{formatMetric(hoveredBucket.total)}</b>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderLimitsTab = () => {
    const groups = PROVIDERS_ORDER.filter(
      (p) => providerFilter === null || providerFilter === p,
    )
      .map((provider) => ({
        provider,
        profiles: snapshot.profiles.filter((prof) => prof.provider === provider),
      }))
      .filter((g) => g.profiles.length > 0);

    if (groups.length === 0) {
      return (
        <div className="emptyblock" style={{ display: "flex" }}>
          <div>
            <Loader kind="reading" size={52} />
            <b>暂无账号额度信息</b>
            <p>在设置 › 账号与额度中添加账号后，这里会显示 5 小时和本周额度窗口。</p>
          </div>
        </div>
      );
    }

    const findWindow = (profileId: string, kind: LimitKind): LimitWindow | undefined =>
      snapshot.limits.find((w) => w.profile_id === profileId && w.kind === kind);

    const openAccountMenu = (anchor: HTMLElement, profile: ProviderProfile) => {
      const isCurrent = activeTask?.profile_id === profile.id;
      const entries: MenuEntry[] = [
        {
          heading: true,
          label: `${providerNames[profile.provider]} · ${profile.label} (${profile.plan})`,
        },
        {
          label: isCurrent ? "当前正在使用此账号" : "换到这个账号",
          icon: <Icon name="check" size={13} />,
          disabled: isCurrent || !onSwitchProfile,
          run: () => void switchToProfile(profile),
        },
      ];
      menu(anchor, entries);
    };

    const renderWindowRow = (profileId: string, kind: LimitKind) => {
      const win = findWindow(profileId, kind);
      const remaining = win?.remaining_pct ?? null;
      const level = quotaLevelClass(remaining);
      const safePct = remaining !== null && Number.isFinite(remaining) ? clampPct(remaining) : null;
      const pacePct =
        win?.pace_pct !== null && win?.pace_pct !== undefined && Number.isFinite(win.pace_pct)
          ? clampPct(win.pace_pct)
          : null;

      return (
        <div key={kind} className="usage-lwin-row">
          <div className="lk">
            <span>{WINDOW_LABELS[kind]}</span>
            <div className={`lbig${level ? ` ${level}` : ""}`}>
              {safePct !== null ? (
                <>
                  {Math.round(safePct)}%<small>剩余</small>
                </>
              ) : (
                <>
                  —<small>本地统计</small>
                </>
              )}
            </div>
            <span className="lrec">
              {safePct !== null
                ? win?.recover_note || "正常"
                : "按量或未获取"}
            </span>
          </div>
          <div className="lbar">
            <div
              className={`usage-lseg${safePct === null ? " unknown" : level ? ` ${level}` : ""}`}
              role="progressbar"
              aria-label={`${WINDOW_LABELS[kind]}剩余额度`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={safePct ?? undefined}
            >
              {safePct !== null && (
                <div className="usage-lfill" style={{ width: `${safePct}%` }} />
              )}
              {pacePct !== null && (
                <div
                  className="lpace"
                  style={{ left: `${pacePct}%` }}
                  title={`匀速应剩余 ${Math.round(pacePct)}%`}
                />
              )}
              <span className="lname">
                {safePct !== null ? (
                  <>
                    <b>{Math.round(safePct)}%</b> 剩余 · 已用 {Math.round(100 - safePct)}%
                  </>
                ) : (
                  "按量或未获取"
                )}
              </span>
              <span className="lchip">{formatResetCountdown(win?.resets_at ?? null, nowTick)}</span>
            </div>
          </div>
        </div>
      );
    };

    return (
      <>
        {groups.map(({ provider, profiles }) => (
          <div key={provider}>
            <div className="lprov">
              <ProviderLogo provider={provider} size={15} label={providerNames[provider]} />
              <b>{providerNames[provider]}</b>
              <small>{profiles.length} 个账号</small>
            </div>
            {profiles.map((profile) => {
              const isCurrent = activeTask?.profile_id === profile.id;
              return (
                <article
                  key={profile.id}
                  className="usage-lcard"
                  aria-label={`${providerNames[provider]} ${profile.label}`}
                >
                  <div className="usage-lcard-head">
                    <b>{profile.label}</b>
                    <small>{profile.plan}</small>
                    {isCurrent && <span className="tag t-done">当前</span>}
                    <span className="sp" />
                    <button
                      type="button"
                      className="ib"
                      aria-label={`${profile.label} 更多选项`}
                      onClick={(e) => openAccountMenu(e.currentTarget, profile)}
                    >
                      <Icon name="more" size={14} />
                    </button>
                    <button
                      type="button"
                      className={isCurrent ? "btn ghost" : "btn sec"}
                      disabled={isCurrent || !onSwitchProfile}
                      onClick={() => void switchToProfile(profile)}
                    >
                      {isCurrent ? "当前使用中" : "换到这个账号"}
                    </button>
                  </div>
                  {renderWindowRow(profile.id, "session")}
                  {renderWindowRow(profile.id, "weekly")}
                </article>
              );
            })}
          </div>
        ))}
        <div className="usage-refresh-meta">
          额度阈值：&lt; 35% 警告 · &lt; 15% 错误 · 缺失官方窗口时标记为「本地统计」
        </div>
      </>
    );
  };

  const maxModelMetric = Math.max(...stats.models.map((m) => m.metric), 0);
  const totalSpeedTokens = stats.standardTokens + stats.fastTokens;
  const typeTotal = Math.max(stats.totalTokens, 1);

  return (
    <section className="view show" id="v-usage">
      <div className="uhead">
        <div className="ucrumb">
          <b>用量</b>
          <i>/</i>
          <button
            type="button"
            aria-label={`筛选环境，当前：${selectedWorkspaceName}`}
            onClick={(e) => handleOpenWorkspaceMenu(e.currentTarget)}
          >
            <span>{selectedWorkspaceName}</span>
            <Icon name="down" size={12} />
          </button>
          <i>/</i>
          <button
            type="button"
            aria-label={`筛选提供方，当前：${selectedProviderName}`}
            onClick={(e) => handleOpenProviderMenu(e.currentTarget)}
          >
            <span>{selectedProviderName}</span>
            <Icon name="down" size={12} />
          </button>
        </div>

        <span className="sp" />

        {tab !== "limits" && (
          <div className="seg2" role="tablist" aria-label="时间范围">
            {(["24h", "7d", "30d", "90d"] as UsageRange[]).map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={range === r}
                className={range === r ? "on" : ""}
                onClick={() => {
                  setRange(r);
                  setHoverIdx(null);
                }}
              >
                {RANGE_LABELS[r]}
              </button>
            ))}
          </div>
        )}

        <div className="seg2" role="tablist" aria-label="用量页签">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cost"}
            className={tab === "cost" ? "on" : ""}
            onClick={() => {
              setTab("cost");
              setHoverIdx(null);
            }}
          >
            费用
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "tokens"}
            className={tab === "tokens" ? "on" : ""}
            onClick={() => {
              setTab("tokens");
              setHoverIdx(null);
            }}
          >
            token
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "limits"}
            className={tab === "limits" ? "on" : ""}
            onClick={() => setTab("limits")}
          >
            限制
          </button>
        </div>

        <button
          type="button"
          className="ib"
          title="刷新用量"
          aria-label="刷新用量"
          onClick={handleRefresh}
        >
          <Icon name="retry" size={14} />
        </button>
        <button
          type="button"
          className="ib"
          title="关闭 (Esc)"
          aria-label="关闭"
          onClick={() => navigate("work")}
        >
          <Icon name="x" size={14} />
        </button>
      </div>

      <div className="ubody">
        {tab === "limits" ? (
          renderLimitsTab()
        ) : (
          <>
            <div className="ugrid">
              <div>
                <div className="utot">
                  <b>
                    {primaryTotalText}
                    <span className="usage-source-badge">{sourceBadgeLabel}</span>
                  </b>
                  <small>
                    {stats.sessionCount} 个会话
                    {filteredSamples.length === 0
                      ? " · 暂无用量数据"
                      : isCostMode && !stats.hasCost
                        ? " · 采样未提供费用"
                        : isCostMode && stats.partialCost
                          ? " · 仅统计含费用采样"
                          : ` · ${range === "24h" ? "过去 24 小时" : `过去 ${range}`}`}
                  </small>
                  {(orphanedInFilterCount > 0 || invalidTsCount > 0) && (
                    <div className="usage-filter-note">
                      {orphanedInFilterCount > 0 && `已排除 ${orphanedInFilterCount} 条已删除会话的采样`}
                      {orphanedInFilterCount > 0 && invalidTsCount > 0 ? " · " : ""}
                      {invalidTsCount > 0 && `已忽略 ${invalidTsCount} 条时间戳异常的采样`}
                    </div>
                  )}
                </div>

                {stats.providers.length > 0 ? (
                  stats.providers.map((p) => {
                    const share =
                      isCostMode && stats.hasCost && stats.totalCost > 0
                        ? p.cost / stats.totalCost
                        : stats.totalTokens > 0
                          ? p.tokensTotal / stats.totalTokens
                          : 0;
                    return (
                      <div key={p.provider} className="uprow">
                        <div className="up1">
                          <span
                            className="ud"
                            style={{ background: PROVIDER_COLOR[p.provider] }}
                          />
                          <ProviderLogo
                            provider={p.provider}
                            size={13}
                            label={providerNames[p.provider]}
                          />
                          <b>{providerNames[p.provider]}</b>
                          <small>{p.sessions} 会话</small>
                          <span className="sp" />
                          <em>
                            {isCostMode
                              ? p.hasCost
                                ? formatUsd(p.cost)
                                : "—"
                              : formatTokens(p.tokensTotal)}
                          </em>
                        </div>
                        <div className="up2">
                          {formatPct(share)} · {formatTokens(p.tokensTotal)} token
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="usage-empty-hint">暂无用量数据</div>
                )}
              </div>

              {renderChart()}
            </div>

            <div className="usec">总计</div>
            <div className="u5">
              <div>
                <small>处理的 token</small>
                <b>{formatTokens(stats.totalTokens)}</b>
              </div>
              <div>
                <small>缓存的输入</small>
                <b>{formatTokens(stats.tokensCached)}</b>
              </div>
              <div>
                <small>未缓存的输入</small>
                <b>{formatTokens(stats.tokensIn)}</b>
              </div>
              <div>
                <small>输出</small>
                <b>{formatTokens(stats.tokensOut)}</b>
              </div>
              <div>
                <small>缓存节省</small>
                <b>
                  {totalInput > 0 ? `${(cacheHitRatio * 100).toFixed(1)}% 命中` : "—"}
                </b>
              </div>
            </div>

            <div className="u2">
              <div>
                <div className="usec2">
                  <span>按类型</span>
                  <span className="sp" />
                  <small>
                    共 <b>{formatTokens(stats.totalTokens)}</b>
                  </small>
                </div>
                <div className="ubar">
                  {stats.totalTokens > 0 ? (
                    <>
                      <i
                        style={{
                          flex: stats.tokensIn,
                          background: "var(--faint)",
                          display: stats.tokensIn > 0 ? "block" : "none",
                        }}
                      />
                      <i
                        style={{
                          flex: stats.tokensCached,
                          background: "var(--accent)",
                          display: stats.tokensCached > 0 ? "block" : "none",
                        }}
                      />
                      <i
                        style={{
                          flex: stats.tokensOut,
                          background: "var(--u-codex)",
                          display: stats.tokensOut > 0 ? "block" : "none",
                        }}
                      />
                    </>
                  ) : (
                    <i style={{ flex: 1, background: "var(--fill2)" }} />
                  )}
                </div>
                <div className="uleg">
                  <span>
                    <i style={{ background: "var(--faint)" }} />
                    未缓存输入 <b>{formatTokens(stats.tokensIn)}</b> (
                    {formatPct(stats.tokensIn / typeTotal)})
                  </span>
                  <span>
                    <i style={{ background: "var(--accent)" }} />
                    缓存读取 <b>{formatTokens(stats.tokensCached)}</b> (
                    {formatPct(stats.tokensCached / typeTotal)})
                  </span>
                  <span>
                    <i style={{ background: "var(--u-codex)" }} />
                    输出 <b>{formatTokens(stats.tokensOut)}</b> (
                    {formatPct(stats.tokensOut / typeTotal)})
                  </span>
                </div>
              </div>

              <div>
                <div className="usec2">
                  <span>按速度</span>
                  <span className="sp" />
                  <small>
                    快速 <b>{formatTokens(stats.fastTokens)}</b>
                  </small>
                </div>
                <div className="ubar">
                  {totalSpeedTokens > 0 ? (
                    <>
                      <i
                        style={{
                          flex: stats.standardTokens,
                          background: "var(--faint)",
                          display: stats.standardTokens > 0 ? "block" : "none",
                        }}
                      />
                      <i
                        style={{
                          flex: stats.fastTokens,
                          background: "var(--accent)",
                          display: stats.fastTokens > 0 ? "block" : "none",
                        }}
                      />
                    </>
                  ) : (
                    <i style={{ flex: 1, background: "var(--fill2)" }} />
                  )}
                </div>
                <div className="uleg">
                  <span>
                    <i style={{ background: "var(--faint)" }} />
                    标准 <b>{formatTokens(stats.standardTokens)}</b>
                    {stats.hasCost ? ` (${formatUsd(stats.standardCost)})` : ""}
                  </span>
                  <span>
                    <i style={{ background: "var(--accent)" }} />
                    快速 <b>{formatTokens(stats.fastTokens)}</b>
                    {stats.hasCost ? ` (${formatUsd(stats.fastCost)})` : ""}
                  </span>
                </div>
              </div>
            </div>

            <div className="usec">明细</div>
            <div className="usage-table-wrap">
              <table className="utab">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>模型</th>
                    <th>费用</th>
                    <th>占比</th>
                    <th>输入</th>
                    <th>缓存</th>
                    <th>输出</th>
                    <th>总 token</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.models.length > 0 ? (
                    stats.models.map((row, idx) => {
                      const share =
                        isCostMode && stats.hasCost && stats.totalCost > 0
                          ? row.cost / stats.totalCost
                          : stats.totalTokens > 0
                            ? row.tokensTotal / stats.totalTokens
                            : 0;
                      const barPct =
                        maxModelMetric > 0
                          ? Math.max(2, (row.metric / maxModelMetric) * 100)
                          : 0;
                      return (
                        <tr key={`${row.provider}-${row.model}`}>
                          <td>{idx + 1}</td>
                          <td>
                            <div className="um">
                              <ProviderLogo
                                provider={row.provider}
                                size={13}
                                label={providerNames[row.provider]}
                              />
                              <span>{row.model}</span>
                            </div>
                            {barPct > 0 && (
                              <span
                                className="uu"
                                style={{
                                  width: `${barPct}%`,
                                  background: PROVIDER_COLOR[row.provider],
                                }}
                              />
                            )}
                          </td>
                          <td>{row.hasCost ? formatUsd(row.cost) : "—"}</td>
                          <td>{formatPct(share)}</td>
                          <td>{formatTokens(row.tokensIn)}</td>
                          <td>{formatTokens(row.tokensCached)}</td>
                          <td>{formatTokens(row.tokensOut)}</td>
                          <td>{formatTokens(row.tokensTotal)}</td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr className="usage-utab-empty">
                      <td colSpan={8}>暂无用量数据</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

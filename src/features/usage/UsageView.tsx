import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { TabList, hasOpenOverlay } from "../../components/ui";
import {
  Icon,
  Loader,
  ProviderLogo,
  useDocumentVisible,
} from "../../components/visual";
import type { LimitKind, LimitWindow, Provider, ProviderProfile, UsageSample } from "../../ipc";
import { live, providerNames, type MenuEntry, type ViewProps } from "../context";
import { accountModelTarget } from "../workbench/utils";
import {
  PROVIDER_COLOR,
  RANGE_LABELS,
  RANGE_MS,
  clampPct,
  formatPct,
  formatResetCountdown,
  formatTokens,
  quotaLevelClass,
  safeNonNegative,
  type UsageRange,
} from "./format";
import {
  getInitialUsageRange,
  getInitialUsageTab,
  saveUsageRange,
  saveUsageTab,
  type UsageTab,
} from "../../state/usageTab";
import { durationMs } from "../../styles/tokens";
import "../../styles/pages.css";
import "./usage.css";

export interface UsageViewProps extends ViewProps {
  usageSamples: UsageSample[];
  usageStatus: "loading" | "ready" | "failed";
  refreshing: boolean;
  onRefresh: () => Promise<void>;
}

type UsageProvider = Provider | "unknown";

const usageProviderNames = { ...providerNames, unknown: "未知提供方" };
const usageProviderColors = { ...PROVIDER_COLOR, unknown: "var(--text-3)" };

interface ChartBucket {
  key: string;
  label: string;
  ts: number;
  byProvider: Record<UsageProvider, number>;
  total: number;
}

interface ProviderStat {
  provider: UsageProvider;
  sessions: number;

  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensTotal: number;
}

interface ModelRow {
  model: string;
  provider: UsageProvider;

  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  tokensTotal: number;
}

const PROVIDERS_ORDER: Provider[] = ["codex", "antigravity", "pi"];

const WINDOW_LABELS: Record<LimitKind, string> = {
  session: "5 小时窗口",
  weekly: "每周窗口",
  other: "额度窗口",
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};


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
    selectTaskModel,
    usageSamples: allSamples,
    usageStatus,
    refreshing,
    onRefresh,
  } = props;

  const [tab, setTab] = useState<UsageTab>(() => getInitialUsageTab());
  const [range, setRange] = useState<UsageRange>(() => getInitialUsageRange());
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
    let tokensIn = 0;
    let tokensCached = 0;
    let tokensOut = 0;
    let writes = 0;
    let reasoning = 0;
    let writeSamples = 0;
    let reasoningSamples = 0;

    const sessionIds = new Set<string>();

    const provMap = new Map<
      UsageProvider,
      {
        sessions: Set<string>;

        tokensIn: number;
        tokensCached: number;
        tokensOut: number;
      }
    >();

    const modelMap = new Map<
      string,
      {
        model: string;
        provider: UsageProvider;

        tokensIn: number;
        tokensCached: number;
        tokensOut: number;
      }
    >();

    for (const s of filteredSamples) {
      const prov = profileById.get(s.profile_id)?.provider ?? "unknown";
      const tIn = safeNonNegative(s.tokens_in);
      const tCached = safeNonNegative(s.tokens_cached);
      const tOut = safeNonNegative(s.tokens_out);

      tokensIn += tIn;
      tokensCached += tCached;
      tokensOut += tOut;
      if (s.tokens_cache_write != null) {
        writes += safeNonNegative(s.tokens_cache_write);
        writeSamples++;
      }
      if (s.tokens_reasoning != null) {
        reasoning += safeNonNegative(s.tokens_reasoning);
        reasoningSamples++;
      }
      sessionIds.add(s.task_id);

      let pEntry = provMap.get(prov);
      if (!pEntry) {
        pEntry = {
          sessions: new Set<string>(),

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

      const mKey = `${prov}::${s.model}`;
      let mEntry = modelMap.get(mKey);
      if (!mEntry) {
        mEntry = {
          model: s.model,
          provider: prov,

          tokensIn: 0,
          tokensCached: 0,
          tokensOut: 0,
        };
        modelMap.set(mKey, mEntry);
      }
      mEntry.tokensIn += tIn;
      mEntry.tokensCached += tCached;
      mEntry.tokensOut += tOut;
    }

    const totalTokens = tokensIn + tokensCached + tokensOut;

    const providers: ProviderStat[] = Array.from(provMap.entries())
      .map(([provider, v]) => ({
        provider,
        sessions: v.sessions.size,
        tokensIn: v.tokensIn,
        tokensCached: v.tokensCached,
        tokensOut: v.tokensOut,
        tokensTotal: v.tokensIn + v.tokensCached + v.tokensOut,
      }))
      .sort((a, b) => b.tokensTotal - a.tokensTotal);

    const models: ModelRow[] = Array.from(modelMap.values())
      .map((v) => {
        const tokensTotal = v.tokensIn + v.tokensCached + v.tokensOut;
        return {
          model: v.model,
          provider: v.provider,
          tokensIn: v.tokensIn,
          tokensCached: v.tokensCached,
          tokensOut: v.tokensOut,
          tokensTotal,
        };
      })
      .sort((a, b) => b.tokensTotal - a.tokensTotal);

    return {
      tokensIn,
      tokensCached,
      tokensOut,
      totalTokens,
      writes,
      writeSamples,
      reasoning,
      reasoningSamples,
      sessionCount: sessionIds.size,
      providers,
      models,
    };
  }, [filteredSamples, profileById]);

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
          byProvider: { codex: 0, antigravity: 0, pi: 0, unknown: 0 },
          total: 0,
        });
      }
      for (const s of filteredSamples) {
        const ts = Date.parse(s.ts);
        if (Number.isNaN(ts)) continue;
        const prov = profileById.get(s.profile_id)?.provider ?? "unknown";
        const val =
          safeNonNegative(s.tokens_in) +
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
        byProvider: { codex: 0, antigravity: 0, pi: 0, unknown: 0 },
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
      const prov = profileById.get(s.profile_id)?.provider ?? "unknown";
      const val =
        safeNonNegative(s.tokens_in) +
            safeNonNegative(s.tokens_cached) +
            safeNonNegative(s.tokens_out);
      b.byProvider[prov] += val;
      b.total += val;
    }

    return buckets;
  }, [filteredSamples, profileById, range, nowTick]);

  const activeProvidersInChart = useMemo(() => {
    const active = [...PROVIDERS_ORDER, "unknown" as const].filter((p) =>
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
        label: usageProviderNames[prov],
        icon: <ProviderLogo provider={prov} size={13} />,
        checked: providerFilter === prov,
        run: () => setProviderFilter(prov),
      })),
    ];
    menu(anchor, entries);
  };

  const handleRefresh = () => {
    setNowTick(Date.now());
    void onRefresh();
  };

  const switchReason = (profile: ProviderProfile) => {
    if (!activeTask) return "请先选择一个会话";
    if (live(activeTask)) return "运行或排队期间无法切换账号或模型";
    if (activeTask.state === "closed") return "会话已关闭，无法切换账号或模型";
    return accountModelTarget(snapshot, profile, activeTask).reason;
  };

  const selectedWorkspaceName =
    workspaceFilter === null
      ? "所有环境"
      : snapshot.workspaces.find((ws) => ws.id === workspaceFilter)?.name ?? "所有环境";

  const selectedProviderName =
    providerFilter === null ? "所有提供方" : providerNames[providerFilter];

  const formatMetric = formatTokens;
  const detailCount = (tokens: number, reported: number) => {
    if (!reported) return "—";
    const coverage = reported < filteredSamples.length ? "（部分记录）" : "";
    return formatTokens(tokens) + coverage;
  };
  const primaryTotalText = filteredSamples.length ? formatTokens(stats.totalTokens) : "—";
  const usageStatusText = usageStatus === "failed" ? "历史用量读取失败" : usageStatus === "loading" ? "正在读取历史用量" : "暂无用量数据";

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
  const maxVal = rawMax > 0 ? rawMax : 1;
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
            Token 趋势 · {granularityLabel}
          </div>
          {allSamples.length > 0 && filteredSamples.length === 0 && (
            <span className="usage-empty-hint">当前筛选范围内无记录</span>
          )}
        </div>
        <svg
          className="uchart"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Token 趋势图，使用左右方向键查看时段"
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
              <path d={areaPath} fill="var(--primary)" opacity="0.12" />
              <path className="uln" d={totalPath} stroke="var(--text-2)" />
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
                      stroke={usageProviderColors[prov]}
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
              {usageStatusText}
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
                  style={{ background: usageProviderColors[p], flex: "none", width: 6, height: 6 }}
                />
                <span>{usageProviderNames[p]}</span>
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
        <div className="emptyblock on">
          <div>
            <Loader kind="reading" size={52} />
            <b>暂无账号额度信息</b>
            <p>添加账号后可读取提供方公布的额度窗口。</p>
          </div>
        </div>
      );
    }

    const openAccountMenu = (anchor: HTMLElement, profile: ProviderProfile) => {
      const isCurrent = activeTask?.profile_id === profile.id;
      const reason = switchReason(profile);
      const entries: MenuEntry[] = [
        {
          heading: true,
          label: `${providerNames[profile.provider]} · ${profile.label} (${profile.plan})`,
        },
        {
          label: isCurrent ? "当前正在使用此账号" : "切换到此账号",
          icon: <Icon name="check" size={13} />,
          disabled: isCurrent || !!reason,
          hint: isCurrent ? undefined : reason,
          run: () => selectTaskModel(activeTask?.id, profile.id),
        },
      ];
      menu(anchor, entries);
    };

    const windowKey = (win: LimitWindow) =>
      `${win.pool_id ?? "default"}/${win.kind}`;
    const windowRemaining = (win: LimitWindow): number | null => {
      const expired =
        win.resets_at !== null && Date.parse(win.resets_at) <= nowTick;
      if (
        expired ||
        win.remaining_pct === null ||
        !Number.isFinite(win.remaining_pct)
      ) {
        return null;
      }
      return clampPct(win.remaining_pct);
    };

    const renderWindowRow = (win: LimitWindow) => {
      const label = win.label ?? WINDOW_LABELS[win.kind];
      const remaining = windowRemaining(win);
      const expired =
        win.resets_at !== null && Date.parse(win.resets_at) <= nowTick;
      const level = quotaLevelClass(remaining);
      const pacePct =
        win.pace_pct !== null && Number.isFinite(win.pace_pct)
          ? clampPct(win.pace_pct)
          : null;
      const reset = formatResetCountdown(win.resets_at, nowTick);
      const resetTitle = [
        win.resets_at
          ? `重置于 ${new Date(win.resets_at).toLocaleString()}`
          : null,
        win.recover_note,
      ]
        .filter(Boolean)
        .join(" · ");

      return (
        <div
          key={windowKey(win)}
          className={`ulim-row${level ? ` ${level}` : ""}`}
        >
          <span className="ulim-label">{label}</span>
          <div
            className="ulim-track"
            role="progressbar"
            aria-label={`${label}剩余额度`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              remaining === null ? undefined : Math.round(remaining)
            }
            aria-valuetext={
              remaining === null
                ? "未知"
                : `剩余 ${Math.round(remaining)}%，${reset}`
            }
          >
            {remaining !== null && (
              <span className="ulim-fill" style={{ width: `${remaining}%` }} />
            )}
            {remaining !== null && pacePct !== null && (
              <span
                className="ulim-pace"
                style={{ left: `${pacePct}%` }}
                data-tip={`按时间进度应剩 ${Math.round(pacePct)}%`}
              />
            )}
          </div>
          <div className="ulim-val">
            {remaining !== null ? (
              <b>
                {Math.round(remaining)}%<small>剩余</small>
              </b>
            ) : (
              <b className="unknown">
                {win.error ?? (expired ? "等待更新" : "未知")}
              </b>
            )}
            <span className="ulim-reset" data-tip={resetTitle || undefined}>
              {reset}
            </span>
          </div>
        </div>
      );
    };

    return (
      <div className="ulim">
        {groups.map(({ provider, profiles }) => (
          <section
            key={provider}
            className="ulim-group"
            aria-label={providerNames[provider]}
          >
            <div className="ulim-prov">
              <ProviderLogo provider={provider} size={16} />
              <b>{providerNames[provider]}</b>
              <small>{profiles.length} 个账号</small>
            </div>
            {profiles.map((profile) => {
              const isCurrent = activeTask?.profile_id === profile.id;
              const windows = snapshot.limits.filter(
                (window) => window.profile_id === profile.id,
              );
              const known = windows.filter(
                (window) => windowRemaining(window) !== null,
              );
              const errors = windows
                .map((window) => window.error)
                .filter((error): error is string => Boolean(error));
              const checkedAt = windows.find(
                (window) => window.checked_at,
              )?.checked_at;
              const sources = [
                ...new Set(
                  windows.map((window) => window.source).filter(Boolean),
                ),
              ];
              return (
                <article
                  key={profile.id}
                  className="ulim-card"
                  aria-label={`${providerNames[provider]} ${profile.label}`}
                >
                  <div className="ulim-head">
                    <div className="ulim-who">
                      <b>{profile.label}</b>
                      {profile.plan && <small>{profile.plan}</small>}
                      {isCurrent && <span className="tag t-done">当前</span>}
                    </div>
                    {isCurrent ? (
                      <span className="ulim-inuse">当前使用中</span>
                    ) : (
                      <TButton
                        type="button"
                        variant="ghost" size="compact"
                        disabled={!!switchReason(profile)}
                        title={switchReason(profile)}
                        onClick={() => void selectTaskModel(activeTask?.id, profile.id)}
                      >
                        切换到此账号
                      </TButton>
                    )}
                    <TButton
                      type="button"
                      variant="ghost" size="icon-compact"
                      aria-label={`${profile.label} 更多选项`}
                      onClick={(e) => openAccountMenu(e.currentTarget, profile)}
                    >
                      <Icon name="more" size={14} />
                    </TButton>
                  </div>
                  {known.length > 0 ? (
                    <div className="ulim-rows">
                      {windows.map(renderWindowRow)}
                    </div>
                  ) : (
                    <p className="ulim-none">
                      {errors[0] ?? "该账号未返回额度信息"}
                    </p>
                  )}
                  {known.length > 0 && (checkedAt || sources.length > 0) && (
                    <p className="ulim-meta">
                      {checkedAt &&
                        `检查于 ${new Date(checkedAt).toLocaleString()}`}
                      {checkedAt && sources.length > 0 ? " · " : ""}
                      {sources.length > 0 && `来源 ${sources.join("、")}`}
                    </p>
                  )}
                </article>
              );
            })}
          </section>
        ))}
      </div>
    );
  };

  const maxModelMetric = Math.max(...stats.models.map((m) => m.tokensTotal), 0);
  const typeTotal = Math.max(stats.totalTokens, 1);

  return (
    <section className="view show" id="v-usage">
      <div className="vhead uhead">
        <h1>用量</h1>
        <span className="sp" />
        <div className="acts">
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            data-tip="刷新用量"
            aria-label="刷新用量"
            disabled={refreshing}
            onClick={handleRefresh}
          >
            <Icon name="retry" size={14} />
          </TButton>
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            data-tip="关闭 (Esc)"
            aria-label="关闭"
            onClick={() => navigate("work")}
          >
            <Icon name="x" size={14} />
          </TButton>
        </div>
      </div>

      <div className="pbar upbar">
        <TabList className="ptabs edge-fade" label="用量页签">
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="tab"
            aria-selected={tab === "tokens"}
            className={tab === "tokens" ? "on" : ""}
            onClick={() => {
              setTab("tokens");
              saveUsageTab("tokens");
              setHoverIdx(null);
            }}
          >
            使用量
          </TButton>
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="tab"
            aria-selected={tab === "limits"}
            className={tab === "limits" ? "on" : ""}
            onClick={() => {
              setTab("limits");
              saveUsageTab("limits");
            }}
          >
            限制
          </TButton>
        </TabList>

        {tab !== "limits" && (
          <div className="pchips edge-fade" role="group" aria-label="时间范围">
            {(["24h", "7d", "30d", "90d"] as UsageRange[]).map((r) => (
              <TButton variant="tertiary" size="compact" active={range === r}
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => {
                  setRange(r);
                  saveUsageRange(r);
                  setHoverIdx(null);
                }}
              >
                {RANGE_LABELS[r]}
              </TButton>
            ))}
          </div>
        )}

        <span className="sp" />

        <div className="pchips ufilters edge-fade" aria-label="筛选">
          {tab !== "limits" && (
            <TButton variant="tertiary" size="compact"
              type="button"
              aria-haspopup="menu"
              className={workspaceFilter !== null ? "on" : ""}
              aria-label={`筛选环境，当前：${selectedWorkspaceName}`}
              onClick={(e) => handleOpenWorkspaceMenu(e.currentTarget)}
            >
              <span className="k">环境</span>
              <span className="v">{workspaceFilter === null ? "全部" : selectedWorkspaceName}</span>
              <Icon name="down" size={12} />
            </TButton>
          )}
          <TButton variant="tertiary" size="compact"
            type="button"
            aria-haspopup="menu"
            className={providerFilter !== null ? "on" : ""}
            aria-label={`筛选提供方，当前：${selectedProviderName}`}
            onClick={(e) => handleOpenProviderMenu(e.currentTarget)}
          >
            <span className="k">提供方</span>
            <span className="v">{providerFilter === null ? "全部" : selectedProviderName}</span>
            <Icon name="down" size={12} />
          </TButton>
        </div>
      </div>

      <div className="ubody">
        {tab === "limits" ? (
          renderLimitsTab()
        ) : (
          <>
            <div className="ugrid">
              <div>
                <div className="utot">
                  <b>{primaryTotalText}</b>
                  <small>
                    {filteredSamples.length === 0 || usageStatus === "failed"
                      ? usageStatusText
                      : `${stats.sessionCount} 个会话 · ${range === "24h" ? "过去 24 小时" : `过去 ${range}`}`}
                    <span className="usage-source-badge">本机记录</span>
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
                      stats.totalTokens > 0 ? p.tokensTotal / stats.totalTokens : 0;
                    return (
                      <div key={p.provider} className="uprow">
                        <div className="up1">
                          <span
                            className="ud"
                            style={{ background: usageProviderColors[p.provider] }}
                          />
                          {p.provider !== "unknown" && (<ProviderLogo
                            provider={p.provider}
                            size={13}
                            label={usageProviderNames[p.provider]}
                          />)}
                          <b>{usageProviderNames[p.provider]}</b>
                          <small>{p.sessions} 会话</small>
                          <span className="sp" />
                          <em>{formatTokens(p.tokensTotal)}</em>
                        </div>
                        <div className="up2">占比 {formatPct(share)}</div>
                      </div>
                    );
                  })
                ) : (
                  <div className="usage-empty-hint">{usageStatusText}</div>
                )}
              </div>

              {renderChart()}
            </div>

            <div className="usec">总计</div>
            <div className="u5">
              <div>
                <small>总 Token</small>
                <b>{primaryTotalText}</b>
              </div>
              <div>
                <small>缓存读取</small>
                <b>{filteredSamples.length ? formatTokens(stats.tokensCached) : "—"}</b>
              </div>
              <div>
                <small>未缓存输入</small>
                <b>{filteredSamples.length ? formatTokens(stats.tokensIn) : "—"}</b>
                <span className="u5-sub">写入 {detailCount(stats.writes, stats.writeSamples)}</span>
              </div>
              <div>
                <small>输出</small>
                <b>{filteredSamples.length ? formatTokens(stats.tokensOut) : "—"}</b>
                <span className="u5-sub">推理 {detailCount(stats.reasoning, stats.reasoningSamples)}</span>
              </div>
              <div>
                <small>缓存命中率</small>
                <b>
                  {totalInput > 0 ? `${(cacheHitRatio * 100).toFixed(1)}%` : "—"}
                </b>
              </div>
            </div>

            <div className="u2 u2-single">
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
                          background: "var(--text-4)",
                          display: stats.tokensIn > 0 ? "block" : "none",
                        }}
                      />
                      <i
                        style={{
                          flex: stats.tokensCached,
                          background: "var(--primary)",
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
                    <i style={{ flex: 1, background: "var(--fill-1)" }} />
                  )}
                </div>
                <div className="uleg">
                  <span>
                    <i style={{ background: "var(--text-4)" }} />
                    未缓存输入 <b>{formatTokens(stats.tokensIn)}</b> (
                    {formatPct(stats.tokensIn / typeTotal)})
                  </span>
                  <span>
                    <i style={{ background: "var(--primary)" }} />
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

            </div>

            <div className="usec">明细</div>
            <div className="usage-table-wrap">
              <table className="utab">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>模型</th>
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
                      stats.totalTokens > 0 ? row.tokensTotal / stats.totalTokens : 0;
                      const barPct =
                        maxModelMetric > 0
                          ? Math.max(2, (row.tokensTotal / maxModelMetric) * 100)
                          : 0;
                      return (
                        <tr key={`${row.provider}-${row.model}`}>
                          <td>{idx + 1}</td>
                          <td>
                            <div className="um">
                              {row.provider !== "unknown" && (<ProviderLogo
                                provider={row.provider}
                                size={13}
                                label={providerNames[row.provider]}
                              />)}
                              <span>{row.model}</span>
                            </div>
                            {barPct > 0 && (
                              <span
                                className="uu"
                                style={{
                                  width: `${barPct}%`,
                                  background: usageProviderColors[row.provider],
                                }}
                              />
                            )}
                          </td>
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
                      <td colSpan={7}>{usageStatusText}</td>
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

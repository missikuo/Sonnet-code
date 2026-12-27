// Agent 分派的子代理在父会话里的呈现（对齐 T3 Code）：
// - 输入框上方的后台工作行（T3 ThreadActivityBanners）：「运行中 · 标题」+ 一行进展、计时、详情、停止；
//   等待审批的子代理另起一行「等你处理」（T3 userAction）；悬停看子代理卡（T3 SubagentTooltipContent）；
// - 子代理标签底部的只读条（T3 ProviderSubagentBar）：子代理由 Agent 驱动，没有输入框；
// - 右栏「子代理」标签的列表（T3 ThreadSubagentsPanel）：状态、标题、耗时 / 更新时间、一行进展，
//   没有手动创建入口，底部汇总各状态数量。
import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, Loader } from "../../components/visual";
import type { Task } from "../../ipc";
import { live, stateNames } from "../context";
import { threadTab } from "../../state/rightPanel";
import { durationMs } from "../../styles/tokens";
import { ChildApprovalCard, ChildGlyph, childResultLine, childTitle, pendingApproval } from "./ChildCards";
import type { WorkbenchProps } from "./types";
import { fmtDuration, formatDisplayTime, getElapsedSeconds, invokeStopTurn } from "./utils";

/** 子代理状态色调：运行 / 排队 = run，待审批 = warn，完成 = ok，失败 = bad，停止 = mute */
export function subagentTone(child: Task): "run" | "warn" | "ok" | "bad" | "mute" {
  if (child.state === "failed") return "bad";
  if (child.state === "done") return "ok";
  if (child.state === "ask") return "warn";
  if (child.state === "stop" || child.state === "draft") return "mute";
  return "run";
}

/** 运行中每秒走一次的时钟；没有在跑的子代理时不起定时器 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), durationMs.elapsedRefresh);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

const elapsedOf = (child: Task, now: number) => {
  const s = getElapsedSeconds(child, now);
  return s > 0 ? fmtDuration(s) : null;
};

/* ---------------- 悬停卡（T3 SubagentTooltipContent） ---------------- */

interface HoverState {
  child: Task;
  rect: DOMRect;
  side: "above" | "left";
}

/** 悬停 --delay-tooltip 后弹出；卡片挂在 body 上，避开输入框区域的裁切 */
function useSubagentHover(side: "above" | "left") {
  const [hover, setHover] = useState<HoverState | null>(null);
  const timer = useRef<number | null>(null);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const bind = (child: Task) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      const el = event.currentTarget;
      clear();
      timer.current = window.setTimeout(
        () => setHover({ child, rect: el.getBoundingClientRect(), side }),
        durationMs.tooltipHover,
      );
    },
    onMouseLeave: () => {
      clear();
      setHover(null);
    },
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.matches(":focus-visible")) return;
      setHover({ child, rect: event.currentTarget.getBoundingClientRect(), side });
    },
    onBlur: () => setHover(null),
  });
  return { hover, bind, hide: () => setHover(null) };
}

function SubagentHoverCard({ state, tasks, now }: { state: HoverState; tasks: Task[]; now: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // 卡片内容跟着快照走（悬停期间子代理可能推进了一步）
  const child = tasks.find((t) => t.id === state.child.id) ?? state.child;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const unit = parseFloat(style.getPropertyValue("--unit")) || 3;
    const inset = parseFloat(style.getPropertyValue("--viewport-inset")) || 4 * unit;
    const gap = parseFloat(style.getPropertyValue("--menu-offset")) || 2 * unit;
    const { rect } = state;
    let left: number;
    let top: number;
    if (state.side === "above") {
      left = rect.left;
      top = rect.top - gap - el.offsetHeight;
      if (top < inset) top = rect.bottom + gap;
    } else {
      left = rect.left - gap - el.offsetWidth;
      top = rect.top;
      if (left < inset) left = rect.right + gap;
    }
    left = Math.max(inset, Math.min(left, window.innerWidth - inset - el.offsetWidth));
    top = Math.max(inset, Math.min(top, window.innerHeight - inset - el.offsetHeight));
    setPos({ left, top });
  }, [state, child.state]);
  const tone = subagentTone(child);
  const elapsed = elapsedOf(child, now);
  const where = child.dir === "tree" ? child.branch || "独立工作树" : "当前目录";
  const preview = childResultLine(child);
  return createPortal(
    <div
      ref={ref}
      className="wb-subcard"
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      <b className="wb-subcard-t">{childTitle(child)}</b>
      <div className="wb-subcard-row">
        <Icon name="rel" size={12} />
        <span>{[child.model || "默认模型", child.effort].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="wb-subcard-row wb-subcard-st">
        <span className={`wb-subcard-state ${tone}`}>
          <ChildGlyph child={child} size={12} />
          {stateNames[child.state]}
        </span>
        {elapsed && <span className="wb-subcard-time">{elapsed}</span>}
      </div>
      <div className="wb-subcard-row">
        <Icon name={child.dir === "tree" ? "branch" : "folder"} size={12} />
        <span className="wb-subcard-mono">{where}</span>
      </div>
      {preview && (
        <div className="wb-subcard-row">
          <Icon name="cmd" size={12} />
          <span className="wb-subcard-prev">{preview}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}

/* ---------------- 输入框上方的后台工作行（T3 backgroundWorkNowItems） ---------------- */

/** 一行进展（T3 subagent.progress）：最新一步的工具与参数；没有步骤时写出状态 */
function progressLine(child: Task): string {
  if (child.state === "wait") return "排队中";
  const step = child.turns.at(-1)?.steps.at(-1);
  if (!step) return "正在执行";
  return [step.name, step.input].filter(Boolean).join(" ").replace(/\s+/gu, " ").trim();
}

/** 点击在右栏以标签打开；Ctrl / ⌘ 点击或中键在主区打开（T3 sideThreadOpenIntentOf） */
function openChild(wb: WorkbenchProps, child: Task, event: React.MouseEvent) {
  if (event.ctrlKey || event.metaKey) wb.openTask(child.id, "work");
  else wb.showInspector(threadTab(child.id));
}
const openChildAux = (wb: WorkbenchProps, child: Task) => (event: React.MouseEvent) => {
  if (event.button !== 1) return;
  event.preventDefault();
  wb.openTask(child.id, "work");
};

/** 一行后台工作：字形 + 标题 / 一行说明 + 右侧操作；「详情」在行内展开 */
function ActivityRow({
  kind,
  glyph,
  title,
  description,
  actions,
  details,
  open,
  hoverProps,
}: {
  kind: "user" | "background";
  hoverProps?: React.HTMLAttributes<HTMLDivElement> & { "data-child-id"?: string };
  glyph: ReactNode;
  title: ReactNode;
  description: ReactNode;
  actions: ReactNode;
  details: ReactNode;
  open: boolean;
}) {
  return (
    <div className={`wb-bgw-row is-${kind}`} data-row={kind} {...hoverProps}>
      <div className="wb-bgw-line">
        <span className="wb-bgw-g" aria-hidden="true">
          {glyph}
        </span>
        <span className="wb-bgw-text">
          <span className="wb-bgw-t">{title}</span>
          <span className="wb-bgw-d">{description}</span>
        </span>
        <span className="wb-bgw-acts">{actions}</span>
      </div>
      {open && (
        <div className="wb-bgw-details" role="region" aria-label={kind === "user" ? "等你处理" : "后台工作"}>
          {details}
        </div>
      )}
    </div>
  );
}

/**
 * 后台工作（T3 ThreadActivityBanners）：子代理在跑时出现在输入框上方，全部结束后消失，
 * 结果留在对话流的委派卡片里。等待审批的子代理单独一行「等你处理」（T3 userAction），
 * 「详情」展开后就地允许 / 拒绝，「打开审批」在右栏打开子代理标签。
 */
export function SubagentActivity({ wb, parent }: { wb: WorkbenchProps; parent: Task }) {
  const tasks = wb.workspace?.tasks ?? [];
  const agents = tasks.filter((t) => t.parent_id === parent.id && t.kind === "subagent");
  const running = agents.filter((t) => t.state === "run" || t.state === "wait");
  const waiting = agents.filter((t) => pendingApproval(t));
  const now = useNow(running.some((t) => t.state === "run"));
  const { hover, bind, hide } = useSubagentHover("above");
  const [openRow, setOpenRow] = useState<"user" | "background" | null>(null);
  const [stopping, setStopping] = useState(false);
  if (running.length === 0 && waiting.length === 0) return null;

  // 一个「停止」停下所有后台子代理，只放在一行上（T3：showStop 只给一行）
  const stoppable = running.length > 0 ? running : waiting;
  const stopAll = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await Promise.all(
        stoppable.map((child) => {
          const last = child.turns.at(-1);
          return last ? invokeStopTurn(wb, child.id, last.id) : undefined;
        }),
      );
    } catch (error) {
      wb.reportError(error);
    } finally {
      setStopping(false);
    }
  };
  const stopButton = (
    <TButton variant="ghost" size="compact" data-layout="sonnet" type="button" className="wb-bgw-btn" disabled={stopping} onClick={() => void stopAll()}>
      {stopping ? "正在停止…" : "停止"}
    </TButton>
  );
  const toggle = (row: "user" | "background") => (
    <TButton variant="ghost" size="compact" data-layout="sonnet"
      type="button"
      className="wb-bgw-btn"
      aria-expanded={openRow === row}
      onClick={() => setOpenRow((cur) => (cur === row ? null : row))}
    >
      {openRow === row ? "收起" : "详情"}
    </TButton>
  );

  let userRow: ReactNode = null;
  if (waiting.length > 0) {
    const first = waiting[0];
    userRow = (
      <ActivityRow
        kind="user"
        open={openRow === "user"}
        glyph={<Icon name="shield" size={14} />}
        title="等你处理"
        description={waiting.map((child, index) => (
          <span key={child.id} className="wb-bgw-name">
            {index > 0 && "、"}
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              className="wb-bgw-link"
              data-child-id={child.id}
              onClick={(event) => openChild(wb, child, event)}
              onAuxClick={openChildAux(wb, child)}
            >
              {childTitle(child)}
            </TButton>
          </span>
        ))}
        actions={
          <>
            {toggle("user")}
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              className="wb-bgw-btn info"
              onClick={(event) => openChild(wb, first, event)}
              onAuxClick={openChildAux(wb, first)}
            >
              打开审批
            </TButton>
            {running.length === 0 && stopButton}
          </>
        }
        details={waiting.map((child) => {
          const pending = pendingApproval(child);
          return pending ? (
            <ChildApprovalCard key={pending.request.id} wb={wb} child={child} {...pending} />
          ) : null;
        })}
      />
    );
  }

  let backgroundRow: ReactNode = null;
  if (running.length > 0) {
    const only = running.length === 1 ? running[0] : null;
    const newest = [...running].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
    const seconds = Math.max(...running.map((t) => getElapsedSeconds(t, now)));
    const allQueued = running.every((t) => t.state === "wait");
    backgroundRow = (
      <ActivityRow
        kind="background"
        open={openRow === "background"}
        // 只有一个子代理时整行悬停出卡片（T3 SubagentTooltipContent）
        hoverProps={only ? { "data-child-id": only.id, ...bind(only) } : undefined}
        glyph={<Loader kind={allQueued ? "waiting" : "delegating"} size={14} />}
        title={
          only ? (
            <>
              {only.state === "wait" ? "排队中" : "运行中"} · <b>{childTitle(only)}</b>
            </>
          ) : (
            `${running.length} 个子代理运行中`
          )
        }
        description={only ? progressLine(only) : `${childTitle(newest)}：${progressLine(newest)}`}
        actions={
          <>
            {seconds > 0 && <span className="wb-bgw-time">{fmtDuration(seconds)}</span>}
            {toggle("background")}
            {stopButton}
          </>
        }
        details={
          <div className="wb-bgw-list" role="list" aria-label="子代理">
            {running.map((child) => {
              const elapsed = elapsedOf(child, now);
              return (
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  key={child.id}
                  type="button"
                  role="listitem"
                  className="wb-bgw-item"
                  data-child-id={child.id}
                  data-tip-off=""
                  aria-label={`${childTitle(child)}，${stateNames[child.state]}，在右栏打开`}
                  onClick={(event) => {
                    hide();
                    openChild(wb, child, event);
                  }}
                  onAuxClick={openChildAux(wb, child)}
                  {...bind(child)}
                >
                  <span className="wb-bgw-item-g">
                    <ChildGlyph child={child} size={12} />
                  </span>
                  <span className="wb-bgw-item-t">{childTitle(child)}</span>
                  <span className="wb-bgw-item-p">{progressLine(child)}</span>
                  <span className="wb-bgw-item-s">
                    {stateNames[child.state]}
                    {elapsed && <span className="wb-bgw-time"> · {elapsed}</span>}
                  </span>
                </TButton>
              );
            })}
          </div>
        }
      />
    );
  }

  return (
    <div className="wb-activity" role="region" aria-label="后台工作">
      {userRow}
      {backgroundRow}
      {hover && <SubagentHoverCard state={hover} tasks={tasks} now={now} />}
    </div>
  );
}

/* ---------------- 子代理标签底部的只读条（T3 ProviderSubagentBar） ---------------- */

/** 子代理由 Agent 驱动，标签里没有输入框：模型 · 状态 · 耗时，「独立运行」+「打开父会话」 */
export function SubagentReadOnlyBar({ wb, child }: { wb: WorkbenchProps; child: Task }) {
  const active = live(child);
  const now = useNow(child.state === "run");
  const [stopping, setStopping] = useState(false);
  const last = child.turns.at(-1);
  const elapsed = elapsedOf(child, now);
  const stop = async () => {
    if (!last || stopping) return;
    setStopping(true);
    try {
      await invokeStopTurn(wb, child.id, last.id);
    } catch (error) {
      wb.reportError(error);
    } finally {
      setStopping(false);
    }
  };
  return (
    <div className="wb-robar" role="group" aria-label="子代理状态">
      <span className="wb-robar-lead">
        <Icon name="rel" size={14} />
        <b title={child.model || undefined}>{child.model ? child.model.split("/").at(-1) : "默认模型"}</b>
        {child.effort && <span className="wb-robar-mute">{child.effort}</span>}
      </span>
      <span className={`wb-robar-status ${subagentTone(child)}`} role="status">
        {stateNames[child.state]}
        {elapsed && ` · ${elapsed}`}
      </span>
      <span className="sp" />
      <span className="wb-robar-mute wb-robar-own">独立运行</span>
      {active && last && (
        <TButton
          type="button"
          variant="ghost" size="compact" className="wb-robar-btn wb-robar-stop"
          aria-label="停止子代理"
          data-tip="停止"
          disabled={stopping}
          onClick={() => void stop()}
        >
          <Icon name="stop" size={14} />
          <span>{stopping ? "正在停止…" : "停止"}</span>
        </TButton>
      )}
      {child.parent_id && (
        <TButton
          type="button"
          variant="ghost" size="compact" className="wb-robar-btn"
          onClick={() => wb.openTask(child.parent_id as string, "work")}
        >
          <Icon name="rel" size={14} />
          <span>打开父会话</span>
        </TButton>
      )}
    </div>
  );
}

/* ---------------- 右栏「子代理」列表 ---------------- */

/** T3 summarizeSubagentStatuses：「2 个运行中、1 个已完成 · 共 3 个」 */
function summarize(items: Task[]): string {
  const counts = new Map<string, number>();
  for (const t of items) counts.set(stateNames[t.state], (counts.get(stateNames[t.state]) ?? 0) + 1);
  const parts = [...counts].map(([label, n]) => `${n} 个${label}`);
  return `${parts.join("、")} · 共 ${items.length} 个`;
}

export function SubagentPanelList({
  wb,
  items,
  openIds,
}: {
  wb: WorkbenchProps;
  items: Task[];
  openIds: ReadonlySet<string>;
}) {
  const now = useNow(items.some((t) => t.state === "run"));
  const { hover, bind, hide } = useSubagentHover("left");
  const [stopping, setStopping] = useState<string | null>(null);
  if (items.length === 0) {
    return (
      <div className="wb-subempty">
        <Icon name="rel" size={18} />
        <b>还没有子代理</b>
        <span>Agent 需要拆分任务时会自己分派子代理，它们会出现在这里。</span>
      </div>
    );
  }
  // 进行中的在前，其余按更新时间倒序（T3 overview rows：活跃优先）
  const rows = [...items].sort(
    (a, b) => Number(live(b)) - Number(live(a)) || Date.parse(b.updated_at) - Date.parse(a.updated_at),
  );
  const stop = async (child: Task) => {
    const last = child.turns.at(-1);
    if (!last || stopping) return;
    setStopping(child.id);
    try {
      await invokeStopTurn(wb, child.id, last.id);
    } catch (error) {
      wb.reportError(error);
    } finally {
      setStopping(null);
    }
  };
  return (
    <div className="wb-sublist">
      <div className="wb-sublist-rows" role="list" aria-label="子代理">
        {rows.map((child) => {
          const tone = subagentTone(child);
          const active = live(child);
          const elapsed = elapsedOf(child, now);
          const showLabel = active || tone === "bad" || !elapsed;
          const trailing: ReactNode = (
            <span className={`wb-subrow-trail ${tone}`}>
              {showLabel && <span>{stateNames[child.state]}</span>}
              {showLabel && elapsed && <span aria-hidden="true">·</span>}
              {elapsed && <span className="wb-subrow-time">{elapsed}</span>}
            </span>
          );
          return (
            <div key={child.id} role="listitem" className="wb-subrow" data-child-id={child.id}>
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                type="button"
                className="wb-subrow-hit"
                data-tip-off=""
                onClick={(event) => {
                  hide();
                  if (event.ctrlKey || event.metaKey) wb.openTask(child.id, "work");
                  else wb.showInspector(threadTab(child.id));
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) wb.openTask(child.id, "work");
                }}
                {...bind(child)}
              >
                <span className="wb-subrow-g">
                  <ChildGlyph child={child} size={16} />
                </span>
                <span className="wb-subrow-body">
                  <span className="wb-subrow-l1">
                    <b>{childTitle(child)}</b>
                    {openIds.has(child.id) && <span className="wb-subrow-open">已打开</span>}
                    {pendingApproval(child) && <span className="ptab-badge" aria-label="待审批" role="status" />}
                    {trailing}
                  </span>
                  <span className="wb-subrow-l2">
                    <span className={`wb-subrow-prev ${tone === "bad" ? "bad" : ""}`}>{childResultLine(child)}</span>
                    {!active && <span className="wb-subrow-at">{formatDisplayTime(child.updated_at)}</span>}
                  </span>
                </span>
              </TButton>
              <span className="wb-subrow-acts">
                {active && (
                  <TButton
                    type="button"
                    variant="ghost" size="icon-compact"
                    aria-label="停止子代理"
                    data-tip="停止"
                    disabled={stopping !== null}
                    onClick={() => void stop(child)}
                  >
                    <Icon name="stop" size={14} />
                  </TButton>
                )}
                <TButton
                  type="button"
                  variant="ghost" size="icon-compact"
                  aria-label="在主区打开"
                  data-tip="在主区打开"
                  onClick={() => wb.openTask(child.id, "work")}
                >
                  <Icon name="external" size={14} />
                </TButton>
              </span>
            </div>
          );
        })}
      </div>
      <footer className="wb-sublist-foot">{summarize(items)}</footer>
      {hover && <SubagentHoverCard state={hover} tasks={wb.workspace?.tasks ?? items} now={now} />}
    </div>
  );
}

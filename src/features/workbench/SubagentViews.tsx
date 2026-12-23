// Agent 分派的子代理在父会话里的呈现（对齐 T3 Code）：
// - 输入框上方的子代理条（T3 ThreadActivityBanners 的「后台工作」行）：只在有子代理在跑时出现，
//   每个子代理一枚胶囊，悬停看最新一步 / 结果（T3 SubagentTooltipContent），点击在右栏以标签打开；
// - 右栏「子代理」标签的列表（T3 ThreadSubagentsPanel）：状态、标题、耗时 / 更新时间、一行进展，
//   没有手动创建入口，底部汇总各状态数量。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, Loader } from "../../components/visual";
import type { Task } from "../../ipc";
import { live, stateNames } from "../context";
import { threadTab } from "../../state/rightPanel";
import { durationMs } from "../../styles/tokens";
import { ChildGlyph, childResultLine, childTitle, pendingApproval } from "./ChildCards";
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

/* ---------------- 输入框上方的子代理条 ---------------- */

/** 父会话这一轮的子代理：锚在最后一轮的 + 任何还在跑的 */
export function currentTurnSubagents(parent: Task, tasks: Task[]): Task[] {
  const lastTurnId = parent.turns.at(-1)?.id;
  return tasks.filter(
    (t) =>
      t.parent_id === parent.id &&
      t.kind === "subagent" &&
      ((lastTurnId && t.parent_turn_id === lastTurnId) || live(t)),
  );
}

/**
 * 子代理条：只要还有子代理在运行或排队就显示；同一轮已结束的子代理留在条里作为对照。
 * 全部结束后条消失，结果留在对话流的委派卡片里（T3：后台工作行只管进行中的工作）。
 * 待审批的子代理在上方审批卡里处理，这里只标出状态。
 */
export function SubagentBar({ wb, parent }: { wb: WorkbenchProps; parent: Task }) {
  const tasks = wb.workspace?.tasks ?? [];
  const agents = currentTurnSubagents(parent, tasks);
  const running = agents.filter((t) => t.state === "run" || t.state === "wait");
  const now = useNow(running.length > 0);
  const { hover, bind, hide } = useSubagentHover("above");
  if (running.length === 0) return null;
  const only = agents.length === 1 ? agents[0] : null;
  const latest = running
    .map((t) => ({ t, step: t.turns.at(-1)?.steps.at(-1) }))
    .filter((x) => x.step)
    .at(-1);
  const startedMs = Math.min(
    ...running.map((t) => (t.started_at ? Date.parse(t.started_at) : now)).filter((n) => !Number.isNaN(n)),
  );
  const elapsed = Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : 0;
  const title = only
    ? `子代理运行中 · ${childTitle(only)}`
    : `${agents.length} 个子代理 · ${running.length} 个运行中`;
  const detail = latest?.step
    ? `${only ? "" : `${childTitle(latest.t)}：`}${latest.step.name}${latest.step.input ? ` ${latest.step.input}` : ""}`
    : "";
  const open = (child: Task, event: React.MouseEvent) => {
    hide();
    if (event.ctrlKey || event.metaKey) wb.openTask(child.id, "work");
    else wb.showInspector(threadTab(child.id));
  };
  return (
    <div className="wb-subbar" role="region" aria-label="子代理">
      <div className="wb-subbar-head">
        <Loader kind="delegating" size={14} />
        <span className="wb-subbar-title">{title}</span>
        {detail && <span className="wb-subbar-detail">{detail}</span>}
        <span className="sp" />
        {elapsed > 0 && <span className="wb-subbar-time">{fmtDuration(elapsed)}</span>}
        <button type="button" className="wb-subbar-all" onClick={() => wb.showInspector("subagents")}>
          全部
        </button>
      </div>
      {!only && (
        <div className="wb-subbar-chips" role="list">
          {agents.map((child) => (
            <button
              key={child.id}
              type="button"
              role="listitem"
              className={`wb-subchip ${subagentTone(child)}`}
              data-child-id={child.id}
              aria-label={`${childTitle(child)}，${stateNames[child.state]}，在右栏打开`}
              data-tip-off=""
              onClick={(event) => open(child, event)}
              onAuxClick={(event) => {
                if (event.button === 1) wb.openTask(child.id, "work");
              }}
              {...bind(child)}
            >
              <ChildGlyph child={child} size={12} />
              <span className="wb-subchip-t">{childTitle(child)}</span>
              {pendingApproval(child) && <span className="ptab-badge" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      {only && (
        <button
          type="button"
          className="wb-subbar-hit"
          aria-label={`${childTitle(only)}，在右栏打开`}
          data-child-id={only.id}
          data-tip-off=""
          onClick={(event) => open(only, event)}
          {...bind(only)}
        />
      )}
      {hover && <SubagentHoverCard state={hover} tasks={tasks} now={now} />}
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
              <button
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
              </button>
              <span className="wb-subrow-acts">
                {active && (
                  <button
                    type="button"
                    className="ib"
                    aria-label="停止子代理"
                    data-tip="停止"
                    disabled={stopping !== null}
                    onClick={() => void stop(child)}
                  >
                    <Icon name="stop" size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="ib"
                  aria-label="在主区打开"
                  data-tip="在主区打开"
                  onClick={() => wb.openTask(child.id, "work")}
                >
                  <Icon name="external" size={14} />
                </button>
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

import { useEffect, useState } from "react";
import { LOADER_META, Loader, stepAnimKind, useDocumentVisible } from "../../components/visual";
import type { Task } from "../../ipc";
import { taskRequestKind } from "../context";
import { durationMs } from "../../styles/tokens";

/** 0.1s 精度的计时：< 60s 显示 3.5s，否则 1:05.3 */
export function fmtTenths(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(1).padStart(4, "0");
  return `${m}:${rest}`;
}

/** 运行中每 100ms 刷新一次；只在本组件内重渲染，避免整条对话流跟着刷新。 */
function useTenthsClock(task: Task): number {
  const visible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  const ticking = task.state === "run" || task.state === "ask";
  useEffect(() => {
    if (!ticking || !visible) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), durationMs.runTimerTick);
    return () => window.clearInterval(id);
  }, [ticking, visible, task.id]);
  if (task.started_at) {
    const started = Date.parse(task.started_at);
    if (!Number.isNaN(started)) {
      return Math.max(task.elapsed, (now - started) / 1000);
    }
  }
  return task.elapsed;
}

/**
 * 输入框正上方的运行状态条：
 * - run：墨点 Loader（kind 由 stepAnimKind 推断）+ 扫光状态词 + 当前步骤 + 等宽计时
 * - ask / wait：主色 6px 呼吸点 + 「等你回应」/「排队中」
 */
export function RunStrip({ task }: { task: Task }) {
  const seconds = useTenthsClock(task);
  const lastTurn = task.turns[task.turns.length - 1];
  const kind = stepAnimKind(task.state, task.title, lastTurn);
  const lastStep = lastTurn?.steps[lastTurn.steps.length - 1];
  const asking = task.state === "ask";
  const waiting = task.state === "wait";
  const requestKind = taskRequestKind(task);
  const label = asking
    ? requestKind === "question"
      ? "等你回答"
      : requestKind === "permit"
        ? "等你授权"
        : "等你回应"
    : waiting
      ? "等待目录"
      : `${LOADER_META[kind].label}…`;
  const detail =
    task.state === "run" && lastStep
      ? `${lastStep.name}${lastStep.input ? ` · ${lastStep.input}` : ""}`
      : "";

  return (
    <div
      className={`wb-runstrip ${asking || waiting ? "is-wait" : "is-run"}`}
      role="status"
      aria-live="polite"
    >
      {asking || waiting ? (
        <span className="wb-pulse-dot" aria-hidden="true" />
      ) : (
        <Loader kind={kind} size={14} />
      )}
      <span className={`wb-rs-label ${asking || waiting ? "" : "wb-shiny"}`.trim()}>
        {label}
      </span>
      {detail && <span className="wb-rs-detail">{detail}</span>}
      <span className="wb-rs-sp" />
      {!waiting && <span className="wb-rs-time">{fmtTenths(seconds)}</span>}
    </div>
  );
}

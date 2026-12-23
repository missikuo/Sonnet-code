import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { desktop, type TurnFeedback } from "../../ipc";

/**
 * 助手回复的本地赞 / 踩：按会话从后端读取一次并缓存，点击后写回本机会话库。
 * 浏览器预览（非 Tauri）没有后端，不提供该功能。
 */
type FeedbackMap = Readonly<Partial<Record<string, TurnFeedback>>>;

const EMPTY: FeedbackMap = Object.freeze({});
let byTask: Readonly<Record<string, FeedbackMap>> = {};
const loading = new Set<string>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function publish(taskId: string, map: FeedbackMap) {
  byTask = { ...byTask, [taskId]: map };
  listeners.forEach((listener) => listener());
}

export const feedbackAvailable = () => isTauri();

/** 每个会话的读取代次：缓存被清除或修剪后，晚到的旧结果不再覆盖。 */
const generation = new Map<string, number>();

function load(taskId: string, force = false) {
  if (!feedbackAvailable() || loading.has(taskId)) return;
  if (!force && byTask[taskId]) return;
  loading.add(taskId);
  const gen = generation.get(taskId) ?? 0;
  desktop
    .turnFeedback(taskId)
    .then((map) => {
      if ((generation.get(taskId) ?? 0) === gen) publish(taskId, map);
    })
    .catch((error: unknown) => console.error("读取回复评价失败", error))
    .finally(() => loading.delete(taskId));
}

export function useTurnFeedback(taskId: string): FeedbackMap {
  useEffect(() => load(taskId), [taskId]);
  return useSyncExternalStore(subscribe, () => byTask[taskId] ?? EMPTY);
}

function bump(taskId: string) {
  generation.set(taskId, (generation.get(taskId) ?? 0) + 1);
  loading.delete(taskId);
}

/**
 * 回滚之后调用：后端已在同一事务里删除被回滚轮次的评价，这里先按回滚后仍存在的轮次
 * 立即修剪缓存，再向后端重读一次以对齐（回滚后的会话可能只带最近一页轮次，重读兜底）。
 */
export function pruneTurnFeedback(
  taskId: string,
  remainingTurnIds: Iterable<string>,
) {
  const before = byTask[taskId];
  bump(taskId);
  if (before) {
    const keep = new Set(remainingTurnIds);
    const next: Partial<Record<string, TurnFeedback>> = {};
    for (const [turnId, value] of Object.entries(before)) {
      if (keep.has(turnId) && value) next[turnId] = value;
    }
    publish(taskId, next);
  }
  load(taskId, true);
}

/** 会话被删除时丢弃其缓存；评价已在后端当场删除，撤销删除后也不会恢复。 */
export function forgetTurnFeedback(taskId: string) {
  bump(taskId);
  if (!(taskId in byTask)) return;
  const next = { ...byTask };
  delete next[taskId];
  byTask = next;
  listeners.forEach((listener) => listener());
}

/** 写入评价；再次点击同一评价即取消。写入失败时恢复原值并抛出。 */
export async function setTurnFeedback(
  taskId: string,
  turnId: string,
  value: TurnFeedback | null,
): Promise<void> {
  const before = byTask[taskId] ?? EMPTY;
  const next: Partial<Record<string, TurnFeedback>> = { ...before };
  if (value) next[turnId] = value;
  else delete next[turnId];
  publish(taskId, next);
  try {
    await desktop.setTurnFeedback(taskId, turnId, value);
  } catch (error) {
    publish(taskId, before);
    throw error;
  }
}

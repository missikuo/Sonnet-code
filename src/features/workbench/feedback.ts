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

function load(taskId: string) {
  if (!feedbackAvailable() || loading.has(taskId) || byTask[taskId]) return;
  loading.add(taskId);
  desktop
    .turnFeedback(taskId)
    .then((map) => publish(taskId, map))
    .catch((error: unknown) => console.error("读取回复评价失败", error))
    .finally(() => loading.delete(taskId));
}

export function useTurnFeedback(taskId: string): FeedbackMap {
  useEffect(() => load(taskId), [taskId]);
  return useSyncExternalStore(subscribe, () => byTask[taskId] ?? EMPTY);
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

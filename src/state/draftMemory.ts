import { useSyncExternalStore } from "react";

export interface DraftCaret {
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
  scrollTop: number;
}

const carets = new Map<string, DraftCaret>();
let originTaskId: string | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const draftMemory = {
  saveCaret(taskId: string, caret: DraftCaret) {
    carets.set(taskId, caret);
  },

  getCaret(taskId: string): DraftCaret | undefined {
    return carets.get(taskId);
  },

  markOrigin(taskId: string) {
    if (originTaskId === taskId) return;
    originTaskId = taskId;
    emit();
  },

  clearTask(taskId: string) {
    carets.delete(taskId);
    if (originTaskId === taskId) {
      originTaskId = null;
      emit();
    }
  },

  getOrigin(): string | null {
    return originTaskId;
  },

  /** Tests and session resets only. */
  reset() {
    carets.clear();
    if (originTaskId !== null) {
      originTaskId = null;
      emit();
    }
  },
};

export const useDraftOriginTaskId = (): string | null =>
  useSyncExternalStore(subscribe, draftMemory.getOrigin, draftMemory.getOrigin);

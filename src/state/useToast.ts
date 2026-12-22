import { useCallback, useEffect, useRef, useState } from "react";
import type { ToastState } from "../components/ui";
import { durationMs } from "../styles/tokens";

/**
 * 底部提示条：普通提示自动消失；带「撤销」的提示时间更长，
 * 期间到来的普通提示排队等它结束，悬停时暂停计时。
 */
export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const undoRef = useRef<(() => Promise<unknown> | void) | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const toastMetaRef = useRef<{
    startedAt: number;
    remaining: number;
    paused: boolean;
    queued: { message: string; undo?: () => Promise<unknown> | void } | null;
  }>({ startedAt: 0, remaining: 0, paused: false, queued: null });

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = undefined;
    }
  }, []);

  const showToastInternal = useCallback(
    (message: string, undo?: () => Promise<unknown> | void) => {
      clearToastTimer();
      const duration = undo ? durationMs.undo : durationMs.toast;
      undoRef.current = undo ?? null;
      toastMetaRef.current.startedAt = Date.now();
      toastMetaRef.current.remaining = duration;
      toastMetaRef.current.paused = false;
      setToast({ message, hasUndo: Boolean(undo) });
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = undefined;
        undoRef.current = null;
        const next = toastMetaRef.current.queued;
        toastMetaRef.current.queued = null;
        if (next) {
          showToastInternal(next.message, next.undo);
        } else {
          setToast(null);
        }
      }, duration);
    },
    [clearToastTimer],
  );

  const notify = useCallback(
    (
      message: string,
      undo?: () => Promise<unknown> | void,
      options?: { force?: boolean },
    ) => {
      // Protect an active Undo toast from being overwritten by routine status messages
      if (!undo && !options?.force && undoRef.current) {
        toastMetaRef.current.queued = { message, undo };
        return;
      }
      toastMetaRef.current.queued = null;
      showToastInternal(message, undo);
    },
    [showToastInternal],
  );

  const dismissToast = useCallback(() => {
    clearToastTimer();
    undoRef.current = null;
    const next = toastMetaRef.current.queued;
    toastMetaRef.current.queued = null;
    if (next) {
      showToastInternal(next.message, next.undo);
    } else {
      setToast(null);
    }
  }, [clearToastTimer, showToastInternal]);

  const setToastPaused = useCallback(
    (paused: boolean) => {
      const meta = toastMetaRef.current;
      if (!toast || meta.paused === paused) return;
      meta.paused = paused;
      if (paused) {
        const elapsed = Date.now() - meta.startedAt;
        meta.remaining = Math.max(
          durationMs.toastResumeMin,
          meta.remaining - elapsed,
        );
        clearToastTimer();
      } else {
        meta.startedAt = Date.now();
        toastTimerRef.current = window.setTimeout(() => {
          toastTimerRef.current = undefined;
          undoRef.current = null;
          const next = toastMetaRef.current.queued;
          toastMetaRef.current.queued = null;
          if (next) {
            showToastInternal(next.message, next.undo);
          } else {
            setToast(null);
          }
        }, meta.remaining);
      }
    },
    [clearToastTimer, showToastInternal, toast],
  );

  useEffect(() => {
    return () => {
      clearToastTimer();
    };
  }, [clearToastTimer]);

  const triggerUndo = useCallback(() => {
    const fn = undoRef.current;
    if (!fn) return;
    undoRef.current = null;
    toastMetaRef.current.queued = null;
    clearToastTimer();
    setToast(null);
    void Promise.resolve(fn()).catch((err: unknown) =>
      notify(`撤销失败：${String(err)}`, undefined, { force: true }),
    );
  }, [clearToastTimer, notify]);

  return { toast, notify, dismissToast, setToastPaused, triggerUndo, undoRef };
}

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
    sticky: boolean;
  }>({ startedAt: 0, remaining: 0, paused: false, queued: null, sticky: false });

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== undefined) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = undefined;
    }
  }, []);

  const showToastInternal = useCallback(
    (message: string, undo?: () => Promise<unknown> | void, tone: "info" | "error" = "info") => {
      clearToastTimer();
      const duration = undo ? durationMs.undo : durationMs.toast;
      undoRef.current = undo ?? null;
      toastMetaRef.current.startedAt = Date.now();
      toastMetaRef.current.remaining = duration;
      toastMetaRef.current.paused = false;
      toastMetaRef.current.sticky = tone === "error";
      setToast({ message, hasUndo: Boolean(undo), tone });
      // 出错提示不自动消失：用户关掉或被下一条提示替换
      if (tone === "error") return;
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
      options?: { force?: boolean; tone?: "info" | "error" },
    ) => {
      // Protect an active Undo toast from being overwritten by routine status messages
      if (!undo && !options?.force && undoRef.current) {
        toastMetaRef.current.queued = { message, undo };
        return;
      }
      toastMetaRef.current.queued = null;
      showToastInternal(message, undo, options?.tone);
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
      if (!toast || meta.sticky || meta.paused === paused) return;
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
      notify(`撤销失败：${String(err)}`, undefined, { force: true, tone: "error" }),
    );
  }, [clearToastTimer, notify]);

  return { toast, notify, dismissToast, setToastPaused, triggerUndo, undoRef };
}

import { spring as curve } from "motion/react";
import type { CSSProperties, ReactNode } from "react";
import { spring } from "./springs";

const { duration, bounce, exit } = spring.slow;

/** The largest spring, written out for CSS: the stack moves on the same curve as a dialog. */
export const toastTiming = {
  "--toast-enter": String(curve({ keyframes: [0, 1], duration: duration * 1000, bounce })),
  "--toast-exit": `${exit.duration}s`,
} as CSSProperties;

export interface ToastOptions {
  description?: ReactNode;
  type?: "success" | "error" | "loading";
  /** One button. Pressing it also closes the toast. */
  action?: { label: string; onClick: () => void };
  /** How long it stays, in ms. Infinity keeps it until it is dismissed, as loading does. Default 5000. */
  duration?: number;
  /** A toast that is still showing under this id changes in place. */
  id?: string;
}

export interface ToastItem extends ToastOptions {
  id: string;
  title: ReactNode;
  duration: number;
}

type Text<T> = ReactNode | ((value: T) => ReactNode);
const say = <T,>(text: Text<T>, value: T) => (typeof text === "function" ? text(value) : text);

/** The toast() function. The Toaster brings the queue that shows the items. */
export function createToast(show: (item: ToastItem) => void, dismiss: (id?: string) => void) {
  let count = 0;
  function toast(title: ReactNode, { id = `toast-${++count}`, type, duration = type === "loading" ? Infinity : 5000, action, ...rest }: ToastOptions = {}) {
    const close = action && { ...action, onClick: () => (action.onClick(), dismiss(id)) };
    show({ ...rest, id, title, type, duration, action: close });
    return id;
  }
  /** One toast from start to finish: it loads, then says how the work ended. */
  function promise<T>(work: Promise<T>, texts: { loading: ReactNode; success: Text<T>; error: Text<unknown> }) {
    const id = toast(texts.loading, { type: "loading" });
    work.then(
      (value) => toast(say(texts.success, value), { id, type: "success" }),
      (error: unknown) => toast(say(texts.error, error), { id, type: "error" }),
    );
    return id;
  }
  return Object.assign(toast, { promise, dismiss });
}

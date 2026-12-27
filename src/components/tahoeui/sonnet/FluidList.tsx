/**
 * Tahoe UI 实验：给 Sonnet 的列表（侧栏会话、收件箱、笔记、自动化……）套上 Tahoe 的滑动悬停高亮。
 * Tahoe 的 useFluidHover 要求每一行按序号登记；Sonnet 的行嵌在各自的结构里（会话树、分组），
 * 所以这里按 DOM 顺序找出带 data-fluid-row 的元素自动登记，行增减时重新登记。
 */
import { forwardRef, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { useFluidHover } from "../hooks/use-fluid-hover";
import { FluidHoverHighlight } from "../ui/fluid-hover-highlight";
import { cn } from "../lib/utils";

export const FluidList = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { children: ReactNode; rowSelector?: string }>(function FluidList(
  { children, className, rowSelector = "[data-fluid-row]", ...props },
  forwarded,
) {
  const ref = useRef<HTMLDivElement | null>(null);
  const hover = useFluidHover(ref, { followScroll: true, gapClick: false });
  const [version, setVersion] = useState(0);
  const { registerItem } = hover;

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const rows = [...root.querySelectorAll<HTMLElement>(rowSelector)];
    rows.forEach((row, index) => registerItem(index, row));
    return () => rows.forEach((_, index) => registerItem(index, null));
  }, [registerItem, rowSelector, version, children]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const observer = new MutationObserver(() => setVersion((v) => v + 1));
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={(el) => {
        ref.current = el;
        if (typeof forwarded === "function") forwarded(el);
        else if (forwarded) forwarded.current = el;
      }}
      data-fluid-list=""
      className={cn("relative isolate", className)}
      onMouseMove={hover.handlers.onMouseMove}
      onMouseEnter={hover.handlers.onMouseEnter}
      onMouseLeave={hover.handlers.onMouseLeave}
      {...props}
    >
      <FluidHoverHighlight hover={hover} className="-z-10 rounded-lg bg-hover" />
      {children}
    </div>
  );
});

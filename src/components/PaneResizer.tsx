// 面板边缘的拖拽手柄：指针拖动 / 方向键调整宽度，双击恢复默认。
// 拖动中只在 rAF 里改 <html> 上的 CSS 变量，不触发 React 重渲染；松手时再落盘。
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import {
  PANE_SPECS,
  applyPaneWidth,
  clampPaneWidth,
  readPaneWidths,
  writePaneWidth,
  type PaneId,
} from "../state/paneWidths";

const KEY_STEP = 12;

interface PaneResizerProps {
  pane: PaneId;
  /** 手柄在面板的哪一侧：侧边栏在右缘（向右拖变宽），任务监控在左缘（向左拖变宽）。 */
  edge: "right" | "left";
  label: string;
  controls?: string;
}

export function PaneResizer({ pane, edge, label, controls }: PaneResizerProps) {
  const spec = PANE_SPECS[pane];
  const [width, setWidth] = useState(() => readPaneWidths()[pane]);
  const widthRef = useRef(width);
  const handle = useRef<HTMLDivElement>(null);
  const [maximum, setMaximum] = useState(spec.max);
  const frame = useRef(0);
  const drag = useRef<{
    startX: number;
    startW: number;
    pointerId: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const schedule = useCallback(
    (next: number) => {
      widthRef.current = Math.min(maximum, clampPaneWidth(pane, next));
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        applyPaneWidth(pane, widthRef.current);
      });
    },
    [pane, maximum],
  );

  const commit = useCallback(
    (next: number) => {
      const px = clampPaneWidth(pane, next);
      widthRef.current = px;
      applyPaneWidth(pane, px);
      writePaneWidth(pane, px);
      setWidth(px);
    },
    [pane],
  );

  useEffect(() => {
    applyPaneWidth(pane, widthRef.current);
    const app = handle.current?.parentElement;
    if (!app) return;
    const measure = () => {
      const limit = parseFloat(
        getComputedStyle(app).getPropertyValue(`--${pane}-limit`),
      );
      setMaximum(
        Number.isFinite(limit) ? clampPaneWidth(pane, limit) : spec.max,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(app);
    const main = app.querySelector(".mainc");
    if (main) observer.observe(main);
    const inspector = app.querySelector("#insp");
    if (inspector) observer.observe(inspector);
    measure();
    return () => {
      observer.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      if (drag.current)
        document.documentElement.classList.remove("pane-resizing");
    };
  }, [pane, spec.max]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      startX: event.clientX,
      startW: Math.min(widthRef.current, maximum),
      pointerId: event.pointerId,
    };
    document.documentElement.classList.add("pane-resizing");
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId) return;
    const dx = event.clientX - d.startX;
    schedule(d.startW + (edge === "right" ? dx : -dx));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    document.documentElement.classList.remove("pane-resizing");
    setDragging(false);
    commit(widthRef.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 「变宽」方向：侧边栏是 →，任务监控是 ←。
    const grow = edge === "right" ? "ArrowRight" : "ArrowLeft";
    const shrink = edge === "right" ? "ArrowLeft" : "ArrowRight";
    let next: number | null = null;
    const current = Math.min(widthRef.current, maximum);
    if (event.key === grow) next = Math.min(maximum, current + KEY_STEP);
    else if (event.key === shrink) next = current - KEY_STEP;
    else if (event.key === "Home") next = spec.min;
    else if (event.key === "End") next = maximum;
    else if (event.key === "Enter") next = spec.def;
    if (next === null) return;
    event.preventDefault();
    commit(next);
  };

  return (
    <div
      ref={handle}
      className={`pane-resizer ${edge} pane-${pane} ${dragging ? "drag" : ""}`.trim()}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={spec.min}
      aria-valuemax={maximum}
      aria-valuenow={Math.min(width, maximum)}
      tabIndex={0}
      data-tip={`${label} · 双击恢复 ${spec.def}px`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={() => commit(spec.def)}
      onKeyDown={onKeyDown}
    />
  );
}

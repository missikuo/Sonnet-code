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

const KEY_STEP = 8;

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
  const frame = useRef(0);
  const drag = useRef<{
    startX: number;
    startW: number;
    pointerId: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const schedule = useCallback(
    (next: number) => {
      widthRef.current = clampPaneWidth(pane, next);
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        applyPaneWidth(pane, widthRef.current);
      });
    },
    [pane],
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
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, [pane]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      startX: event.clientX,
      startW: widthRef.current,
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
    if (event.key === grow) next = widthRef.current + KEY_STEP;
    else if (event.key === shrink) next = widthRef.current - KEY_STEP;
    else if (event.key === "Home") next = spec.min;
    else if (event.key === "End") next = spec.max;
    else if (event.key === "Enter") next = spec.def;
    if (next === null) return;
    event.preventDefault();
    commit(next);
  };

  return (
    <div
      className={`pane-resizer ${edge} pane-${pane} ${dragging ? "drag" : ""}`.trim()}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={spec.min}
      aria-valuemax={spec.max}
      aria-valuenow={width}
      tabIndex={0}
      title={`${label}（拖动调整，双击恢复 ${spec.def}px）`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => commit(spec.def)}
      onKeyDown={onKeyDown}
    />
  );
}

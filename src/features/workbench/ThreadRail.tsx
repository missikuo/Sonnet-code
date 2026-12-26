import type { Virtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Turn } from "../../ipc";
import { formatDisplayTime } from "./utils";

interface ThreadRailProps {
  turns: Turn[];
  threadRef: RefObject<HTMLDivElement | null>;
  /** 长会话虚拟化时传入，用它算可视范围和跳转 */
  virtualizer: Virtualizer<HTMLDivElement, Element> | null;
  /** 点击跳转前调用（取消「贴底跟随」） */
  onJump?: () => void;
}

const SUMMARY_LEN = 40;

function summary(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SUMMARY_LEN ? `${flat.slice(0, SUMMARY_LEN)}…` : flat || "（仅引用）";
}

/**
 * 会话快速定位条：对话区右缘竖排刻度，每条用户消息一格；当前可视范围高亮；
 * 悬停弹出前 40 字摘要和时间，点击滚动到该轮。
 */
export function ThreadRail({ turns, threadRef, virtualizer, onJump }: ThreadRailProps) {
  const [range, setRange] = useState<[number, number]>([-1, -1]);
  const [hover, setHover] = useState<{ index: number; y: number } | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const measure = useCallback(() => {
    const el = threadRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const bottom = top + el.clientHeight;
    let first = -1;
    let last = -1;
    if (virtualizer) {
      for (const item of virtualizer.getVirtualItems()) {
        if (item.end > top && item.start < bottom) {
          if (first < 0) first = item.index;
          last = item.index;
        }
      }
    } else {
      const box = el.getBoundingClientRect();
      el.querySelectorAll<HTMLElement>("[data-turn]").forEach((node) => {
        const r = node.getBoundingClientRect();
        if (r.bottom > box.top && r.top < box.bottom) {
          const i = Number(node.dataset.turn);
          if (first < 0 || i < first) first = i;
          if (i > last) last = i;
        }
      });
    }
    setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, last]));
  }, [threadRef, virtualizer]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const schedule = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        measure();
      });
    };
    schedule();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", schedule);
      ro.disconnect();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [measure, threadRef, turns.length]);

  if (turns.length < 2) return null;

  const jump = (index: number) => {
    const el = threadRef.current;
    if (!el) return;
    onJump?.();
    requestAnimationFrame(() => {
      if (threadRef.current !== el) return;
      if (virtualizer) {
        virtualizer.scrollToIndex(index, { align: "start" });
        return;
      }
      const node = el.querySelector<HTMLElement>(`[data-turn="${index}"]`);
      if (!node) return;
      const offset = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      el.scrollTo({
        top: Math.max(0, offset - 8),
        behavior: document.documentElement.classList.contains("nomotion") ? "instant" : "smooth",
      });
    });
  };

  const hovered = hover ? turns[hover.index] : null;

  return (
    <div className="wb-rail" ref={railRef} role="navigation" aria-label="会话快速定位" onMouseLeave={() => setHover(null)}>
      <div className="wb-rail-ticks">
        {turns.map((turn, i) => (
          <button
            key={turn.id}
            type="button"
            className={`wb-rail-tick ${i >= range[0] && i <= range[1] ? "on" : ""}`.trim()}
            aria-label={`跳到第 ${i + 1} 轮：${summary(turn.prompt)}`}
            onMouseEnter={(e) => {
              const rail = railRef.current?.getBoundingClientRect();
              const r = e.currentTarget.getBoundingClientRect();
              setHover({ index: i, y: r.top + r.height / 2 - (rail?.top ?? 0) });
            }}
            onFocus={(e) => {
              const rail = railRef.current?.getBoundingClientRect();
              const r = e.currentTarget.getBoundingClientRect();
              setHover({ index: i, y: r.top + r.height / 2 - (rail?.top ?? 0) });
            }}
            onBlur={() => setHover(null)}
            onClick={() => jump(i)}
          >
            <i />
          </button>
        ))}
      </div>
      {hovered && hover && (
        <div className="wb-rail-pop" style={{ top: hover.y }} role="tooltip">
          <span className="wb-rail-txt">{summary(hovered.prompt)}</span>
          <span className="wb-rail-time">{formatDisplayTime(hovered.time)}</span>
        </div>
      )}
    </div>
  );
}

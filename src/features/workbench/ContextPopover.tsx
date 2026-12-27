import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/visual";
import type { Task } from "../../ipc";
import { live, type ViewProps } from "../context";
import { estimateContextPct, findProfile, resolveActiveModel } from "./utils";

interface ContextButtonProps {
  wb: ViewProps;
  task: Task;
  contextUsage: ReturnType<typeof estimateContextPct> | null;
}

const POPOVER_WIDTH = 264;
const POPOVER_GAP = 8;
const VIEWPORT_MARGIN = 12;

export function ContextButton({ wb, task, contextUsage }: ContextButtonProps) {
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const hasData =
    contextUsage?.used != null &&
    contextUsage.window != null &&
    contextUsage.percent != null;
  const used = contextUsage?.used ?? 0;
  const windowSize = contextUsage?.window ?? 0;
  const pct = contextUsage?.percent ?? 0;
  const remaining = Math.max(0, windowSize - used);
  const levelClass = pct >= 95 ? "low" : pct >= 80 ? "mid" : "";

  const profile = findProfile(wb.snapshot, task.profile_id);
  const model = resolveActiveModel(task, profile);
  const compactReason = !task.turns.length
    ? "当前会话还没有可压缩的上下文"
    : live(task)
      ? "请等待当前轮次结束再压缩"
      : task.state === "closed"
        ? "已关闭的会话无法压缩"
        : !profile || !model
          ? "请先选择账号和模型"
          : undefined;

  const updatePos = useCallback(() => {
    const anchor = triggerRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const maxLeft = window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(maxLeft, rect.left + rect.width / 2 - POPOVER_WIDTH / 2),
    );
    const bottom = Math.max(
      VIEWPORT_MARGIN,
      window.innerHeight - rect.top + POPOVER_GAP,
    );
    setPos({ left, bottom });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        popRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  // 会话切换时收起浮层
  useEffect(() => {
    setOpen(false);
  }, [task.id]);

  const handleCompact = async () => {
    if (compactReason || compacting || !profile || !model) return;
    setCompacting(true);
    try {
      const sent = await wb.send({
        task_id: task.id,
        prompt: "/compact",
        refs: [],
        profile_id: profile.id,
        model,
        effort: task.effort,
        mode: task.mode,
        dir: task.dir,
        conflict: null,
      });
      if (sent !== false) setOpen(false);
    } catch (err) {
      wb.reportError(err);
    } finally {
      setCompacting(false);
    }
  };

  return (
    <>
      <TButton variant="ghost" size="compact" data-layout="sonnet"
        ref={triggerRef}
        type="button"
        className={open ? "on" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="查看上下文占用"
        onClick={() => setOpen((prev) => !prev)}
        data-tip={
          open
            ? undefined
            : hasData
              ? `${contextUsage!.estimated ? "估算 " : ""}${used.toLocaleString()} / ${windowSize.toLocaleString()} Token`
              : "提供方尚未报告当前模型的上下文用量"
        }
      >
        <span
          className="ring"
          aria-hidden="true"
          style={{
            background: `conic-gradient(var(--text-3) 0 ${contextUsage?.percent ?? 0}%, var(--fill-1) 0)`,
          }}
        />
        <span>
          上下文{" "}
          {contextUsage?.percent == null
            ? "未知"
            : `${contextUsage.estimated ? "约 " : ""}${contextUsage.percent}%`}
        </span>
      </TButton>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            className="wb-ctx-pop"
            role="dialog"
            aria-label="上下文占用"
            style={{ left: pos.left, bottom: pos.bottom, width: POPOVER_WIDTH }}
          >
            <div className="wb-ctx-head">
              <span>上下文窗口</span>
              <b className={levelClass || undefined}>
                {hasData
                  ? `${contextUsage!.estimated ? "约 " : ""}${pct}%`
                  : "未知"}
              </b>
            </div>

            {hasData ? (
              <>
                <div
                  className={`wb-ctx-bar ${levelClass}`.trim()}
                  role="progressbar"
                  aria-label="上下文已用占比"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                >
                  <i style={{ width: `${pct}%` }} />
                </div>
                <dl className="wb-ctx-grid">
                  <div>
                    <dt>已用{contextUsage!.estimated ? "（估算）" : ""}</dt>
                    <dd>{used.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>剩余</dt>
                    <dd>{remaining.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>窗口</dt>
                    <dd>{windowSize.toLocaleString()}</dd>
                  </div>
                </dl>
              </>
            ) : (
              <p className="wb-ctx-empty">
                提供方尚未报告当前模型的上下文用量。
              </p>
            )}

            <div className="wb-ctx-foot">
              <TButton
                type="button"
                variant="ghost" size="compact" className="wb-ctx-compact"
                disabled={Boolean(compactReason) || compacting}
                title={compactReason}
                onClick={() => void handleCompact()}
              >
                <Icon name="layers" size={13} />
                <span>{compacting ? "正在压缩…" : "压缩上下文"}</span>
              </TButton>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

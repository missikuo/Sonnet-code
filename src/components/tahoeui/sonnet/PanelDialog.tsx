/**
 * Tahoe UI 实验（方向 B）：原来停在右侧的面板（任务监控 / 变更 / 终端、代码分栏、会话详情）改成 Tahoe 风格的弹窗。
 * 外观是 Tahoe 对话框（遮罩、同级表面、大圆角、右上角关闭）；没用 Tahoe Dialog 的原语，
 * 因为它开在浏览器顶层，面板里 Sonnet 自己的菜单和悬停提示会被压在下面、点菜单还会被当成「点外面」关掉弹窗。
 */
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Elevated } from "../lib/elevated";
import { useIcons } from "../lib/icon-context";
import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import { TahoeIsland } from "./TahoeIsland";

export function PanelDialog({
  open,
  onClose,
  label,
  size = "lg",
  showClose = true,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  size?: "md" | "lg";
  /** 内容自带关闭按钮时（会话详情卡）不再叠一个 */
  showClose?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { x: X } = useIcons();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // 菜单、对话框、命令面板开着时 Esc 先关它们
      if (document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]:not([data-panel-dialog])')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <TahoeIsland>
      <div className="panel-dialog-backdrop fixed inset-0 z-[var(--z-modal)] bg-black/30 dark:bg-black/70" onMouseDown={(event) => event.target === event.currentTarget && onClose()} />
      <Elevated
        offset={4}
        role="dialog"
        aria-modal="false"
        aria-label={label}
        data-panel-dialog=""
        className={cn(
          "panel-dialog fixed left-1/2 top-1/2 z-[var(--z-modal)] flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl",
          size === "lg" ? "h-[min(88vh,960px)] w-[min(1120px,calc(100vw-3rem))]" : "max-h-[80vh] w-[min(560px,calc(100vw-3rem))]",
          className
        )}
      >
        {children}
        {showClose && <Button variant="ghost" size="icon-compact" className="absolute right-3 top-3 z-10" aria-label={`关闭${label}`} data-tip="关闭 · Esc" onClick={onClose}>
          <X />
        </Button>}
      </Elevated>
    </TahoeIsland>,
    document.body
  );
}

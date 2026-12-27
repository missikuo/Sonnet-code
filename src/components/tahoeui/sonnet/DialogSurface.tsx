/**
 * Tahoe UI 实验：Sonnet 确认 / 输入对话框的外观换成 Tahoe 的对话框面板、标题、按钮和输入框。
 * 打开关闭、焦点圈定、Esc 仍由 components/ui/Dialog.tsx 负责。
 */
import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { Elevated } from "../lib/elevated";
import { cn } from "../lib/utils";
import { TahoeIsland } from "./TahoeIsland";
import { useIcons } from "../lib/icon-context";
import { Button } from "../ui/button";

export { Button as DialogButton } from "../ui/button";
export { Input as DialogInput } from "../ui/input";

export function DialogSurface({ children }: { children: ReactNode }) {
  return (
    <TahoeIsland>
      <Elevated offset={4} className="grid w-full gap-3 rounded-3xl p-5">
        {children}
      </Elevated>
    </TahoeIsland>
  );
}

export function DialogTitle({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 id={id} className="text-title font-medium">
      {children}
    </h3>
  );
}

export function DialogText({ children }: { children: ReactNode }) {
  return <p className="text-body text-muted-foreground">{children}</p>;
}

export function DialogActions({ children, wrap }: { children: ReactNode; wrap?: boolean }) {
  return <div className={cn("mt-2 flex justify-end gap-2", wrap && "flex-wrap")}>{children}</div>;
}

/** 设置对话框的面板：Tahoe 对话框同级的表面和圆角，尺寸 / 布局仍由 settings.css 的 .set-dialog 决定 */
export const SettingsSurface = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(({ className, children, ...props }, ref) => (
  <Elevated ref={ref} offset={4} className={cn("rounded-3xl", className)} {...props}>
    {children}
  </Elevated>
));
SettingsSurface.displayName = "SettingsSurface";

export function SettingsClose({ onClose }: { onClose: () => void }) {
  const { x: X } = useIcons();
  return (
    <Button variant="ghost" size="icon-compact" className="absolute right-3 top-3" aria-label="关闭设置" data-tip="关闭 · Esc" onClick={onClose}>
      <X />
    </Button>
  );
}

/** 悬停提示的气泡：Tahoe Tooltip 的反色小气泡（位置仍由 components/ui/Tooltip.tsx 的全局 data-tip 逻辑算） */
export function TipBubble({ children }: { children: ReactNode }) {
  return (
    <span className="block rounded-lg bg-foreground px-2 py-1 text-[length:var(--fs-caption,12px)] leading-[var(--lh-caption,16px)] text-background">
      {children}
    </span>
  );
}

/** 顶部提示条：Tahoe Toast 的浮层表面 */
export function ToastSurface({ children }: { children: ReactNode }) {
  return (
    <Elevated offset={3} className="flex items-center gap-1 rounded-xl py-1 pl-3 pr-1 text-body">
      {children}
    </Elevated>
  );
}

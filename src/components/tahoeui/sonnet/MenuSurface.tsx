/**
 * Tahoe UI 实验：Sonnet 菜单（wb.menu）的外观换成 Tahoe 的浮层面板和菜单行。
 * 定位、键盘、焦点归还仍由 components/ui/Menu.tsx 负责；这里只负责长相。
 * Tahoe 自己的 Dropdown 自带开关状态和触发器，和 Sonnet 的「任意处调用 wb.menu」不兼容，所以没有直接用。
 */
import type { ReactNode } from "react";
import { Elevated } from "../lib/elevated";
import { useIcons } from "../lib/icon-context";
import { cn } from "../lib/utils";

export function MenuSurface({ children }: { children: ReactNode }) {
  return (
    <Elevated offset={2} data-slot="menu-surface" className="flex max-h-[min(72dvh,520px,var(--pop-room,100dvh))] min-w-48 flex-col overflow-y-auto rounded-xl p-1 text-body">
      {children}
    </Elevated>
  );
}

export function MenuHeading({ children, gap }: { children: ReactNode; gap?: boolean }) {
  return (
    <div role="presentation" className={cn("px-2 pb-1 pt-1.5 text-caption text-muted-foreground", gap && "mt-1")}>
      {children}
    </div>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="mx-2 my-1 h-px bg-border" />;
}

interface MenuRowProps {
  role: "menuitem" | "menuitemcheckbox";
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  onClick: () => void;
}

export function MenuRow({ role, checked, disabled, danger, icon, label, hint, onClick }: MenuRowProps) {
  const { check: Check } = useIcons();
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === "menuitemcheckbox" ? Boolean(checked) : undefined}
      disabled={disabled}
      onClick={onClick}
      data-danger={danger || undefined}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left outline-none transition-colors",
        "hover:bg-hover focus-visible:bg-hover disabled:pointer-events-none disabled:opacity-50",
        danger ? "text-destructive" : "text-foreground",
      )}
    >
      {icon ? <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span> : null}
      <span data-label className="min-w-0 flex-1 truncate">{label}</span>
      {hint ? <span className="shrink-0 text-caption text-muted-foreground">{hint}</span> : null}
      {checked ? <Check size={14} strokeWidth={1.5} className="shrink-0 text-muted-foreground" /> : null}
    </button>
  );
}

/**
 * Tahoe UI 实验：模型选择器和权限选择器的浮层面板（Tahoe 同级表面）。
 * 普通菜单已经直接用 Tahoe Dropdown（见 TahoeMenu.tsx）。
 */
import type { ReactNode } from "react";
import { Elevated } from "../lib/elevated";

export function MenuSurface({ children }: { children: ReactNode }) {
  return (
    <Elevated offset={2} data-slot="menu-surface" className="flex max-h-[min(72dvh,520px,var(--pop-room,100dvh))] min-w-48 flex-col overflow-y-auto rounded-xl p-1 text-body">
      {children}
    </Elevated>
  );
}

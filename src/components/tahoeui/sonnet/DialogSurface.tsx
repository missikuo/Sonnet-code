/**
 * Tahoe UI 实验：Sonnet 确认 / 输入对话框的外观换成 Tahoe 的对话框面板、标题、按钮和输入框。
 * 打开关闭、焦点圈定、Esc 仍由 components/ui/Dialog.tsx 负责。
 */
import type { ReactNode } from "react";
import { Elevated } from "../lib/elevated";
import { cn } from "../lib/utils";
import { TahoeIsland } from "./TahoeIsland";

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

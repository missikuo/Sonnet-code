"use client";
import type { ReactNode } from "react";
import { useIcons } from "../lib/icon-context";
import type { ToastItem } from "../lib/toast";
import { Button } from "./button";
import { IconSwap } from "./icon-swap";

interface ToastCardProps {
  item: ToastItem;
  /** The title and description parts of the primitive, which name the toast. */
  children: ReactNode;
  onDismiss: () => void;
}

/** What a toast shows. The stack around it is in toast.tsx. */
export function ToastCard({ item, children, onDismiss }: ToastCardProps) {
  const { x: Close } = useIcons();
  return (
    <div className="tahoeui-toast-card flex items-start gap-2 p-2.5 pl-4 text-body">
      <Glyph type={item.type} />
      <div className="min-w-0 flex-1 break-words py-1">{children}</div>
      {item.action && (
        <Button variant="secondary" size="compact" onClick={item.action.onClick}>
          {item.action.label}
        </Button>
      )}
      <Button variant="ghost" size="icon-compact" aria-label="Dismiss" onClick={onDismiss}>
        <Close />
      </Button>
    </div>
  );
}

function Glyph({ type }: Pick<ToastItem, "type">) {
  const icons = useIcons();
  if (!type) return null;
  const Icon = { success: icons.check, error: icons["circle-alert"], loading: icons.loader }[type];
  return (
    <span className="flex h-7 shrink-0 items-center">
      <IconSwap id={type}>
        <Icon size={16} strokeWidth={1.5} className={{ success: "text-muted-foreground", error: "text-destructive", loading: "animate-spin text-muted-foreground motion-reduce:animate-none" }[type]} />
      </IconSwap>
    </span>
  );
}

/** Tahoe 风格的用户消息气泡（Tahoe 的 UserMessage 没有导出，这里照它的样式写一份，内容由 Sonnet 传入）。 */
import type { ReactNode } from "react";
import { useShape } from "../lib/shape-context";
import { cn } from "../lib/utils";

export function UserBubble({ children, className }: { children: ReactNode; className?: string }) {
  const shape = useShape();
  return (
    <article
      data-slot="message"
      data-role="user"
      className={cn(
        "ml-auto grid w-fit max-w-[85%] gap-2 whitespace-pre-wrap bg-active px-4 py-2 text-reading [overflow-wrap:anywhere]",
        shape.variant === "sharp" ? shape.container : "rounded-2xl",
        className,
      )}
    >
      {children}
    </article>
  );
}

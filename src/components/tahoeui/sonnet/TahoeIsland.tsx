/**
 * Tahoe UI 实验（exp/tahoeui）：Tahoe 组件只在这个容器里生效。
 * - className="tahoeui" + data-accent="lake"：Tahoe 的令牌、重置和 Tailwind 工具类都限定在容器内，
 *   不写 :root、不带 preflight，Sonnet 其余界面和 tokens.css 不受影响；
 * - 字体沿用 Sonnet 的界面字体（Instrument Sans + 中文回退），不加载 Tahoe 默认的 Switzer 网络字体；
 * - 主题跟随 <html data-theme>，Tahoe 的 light-dark() 令牌会自己翻转。
 */
import "../styles.css";
import type { CSSProperties, ReactNode } from "react";
import { TahoeProvider } from "../system/provider";
import { cn } from "../lib/utils";

const fontVars = {
  "--tahoeui-font-sans": "var(--font)",
  "--tahoeui-weight-normal": "400",
} as CSSProperties;

export function TahoeIsland({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("tahoeui", className)} data-accent="lake" style={fontVars}>
      <TahoeProvider>{children}</TahoeProvider>
    </div>
  );
}

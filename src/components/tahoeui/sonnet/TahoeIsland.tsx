/**
 * Tahoe UI 实验（exp/tahoeui）：Tahoe 组件只在这个容器里生效。
 * - className="tahoeui"：Tahoe 的令牌、重置和 Tailwind 工具类都限定在容器内，
 *   不写 :root、不带 preflight，Sonnet 其余界面和 tokens.css 不受影响；
 * - 强调色不用 Tahoe 默认的湖蓝（data-accent="lake"），而是接 Sonnet 的 --primary：
 *   Forest 配色是草绿、Parchment 配色是陶土色，深浅主题各自取值，切配色时 Tahoe 跟着变；
 *   发送按钮、「允许本次」、运行中那盏光都由它推导（文字颜色 Tahoe 按亮度自动选白或深色）；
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
  // Tahoe 在容器里有自己的 --primary（墨色），所以要用在 :root 上先取好的 --sonnet-accent（见 workbench.css）
  "--tahoe-accent": "var(--sonnet-accent)",
} as CSSProperties;

export function TahoeIsland({ children, className, inline = false }: { children: ReactNode; className?: string; inline?: boolean }) {
  // inline：放在一行文字 / 按钮之间（开关、复选框、分段控件），容器用 span 且不占整行
  const Tag = inline ? "span" : "div";
  return (
    <Tag className={cn("tahoeui", inline && "tahoe-inline", className)} style={fontVars}>
      <TahoeProvider>{children}</TahoeProvider>
    </Tag>
  );
}

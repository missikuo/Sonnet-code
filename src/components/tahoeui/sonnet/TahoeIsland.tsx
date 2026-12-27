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

// 容器里包着整块 Sonnet 界面（设置对话框）时：Tahoe 和 Sonnet 同名的几个变量换回 Sonnet 的值，
// 否则 Sonnet 自己的按钮、成功 / 警告色会变成 Tahoe 的墨色和配色
const sonnetVars = {
  "--primary": "var(--sonnet-accent)",
  "--success": "var(--sonnet-success)",
  "--warning": "var(--sonnet-warning)",
  // 层级也用 Sonnet 的（Tahoe 的 50/60/70/80 会打乱 Sonnet 对话框 26、命令面板 30、窗口栏 60 的上下关系）
  "--z-sticky": "var(--p-z-sticky)",
  "--z-modal": "var(--p-z-modal)",
  "--z-popover": "var(--p-z-popover)",
  "--z-toast": "var(--p-z-toast)",
  "--z-tooltip": "var(--p-z-tooltip)",
} as CSSProperties;

export function TahoeIsland({
  children,
  className,
  inline = false,
  contents = false,
}: {
  children: ReactNode;
  className?: string;
  /** 放在一行文字 / 按钮之间（开关、复选框、页签），容器用 span 且不占整行 */
  inline?: boolean;
  /** 不产生盒子（display: contents），用来把一整块 Sonnet 界面放进 Tahoe 范围 */
  contents?: boolean;
}) {
  const Tag = inline ? "span" : "div";
  return (
    <Tag
      className={cn("tahoeui", inline && "tahoe-inline", contents && "tahoe-contents", className)}
      style={contents ? { ...fontVars, ...sonnetVars } : fontVars}
    >
      <TahoeProvider>{children}</TahoeProvider>
    </Tag>
  );
}

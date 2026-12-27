import type { ReactNode } from "react";
import { TahoeTabRow } from "../tahoeui/sonnet/TabsAdapter";

interface SegmentedProps {
  /** 无障碍名称 */
  label: string;
  /** sm：工具条 / 表单里（Tahoe compact 28px）；md：设置行里（Tahoe default 36px） */
  size?: "sm" | "md";
  /** 旧参数：Tahoe Tabs 自带滑动高亮，保留只为不改调用方 */
  slide?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 分段控件（一组互斥值，立即生效）。Tahoe UI 实验：改用 Tahoe Tabs 画，
 * 子元素仍写 <button role="radio" aria-checked onClick>，只取文字标题；图标等 Tahoe 没有的部分不再显示。
 * 读屏语义随之变成页签（role="tab"）。
 */
export function Segmented({ label, size = "sm", className, children }: SegmentedProps) {
  return (
    <TahoeTabRow label={label} role="radio" size={size === "md" ? "default" : "compact"} className={className}>
      {children}
    </TahoeTabRow>
  );
}

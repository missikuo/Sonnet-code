import type { ReactNode } from "react";
import { TahoeNavList, TahoeTabRow } from "../tahoeui/sonnet/TabsAdapter";

interface TabListProps {
  label: string;
  className?: string;
  /** 竖排导航（设置分类） */
  vertical?: boolean;
  children: ReactNode;
}

/**
 * 页签栏。Tahoe UI 实验：改用 Tahoe Tabs（竖排用 Tahoe ghost Button），
 * 子元素仍写 <button role="tab" aria-selected>，只取文字标题，计数 / 角标 / 图标 / 关闭按钮不再显示。
 */
export function TabList({ label, className, vertical, children }: TabListProps) {
  if (vertical) return <TahoeNavList label={label}>{children}</TahoeNavList>;
  return (
    <TahoeTabRow label={label} role="tab" size="compact" className={className}>
      {children}
    </TahoeTabRow>
  );
}

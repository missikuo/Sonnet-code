import { useLayoutEffect, useRef, type ReactNode } from "react";

interface SegmentedProps {
  /** 无障碍名称（radiogroup 的 aria-label） */
  label: string;
  /** sm：控件外高 = --control-h（28），放在工具条 / 表单里；md：设置行里的大号 */
  size?: "sm" | "md";
  className?: string;
  children: ReactNode;
}

/**
 * 分段控件（单选一组互斥值，立即生效）。
 * 子元素是 `<button role="radio" aria-checked>`；本组件负责：
 * - 统一外观 `.seg`（外圆角 --r-seg，内边距 --seg-inset，按钮圆角 = 外圆角 − 内边距）；
 * - 漫游 tabindex：Tab 只停在选中项；←/→/↑/↓ 移动并选中，Home/End 到两端（WAI-ARIA radiogroup）。
 * 切换不同内容页用 TabList，不要用它。
 */
export function Segmented({ label, size = "sm", className, children }: SegmentedProps) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const radios = Array.from(
      ref.current!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    const enabled = radios.filter((r) => !r.disabled);
    const current =
      enabled.find((r) => r.getAttribute("aria-checked") === "true") ?? enabled[0];
    for (const r of radios) r.tabIndex = r === current ? 0 : -1;
  });

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className={["seg", `seg-${size}`, className].filter(Boolean).join(" ")}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const radios = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:enabled'),
        );
        const index = radios.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const target = new Map([
          ["ArrowRight", (index + 1) % radios.length],
          ["ArrowDown", (index + 1) % radios.length],
          ["ArrowLeft", (index + radios.length - 1) % radios.length],
          ["ArrowUp", (index + radios.length - 1) % radios.length],
          ["Home", 0],
          ["End", radios.length - 1],
        ]).get(event.key);
        if (target === undefined) return;
        event.preventDefault();
        radios[target].focus();
        if (radios[target].getAttribute("aria-checked") !== "true") radios[target].click();
      }}
    >
      {children}
    </div>
  );
}

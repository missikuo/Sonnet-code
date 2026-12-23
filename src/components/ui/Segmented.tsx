import { useLayoutEffect, useRef, type ReactNode } from "react";

interface SegmentedProps {
  /** 无障碍名称（radiogroup 的 aria-label） */
  label: string;
  /** sm：控件外高 = --control-h（28），放在工具条 / 表单里；md：设置行里的大号 */
  size?: "sm" | "md";
  /**
   * 选中块在档位之间滑动（vibedesign 015 连续性）：用一个独立的滑块代替各按钮自己的选中底色，
   * 切换时滑块平移 + 改宽度到新档位；首次出现 / 从「无选中」出现时不滑，直接落位；减少动效时瞬间切换。
   */
  slide?: boolean;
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
export function Segmented({ label, size = "sm", slide = false, className, children }: SegmentedProps) {
  const ref = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const radios = Array.from(
      ref.current!.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    const enabled = radios.filter((r) => !r.disabled);
    const current =
      enabled.find((r) => r.getAttribute("aria-checked") === "true") ?? enabled[0];
    for (const r of radios) r.tabIndex = r === current ? 0 : -1;
  });

  // 滑块：量出选中按钮的位置 / 宽度，写成 CSS 变量。每次渲染后量一次（选中项变了就滑过去）；
  // 尺寸变化（字体加载、容器变宽）时瞬间重新落位。ResizeObserver 只建一次，并跳过它 observe 时的首个回调，
  // 否则每次渲染都会被它「瞬间落位」盖掉滑动。
  const place = useRef<(animate: boolean) => void>(() => {});
  place.current = (animate: boolean) => {
    const root = ref.current;
    const el = thumb.current;
    if (!root || !el) return;
    const on = root.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    if (!on) {
      el.dataset.shown = "false";
      return;
    }
    const x = `${on.offsetLeft}px`;
    const w = `${on.offsetWidth}px`;
    if (el.style.getPropertyValue("--thumb-x") === x && el.style.getPropertyValue("--thumb-w") === w && el.dataset.shown === "true") return;
    // 首次出现 / 从「无选中」出现 / 尺寸变化：关掉过渡落位，下一帧再恢复，避免从左端滑进来
    const instant = !animate || el.dataset.shown !== "true";
    if (instant) el.dataset.instant = "true";
    el.style.setProperty("--thumb-x", x);
    el.style.setProperty("--thumb-w", w);
    el.dataset.shown = "true";
    if (instant) {
      void el.offsetWidth;
      requestAnimationFrame(() => delete el.dataset.instant);
    }
  };
  useLayoutEffect(() => {
    if (slide) place.current(true);
  });
  useLayoutEffect(() => {
    if (!slide) return;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) first = false;
      else place.current(false);
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [slide]);

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className={["seg", `seg-${size}`, slide ? "seg-slide" : "", className].filter(Boolean).join(" ")}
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
      {slide ? <span ref={thumb} className="seg-thumb" aria-hidden="true" data-shown="false" /> : null}
      {children}
    </div>
  );
}

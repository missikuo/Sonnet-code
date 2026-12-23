import { useLayoutEffect, useRef, type RefObject } from "react";
import { durationMs } from "../../styles/tokens";

const reducedMotion = () =>
  document.documentElement.classList.contains("nomotion") ||
  document.documentElement.dataset.visualEffects === "off" ||
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 列表首屏错开入场（vibedesign 027）：容器里第一次出现条目时，前 8 项依次上移淡入（每项晚 --dur-enter-stagger），
 * 第 8 项之后与第 8 项一起出现。只在本组件挂载后第一次有条目时触发一次——之后的增删、重渲染、
 * 筛选切换都不再播放（列表会频繁刷新，逐条入场会反复闪）。减少动效 / 关闭视觉效果时不播放。
 * 直接在 DOM 上打 `data-stagger-in` 与 `--stagger-i`，不用改每一行的渲染代码；播完即撤掉。
 */
export function useFirstMountStagger(container: RefObject<HTMLElement | null>, selector: string, hasItems: boolean) {
  const played = useRef(false);
  const timer = useRef(0);
  // 不写依赖：容器可能晚于条目数据挂载（应用就绪前 / 引导页），每次渲染后都看一眼，播过就立即返回
  useLayoutEffect(() => {
    if (played.current || !hasItems || !container.current) return;
    played.current = true;
    if (reducedMotion()) return;
    const items = Array.from(container.current.querySelectorAll<HTMLElement>(selector));
    if (!items.length) return;
    items.forEach((item, index) => {
      item.dataset.staggerIn = "";
      item.style.setProperty("--stagger-i", String(Math.min(index, durationMs.listStaggerMax - 1)));
    });
    timer.current = window.setTimeout(() => {
      for (const item of items) {
        delete item.dataset.staggerIn;
        item.style.removeProperty("--stagger-i");
      }
    }, durationMs.listStaggerTotal);
  });
  useLayoutEffect(() => () => window.clearTimeout(timer.current), []);
}

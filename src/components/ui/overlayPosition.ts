/**
 * 浮层定位（菜单 / 选择器 / tooltip 共用）。
 * - 视口四周留 --viewport-inset，与触发器间隔 --menu-offset；
 * - 优先放在触发器下方，放不下翻到上方，仍放不下就选空间大的一侧并限高（返回 maxHeight，浮层内部滚动）；
 * - 横向沿边推回视口内。
 * 只面向桌面 WebView2：直接用窗口尺寸，不再处理移动端的 visualViewport 缩放。
 */
export type OverlayPlacement = "below" | "above";

export function overlayPosition(
  element: HTMLElement,
  anchor: DOMRect,
  centered = false,
) {
  const style = getComputedStyle(element);
  const unit = parseFloat(style.getPropertyValue("--unit")) || 3;
  const inset =
    parseFloat(style.getPropertyValue("--viewport-inset")) || 4 * unit;
  const gap = parseFloat(style.getPropertyValue("--menu-offset")) || 2 * unit;
  const leftEdge = inset;
  const topEdge = inset;
  const rightEdge = window.innerWidth - inset;
  const bottomEdge = window.innerHeight - inset;
  const width = element.offsetWidth;
  const height = element.scrollHeight;
  const left = centered
    ? anchor.left + (anchor.width - width) / 2
    : anchor.left;
  const roomBelow = bottomEdge - anchor.bottom - gap;
  const roomAbove = anchor.top - gap - topEdge;
  let top: number;
  let maxHeight: number;
  let placement: OverlayPlacement;
  if (height <= roomBelow) {
    top = anchor.bottom + gap;
    maxHeight = roomBelow;
    placement = "below";
  } else if (height <= roomAbove) {
    top = anchor.top - gap - height;
    maxHeight = roomAbove;
    placement = "above";
  } else if (roomBelow >= roomAbove) {
    top = anchor.bottom + gap;
    maxHeight = roomBelow;
    placement = "below";
  } else {
    maxHeight = roomAbove;
    top = anchor.top - gap - Math.min(height, roomAbove);
    placement = "above";
  }
  return {
    left: Math.max(leftEdge, Math.min(left, rightEdge - width)),
    top: Math.max(topEdge, top),
    maxHeight: Math.max(0, Math.floor(maxHeight)),
    /** 实际落在触发器哪一侧：入场动画的原点与位移方向跟着翻转（vibedesign 027） */
    placement,
  };
}

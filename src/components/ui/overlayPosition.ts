export function overlayPosition(
  element: HTMLElement,
  anchor: DOMRect,
  centered = false,
) {
  const style = getComputedStyle(element);
  const unit = parseFloat(style.getPropertyValue("--unit"));
  const inset =
    parseFloat(style.getPropertyValue("--viewport-inset")) || 4 * unit;
  const gap = parseFloat(style.getPropertyValue("--menu-inset")) || 2 * unit;
  const viewport = window.visualViewport;
  const leftEdge = (viewport?.offsetLeft ?? 0) + inset;
  const topEdge = (viewport?.offsetTop ?? 0) + inset;
  const rightEdge =
    (viewport?.width ?? window.innerWidth) + leftEdge - 2 * inset;
  const bottomEdge =
    (viewport?.height ?? window.innerHeight) + topEdge - 2 * inset;
  const { width, height } = element.getBoundingClientRect();
  const left = centered
    ? anchor.left + (anchor.width - width) / 2
    : anchor.left;
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - height;
  const fitsBelow = below + height <= bottomEdge;
  const moreBelow = bottomEdge - anchor.bottom > anchor.top - topEdge;
  const top = fitsBelow || (above < topEdge && moreBelow) ? below : above;
  return {
    left: Math.max(leftEdge, Math.min(left, rightEdge - width)),
    top: Math.max(topEdge, Math.min(top, bottomEdge - height)),
  };
}

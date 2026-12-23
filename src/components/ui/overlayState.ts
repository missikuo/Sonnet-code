/** 当前是否有浮层（菜单、选择器、对话框、命令面板、设置对话框）打开。
 *  各视图的单键快捷键（J/K/Space/Esc 返回…）在浮层打开时一律让路，选择器统一在这里维护。 */
const OVERLAY_SELECTOR =
  '.scrim.show, [role="dialog"], [role="menu"], .pal.show, .pop.show';

export function hasOpenOverlay(ignore?: string): boolean {
  if (typeof document === "undefined") return false;
  for (const el of document.querySelectorAll(OVERLAY_SELECTOR)) {
    if (!ignore || !el.matches(ignore)) return true;
  }
  return false;
}

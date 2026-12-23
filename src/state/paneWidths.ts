// 可拖拽面板宽度：侧边栏（--side-w）与任务监控（--insp-w）。
// 只存本机 localStorage，以内联 CSS 变量写到 <html> 上覆盖 tokens.css 的默认值；
// index.html 的同步脚本做首帧预设，避免启动时宽度跳动。
export type PaneId = "side" | "insp";

export interface PaneSpec {
  cssVar: string;
  min: number;
  max: number;
  def: number;
}

export const PANE_SPECS: Record<PaneId, PaneSpec> = {
  side: { cssVar: "--side-w", min: 220, max: 400, def: 280 },
  insp: { cssVar: "--insp-w", min: 240, max: 420, def: 300 },
};

export const PANE_WIDTHS_STORAGE_KEY = "sonnet:pane-widths";

export function clampPaneWidth(id: PaneId, value: number): number {
  const spec = PANE_SPECS[id];
  if (!Number.isFinite(value)) return spec.def;
  return Math.round(Math.min(spec.max, Math.max(spec.min, value)));
}

export function readPaneWidths(): Record<PaneId, number> {
  const out: Record<PaneId, number> = {
    side: PANE_SPECS.side.def,
    insp: PANE_SPECS.insp.def,
  };
  try {
    const raw = localStorage.getItem(PANE_WIDTHS_STORAGE_KEY);
    const data = raw
      ? (JSON.parse(raw) as Partial<Record<PaneId, unknown>>)
      : {};
    for (const id of Object.keys(PANE_SPECS) as PaneId[]) {
      const v = data?.[id];
      if (typeof v === "number") out[id] = clampPaneWidth(id, v);
    }
  } catch {
    // 存储不可用或内容损坏：回落到默认宽度。
  }
  return out;
}

export function writePaneWidth(id: PaneId, value: number): void {
  const next = { ...readPaneWidths(), [id]: clampPaneWidth(id, value) };
  try {
    localStorage.setItem(PANE_WIDTHS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

/** 把宽度写成 <html> 上的内联 CSS 变量；等于默认值时移除，交还给 tokens.css。 */
export function applyPaneWidth(
  id: PaneId,
  value: number,
  root = document.documentElement,
): void {
  const spec = PANE_SPECS[id];
  const px = clampPaneWidth(id, value);
  if (px === spec.def) root.style.removeProperty(spec.cssVar);
  else root.style.setProperty(spec.cssVar, `${px}px`);
}

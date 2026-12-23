// 由 assets/brand/components/frames.json（Sonnet Brand Kit · Poetic Glyphs）转写，路径与帧序逐字一致。
// 坐标基于 40 单位原始画布，展示视口 7 7 26 26。改动请先改 frames.json，再同步这里（tests/visual/loader.cjs 会逐项比对）。

export type GlyphShape =
  | { readonly d: string }
  | { readonly cx: number; readonly cy: number; readonly r: number }

export interface GlyphSpec {
  readonly label: string
  /** 帧节奏：normal 180ms，slow 540ms（见 tokens.ts durationMs.glyphFrame*），static 为终态静帧 */
  readonly tempo: 'normal' | 'slow' | 'static'
  readonly frames: readonly (readonly GlyphShape[])[]
  readonly reducedMotionFrame: number
}

export const GLYPH_FRAMES = {
  thinking: {
    label: '思考中',
    tempo: 'normal',
    frames: [
      [{ cx: 20, cy: 20, r: 2.5 }],
      [{ d: 'M15 20 Q20 17 25 20' }],
      [{ d: 'M13 24 Q20 12 27 16' }],
      [{ d: 'M12 16 Q20 22 28 15' }, { d: 'M14 25 Q21 16 26 25' }],
      [{ d: 'M12 20 Q20 14 28 20' }, { d: 'M20 11 Q16 20 21 29' }],
      [{ d: 'M13 24 Q20 12 27 16' }],
      [{ d: 'M15 20 Q20 17 25 20' }],
    ],
    reducedMotionFrame: 4,
  },
  searching: {
    label: '检索中',
    tempo: 'normal',
    frames: [
      [{ cx: 12, cy: 20, r: 1.8 }],
      [{ d: 'M10 20 Q14 16 18 20' }],
      [{ d: 'M14 20 Q20 14 26 20' }],
      [{ d: 'M20 20 Q25 16 30 20' }],
      [{ cx: 29, cy: 20, r: 1.8 }],
      [{ d: 'M21 20 Q25 24 29 20' }],
      [{ d: 'M12 20 Q18 26 24 20' }],
    ],
    reducedMotionFrame: 2,
  },
  reading: {
    label: '阅读中',
    tempo: 'normal',
    frames: [
      [{ d: 'M11 14 Q20 12 29 14' }],
      [{ d: 'M11 14 Q20 12 29 14 M12 20 Q20 18 26 20' }],
      [{ d: 'M11 14 Q20 12 29 14 M12 20 Q20 18 26 20 M11 26 Q20 24 29 26' }],
      [{ d: 'M12 20 Q20 18 26 20 M11 26 Q20 24 29 26' }],
      [{ d: 'M11 26 Q20 24 29 26' }],
    ],
    reducedMotionFrame: 2,
  },
  planning: {
    label: '规划中',
    tempo: 'normal',
    frames: [
      [{ cx: 12, cy: 27, r: 1.8 }, { cx: 20, cy: 13, r: 1.8 }, { cx: 28, cy: 25, r: 1.8 }],
      [{ d: 'M12 27 Q15 16 20 13' }, { cx: 28, cy: 25, r: 1.8 }],
      [{ d: 'M12 27 Q15 16 20 13 Q23 15 28 25' }],
      [{ d: 'M12 27 Q20 22 28 25' }, { cx: 20, cy: 13, r: 1.8 }],
    ],
    reducedMotionFrame: 2,
  },
  writing: {
    label: '编写中',
    tempo: 'normal',
    frames: [
      [{ d: 'M11 15 L17 14' }],
      [{ d: 'M11 15 Q20 12 27 14' }],
      [{ d: 'M11 15 Q20 12 27 14 M14 22 L21 21' }],
      [{ d: 'M11 15 Q20 12 27 14 M14 22 Q20 19 29 21' }],
      [{ d: 'M14 22 Q20 19 29 21 M11 29 L21 27' }],
    ],
    reducedMotionFrame: 3,
  },
  waiting: {
    label: '待确认',
    tempo: 'slow',
    frames: [
      [{ cx: 20, cy: 20, r: 1.5 }],
      [{ cx: 20, cy: 20, r: 2.4 }],
      [{ d: 'M16 20 Q20 16 24 20' }],
      [{ d: 'M16 20 Q20 24 24 20' }],
      [{ cx: 20, cy: 20, r: 2.4 }],
    ],
    reducedMotionFrame: 1,
  },
  complete: {
    label: '已完成',
    tempo: 'static',
    frames: [
      [{ d: 'M11 21 Q15 24 18 28 Q23 18 30 12' }],
    ],
    reducedMotionFrame: 0,
  },
  error: {
    label: '已报错',
    tempo: 'static',
    frames: [
      [{ d: 'M12 12 Q17 16 19 18 M22 22 Q26 26 29 29 M28 12 Q23 17 12 28' }],
    ],
    reducedMotionFrame: 0,
  },
} as const satisfies Record<string, GlyphSpec>

export type GlyphState = keyof typeof GLYPH_FRAMES

import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import type { TaskState, Turn } from '../../ipc'
import { durationMs } from '../../styles/tokens'
import { GLYPH_FRAMES, type GlyphShape, type GlyphSpec, type GlyphState } from './glyphFrames'
import { getLoaderPhaseMs } from './loaderClock'

/**
 * 业务状态（LoaderKind）→ Poetic Glyphs 字形状态。
 * 调用方继续用原来的 kind，字形资源只有 8 种：落笔与编写共用 writing，分派与规划共用 planning，
 * 沉淀用 complete 的静帧。
 */
export const LOADER_GLYPH = {
  sonnet: 'writing',
  thinking: 'thinking',
  searching: 'searching',
  reading: 'reading',
  planning: 'planning',
  coding: 'writing',
  delegating: 'planning',
  waiting: 'waiting',
  settle: 'complete',
  done: 'complete',
  failed: 'error',
} as const satisfies Record<string, GlyphState>

export type LoaderKind = keyof typeof LOADER_GLYPH

export const LOADER_META: Record<LoaderKind, { label: string; name: string }> = {
  sonnet: { label: '落笔中', name: '落笔' },
  thinking: { label: '思考中', name: '思考' },
  searching: { label: '检索中', name: '检索' },
  reading: { label: '阅读中', name: '阅读' },
  planning: { label: '规划中', name: '规划' },
  coding: { label: '编写中', name: '编写' },
  delegating: { label: '分派中', name: '分派子代理' },
  waiting: { label: '待确认', name: '等待确认' },
  settle: { label: '沉淀', name: '沉淀' },
  done: { label: '已完成', name: '完成' },
  failed: { label: '已报错', name: '报错' },
}

export function stepAnimKind(
  state: TaskState,
  title: string,
  turn?: Pick<Turn, 'reply' | 'steps'> | null,
): LoaderKind {
  if (state === 'ask' || state === 'wait' || state === 'paused') return 'waiting'
  if (state === 'done' || state === 'closed') return 'done'
  if (state === 'stop' || state === 'failed') return 'failed'
  const lastStep = turn && turn.steps.length > 0 ? turn.steps[turn.steps.length - 1] : null
  const primary = lastStep ? `${lastStep.name} ${lastStep.input}` : ''
  const text = primary || `${turn?.reply ?? ''} ${title}`
  if (/分派|子代理|子任务|\b(?:agent|subagent|delegate|spawn)\b/i.test(text)) return 'delegating'
  if (/检索|搜索|扫描|定位|查找|\b(?:grep|glob|search|find|rg|ripgrep)\b/i.test(text)) return 'searching'
  if (/梳理|规划|计划|拆解|方案|整理|\b(?:plan|todo)\b/i.test(text)) return 'planning'
  if (/读取|检查|阅读|分析|测量|验证|确认|\b(?:read|cat|inspect|ls|list|view|stat|diff)\b/i.test(text)) {
    return 'reading'
  }
  if (/更新|修改|写入|编写|新建|改写|拆分|迁移|构建|补全|补写|清理|修复|接入|重构|编辑|\b(?:edit|write|patch|create|update|build|compile|apply|multiedit)\b/i.test(text)) {
    return 'coding'
  }
  return 'thinking'
}

export interface LoaderProps {
  kind?: LoaderKind
  size?: number
  className?: string
  /** 覆盖字形颜色（CSS 颜色表达式）。默认按状态取主题色：运行 accent、待确认 warn、完成 ok、报错 bad。 */
  color?: string
  /** @deprecated 旧笔触 Loader 的强调笔颜色；字形只有一种颜色，等同于 `color`。 */
  turnColor?: string
  /** Accessible label when the loader stands alone without adjacent text. */
  label?: string
}

/** 12–14px 下 26 单位视口缩得很小：线宽略加粗，单点字形（检索 / 待确认）的圆点加一圈描边，保证 ≥2px。 */
const SMALL_GLYPH_PX = 14

function Shape({ shape }: { shape: GlyphShape }) {
  return 'd' in shape ? <path d={shape.d} /> : <circle cx={shape.cx} cy={shape.cy} r={shape.r} />
}

export function Loader({
  kind = 'thinking',
  size = 16,
  className = '',
  color,
  turnColor,
  label,
}: LoaderProps) {
  const safeKind: LoaderKind = kind in LOADER_GLYPH ? kind : 'thinking'
  const glyph = LOADER_GLYPH[safeKind]
  const spec: GlyphSpec = GLYPH_FRAMES[glyph]
  const frameCount = spec.frames.length
  const animated = spec.tempo !== 'static' && frameCount > 1
  const frameMs = spec.tempo === 'slow' ? durationMs.glyphFrameSlow : durationMs.glyphFrame
  const period = animated ? frameCount * frameMs : 0
  const rootRef = useRef<HTMLSpanElement | null>(null)

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    if (!animated) {
      el.style.removeProperty('--sg-phase')
      return
    }
    el.style.setProperty('--sg-phase', String(Math.round(getLoaderPhaseMs(period, el))))
  }, [animated, period, glyph])

  const small = size <= SMALL_GLYPH_PX
  const style: CSSProperties & Record<`--${string}`, string | number> = {
    width: size,
    height: size,
    '--sg-n': frameCount,
    ...(small ? { '--sg-w': 3.2, '--sg-dot': 1.4 } : undefined),
    ...((color ?? turnColor) ? { color: color ?? turnColor } : undefined),
  }

  return (
    <span
      ref={rootRef}
      className={`gl sg k-${safeKind} g-${glyph}${animated ? ` n${frameCount}${spec.tempo === 'slow' ? ' slow' : ''}` : ' static'}${className ? ` ${className}` : ''}`}
      data-loader-kind={safeKind}
      data-glyph={glyph}
      data-glyph-period={animated ? period : undefined}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <svg width={size} height={size} viewBox="7 7 26 26" aria-hidden="true" focusable="false">
        {spec.frames.map((frame, index) => (
          <g
            key={`${glyph}-${index}`}
            className={`sgf sgf${index}${index === spec.reducedMotionFrame ? ' rm' : ''}`}
            style={{ '--sg-i': index } as CSSProperties}
          >
            {frame.map((shape, shapeIndex) => (
              <Shape key={shapeIndex} shape={shape} />
            ))}
          </g>
        ))}
      </svg>
    </span>
  )
}

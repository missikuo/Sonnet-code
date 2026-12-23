import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import type { TaskState, Turn } from '../../ipc'
import { durationMs } from '../../styles/tokens'
import { getLoaderPhaseMs } from './loaderClock'
import { INK_DOTS } from './loaderDots'

type StrokeSpec = readonly [path: string] | readonly [path: string, accent: 1]

/**
 * Verbatim stroke paths and accent flags from `design/prototype.html` (`STROKES`).
 * Accent strokes take `--turn` (current turn color).
 */
export const LOADER_STROKES = {
  sonnet: [
    ['M3 3H21'],
    ['M3 6.2H16'],
    ['M3 9.4H19.5'],
    ['M3 12.6H13'],
    ['M3.4 16.6 20 15.2', 1],
    ['M3.4 19.8 16.5 18.6', 1],
    ['M11 22.4H21'],
  ],
  thinking: [
    ['M15.6 4.6A8.2 8.2 0 1 0 19.9 10.2'],
    ['M12 11.6 12.2 12.4', 1],
  ],
  searching: [
    ['M10.5 3.8A6.7 6.7 0 1 0 10.5 17.2A6.7 6.7 0 1 0 10.5 3.8'],
    ['M15.4 15.4 20.6 20.6', 1],
    ['M7.6 9.2Q8.6 7.4 10.6 7.2'],
  ],
  reading: [
    ['M12 6.6C9.6 4.8 6.4 4.4 3 5V18.6C6.4 18 9.6 18.4 12 20.2'],
    ['M12 6.6C14.4 4.8 17.6 4.4 21 5V18.6C17.6 18 14.4 18.4 12 20.2'],
    ['M12 6.6V20.2'],
    ['M14.8 9.6H18.4', 1],
    ['M14.8 12.8H17.4', 1],
  ],
  planning: [
    ['M3.4 5.6 5 7.2 7.8 4.2'],
    ['M11 5.8H21'],
    ['M3.4 12.2 5 13.8 7.8 10.8'],
    ['M11 12.4H19'],
    ['M5.2 19H6', 1],
    ['M11 19H17', 1],
  ],
  coding: [
    ['M8 6 2.8 12 8 18'],
    ['M14 4.4 10 19.6', 1],
    ['M16 6 21.2 12 16 18'],
  ],
  delegating: [
    ['M3 4.6H15'],
    ['M6.4 4.6V18.6'],
    ['M6.4 11.2H10.2'],
    ['M13 11.2H21', 1],
    ['M6.4 18.6H10.2'],
    ['M13 18.6H18.6'],
  ],
  waiting: [
    ['M6 3.2H18'],
    ['M7 3.2C7 8.2 11.6 9.6 11.6 12C11.6 14.4 7 15.8 7 20.8'],
    ['M17 3.2C17 8.2 12.4 9.6 12.4 12C12.4 14.4 17 15.8 17 20.8'],
    ['M6 20.8H18'],
    ['M9.6 18.6Q12 16.8 14.4 18.6', 1],
  ],
  settle: [
    ['M5.2 12.6 7.4 5.4H16.6L18.8 12.6'],
    ['M3.4 12.6H8.2L9.8 15.2H14.2L15.8 12.6H20.6'],
    ['M3.4 12.6V19.4H20.6V12.6'],
    ['M12 2.6V9.4', 1],
    ['M9.6 7.2 12 9.6 14.4 7.2', 1],
  ],
  done: [
    ['M12 3.4A8.6 8.6 0 1 0 12.01 3.4'],
    ['M8.2 12.3 10.8 14.9 15.8 9.5', 1],
  ],
  failed: [
    ['M12 3.4A8.6 8.6 0 1 0 12.01 3.4'],
    ['M9.2 9.2 14.8 14.8', 1],
    ['M14.8 9.2 9.2 14.8', 1],
  ],
} as const satisfies Record<string, readonly StrokeSpec[]>

export type LoaderKind = keyof typeof LOADER_STROKES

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
  /** Optional CSS color token expression for accent strokes (`--turn`). */
  turnColor?: string
  /** Accessible label when the loader stands alone without adjacent text. */
  label?: string
}

/** 墨点网格：≤16px 用 6×6 粗网格，其余 8×8，保证点与点之间留得出缝、读得出“点阵”。 */
function inkGrid(size: number): 2 | 3 | 4 {
  if (size <= 16) return 4
  return 3
}

/**
 * 墨点阵 loader：把每个状态的手绘笔画按落笔顺序栅格化成一串「墨点」，
 * 每个墨点是一笔沿笔势方向的短墨迹（角度与大小带轻微抖动），
 * 循环时按落笔顺序渗出 → 停留 → 依次淡去；墨点落定后，一道淡淡的连笔把它们串起来。
 * done / failed 只写一次：墨点盖章式落下，随后连笔描实。
 */
export function Loader({
  kind = 'thinking',
  size = 16,
  className = '',
  turnColor,
  label,
}: LoaderProps) {
  const safeKind: LoaderKind = kind in LOADER_STROKES ? kind : 'thinking'
  const once = safeKind === 'done' || safeKind === 'failed'
  const strokes = LOADER_STROKES[safeKind]
  const grid = inkGrid(size)
  const dots = INK_DOTS[grid][safeKind] ?? []
  const trailWidth = grid * 0.36
  const stepUnit = Math.min(durationMs.loaderStepMax, durationMs.loaderStepSpan / strokes.length) / 10
  const inkStep = once
    ? Math.min(durationMs.inkStepOnceMax, durationMs.inkSpanOnce / Math.max(dots.length, 1))
    : Math.min(durationMs.inkStepMax, durationMs.inkSpan / Math.max(dots.length, 1))
  const rootRef = useRef<HTMLSpanElement | null>(null)

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    if (once) {
      el.style.removeProperty('--loader-phase-ms')
      return
    }
    const phase = getLoaderPhaseMs(durationMs.loaderLoop, el)
    el.style.setProperty('--loader-phase-ms', String(Math.round(phase)))
  }, [once, safeKind])

  const style: CSSProperties & Record<string, string | number | undefined> = {
    width: size,
    height: size,
    '--ink-step': Math.round(inkStep),
    ...(turnColor ? { '--turn': turnColor } : undefined),
  }

  return (
    <span
      ref={rootRef}
      className={`gl ks ink k-${safeKind}${once ? ' once' : ''}${className ? ` ${className}` : ''}`}
      data-loader-kind={safeKind}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeLinecap="round" aria-hidden="true">
        <g className="ink-trails" strokeWidth={trailWidth} strokeLinejoin="round">
          {strokes.map((spec, index) => {
            const [d, accent] = spec
            return (
              <path
                key={`t-${safeKind}-${index}`}
                d={d}
                pathLength={1}
                style={{ '--d-step': Math.round(index * stepUnit) } as CSSProperties}
                stroke={accent ? 'var(--turn)' : 'currentColor'}
              />
            )
          })}
        </g>
        <g className="ink-dots">
          {dots.map(([x, y, angle, scale, accent, order]) => {
            const half = grid * 0.17 * scale
            return (
              <g key={`d-${safeKind}-${order}`} transform={`translate(${x} ${y}) rotate(${angle})`}>
                <line
                  x1={-half}
                  x2={half}
                  y1={0}
                  y2={0}
                  strokeWidth={grid * 0.56 * scale}
                  stroke={accent ? 'var(--turn)' : 'currentColor'}
                  style={{ '--o': order } as CSSProperties}
                />
              </g>
            )
          })}
        </g>
      </svg>
    </span>
  )
}

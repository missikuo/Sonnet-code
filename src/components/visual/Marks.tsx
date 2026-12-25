import { glyphs } from './glyphs'

interface MarkProps {
  size?: number
  className?: string
  label?: string
}

export type IconName = keyof typeof glyphs

export function Icon({ name, size, className = '', label }: MarkProps & { name: IconName }) {
  const small = size !== undefined && size <= 13
  return (
    <svg
      viewBox="0 0 24 24"
      className={`i${small ? ' i-sm' : ''}${name === 'volta' ? ' volt' : ''}${className ? ` ${className}` : ''}`}
      style={size === undefined ? undefined : { width: size, height: size }}
      role={label ? 'img' : undefined}
      aria-hidden={!label}
      aria-label={label}
    >
      {glyphs[name]}
    </svg>
  )
}

const providers = {
  codex: 'codex',
  antigravity: 'antigravity',
  gemini: 'antigravity',
  pi: 'pi',
} as const

export type ProviderName = keyof typeof providers

export function ProviderLogo({
  provider,
  size = 14,
  className = '',
  label,
}: MarkProps & { provider: ProviderName }) {
  // Pi 的标志是单色线条：用 <img> 加载时 currentColor 会固定成黑色，深色主题下看不见。
  // 内联绘制，让它跟随文字颜色。
  if (provider === 'pi') {
    return (
      <svg
        className={`ag ${className}`.trim()}
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        role={label ? 'img' : undefined}
        aria-hidden={!label}
        aria-label={label}
      >
        <path
          d="M5 7h14M9 7v11M15 7v8c0 1.657.895 3 2 3"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <img
      className={`ag ${className}`.trim()}
      src={`/assets/providers/${providers[provider]}.svg`}
      alt={label ?? ''}
      width={size}
      height={size}
    />
  )
}

/**
 * Volta 品牌标志。
 *
 * 16 / 20 / 24px 用设计方的光学校正版（assets/brand/optical/in-app/volta-mark-{16,20,24}-theme.svg）：
 * 每个尺寸单独的像素坐标与线重，16px 五笔、20px 六笔、24px 七笔。按请求尺寸取最近的一档
 * （≤17 → 16，≤22 → 20，其余 → 24），只在 24px 以上才用原始七道曲线（assets/brand/icon/volta-mark-mono.svg）。
 *
 * 墨色继承 currentColor；朱红转折笔按资源包要求始终为 #B84635（= --volta-deep，不随主题切换），
 * 用行内 style 写死，避免被全局 CSS 覆盖。
 */
const VOLTA_TURN = 'var(--volta-deep)'

type OpticalStroke = readonly [d: string, width: number, turn?: true]

const VOLTA_OPTICAL: Record<16 | 20 | 24, ReadonlyArray<OpticalStroke>> = {
  16: [
    ['M1.5 2.5 Q6 2.5 11.5 2', 1.15],
    ['M1.5 5 Q6.3 5 11 4.5', 1.1],
    ['M2 7.5 H8.5 Q12 7.5 12 4.5', 1.2],
    ['M3.5 10.5 H9 Q14.5 10.5 14.5 5.5', 1.35, true],
    ['M5 13 Q10.2 13.4 12.8 12.2', 1.1],
  ],
  20: [
    ['M2.5 3 Q8.5 3 14.5 2.5', 1.25],
    ['M2 6 Q8.5 6 15 5.3', 1.25],
    ['M2.5 9 Q9 9 15 8.2', 1.3],
    ['M2.5 12 H10.5 Q16 12 16 7', 1.4],
    ['M4 15.2 H11.5 Q18.5 15.2 18.2 8.2', 1.55, true],
    ['M5.5 18 Q12 18.5 15.8 16.9', 1.25],
  ],
  24: [
    ['M3 3.5 Q10 3.5 18 2.7', 1.4],
    ['M2.5 6.5 Q10.2 6.5 18.4 5.6', 1.35],
    ['M3 9.5 Q10.5 9.5 18.4 8.6', 1.45],
    ['M2.5 12.5 Q10.5 12.5 18 11.6', 1.35],
    ['M3.8 15.5 H13.2 Q19.5 15.5 19.5 9', 1.55],
    ['M5 18.6 H14 Q22 18.6 22 10.2', 1.7, true],
    ['M7 21.5 Q14 22.1 19.1 20.3', 1.35],
  ],
}

/** 原始七道曲线，用于 24px 以上（关于页、引导页）。 */
const VOLTA_STROKES: ReadonlyArray<OpticalStroke> = [
  ['M54 50 C83 43 128 51 171 43', 7],
  ['M49 68 C86 60 135 70 178 60', 6],
  ['M57 86 C95 80 138 87 176 79', 7.5],
  ['M51 105 C95 96 140 104 180 96', 6],
  ['M58 123 C102 115 144 126 164 112 C181 101 183 82 183 69', 7.5],
  ['M69 141 C109 138 148 151 176 131 C194 118 199 96 196 79', 7, true],
  ['M84 159 C120 160 153 171 183 150', 5.5],
]

/** 从这个尺寸起改用原始曲线。 */
const LARGE_MARK_FROM = 28

function opticalMarkSize(size: number): 16 | 20 | 24 | null {
  if (size <= 17) return 16
  if (size <= 22) return 20
  if (size < LARGE_MARK_FROM) return 24
  return null
}

export function BrandMark({ size = 16, className, label }: MarkProps) {
  const optical = opticalMarkSize(size)
  const strokes = optical ? VOLTA_OPTICAL[optical] : VOLTA_STROKES
  return (
    <svg
      viewBox={optical ? `0 0 ${optical} ${optical}` : '42 46 156 156'}
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`brand-mark${className ? ` ${className}` : ''}`}
      data-optical={optical ?? 'large'}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <g transform={optical ? undefined : 'translate(-2 16)'}>
        {strokes.map(([d, width, turn]) => (
          <path
            key={d}
            d={d}
            stroke={turn ? undefined : 'currentColor'}
            strokeWidth={width}
            style={turn ? { stroke: VOLTA_TURN } : undefined}
          />
        ))}
      </g>
    </svg>
  )
}

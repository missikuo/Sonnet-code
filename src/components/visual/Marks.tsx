import { glyphs } from './glyphs'

interface MarkProps {
  size?: number
  className?: string
  label?: string
}

export type IconName = keyof typeof glyphs

export function Icon({ name, size, className = '', label }: MarkProps & { name: IconName }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`i ${name === 'volta' ? 'volt' : ''} ${className}`.trim()}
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
 * Volta 品牌标志：七道原始曲线（assets/brand/icon/volta-mark-mono.svg），墨色继承 currentColor，
 * 第六道转折笔保留品牌朱红（--brand-turn）。视口裁到笔画外框，小尺寸下线重略加，避免糊成一块。
 */
const VOLTA_STROKES: ReadonlyArray<{ d: string; w: number; turn?: true }> = [
  { d: 'M54 50 C83 43 128 51 171 43', w: 7 },
  { d: 'M49 68 C86 60 135 70 178 60', w: 6 },
  { d: 'M57 86 C95 80 138 87 176 79', w: 7.5 },
  { d: 'M51 105 C95 96 140 104 180 96', w: 6 },
  { d: 'M58 123 C102 115 144 126 164 112 C181 101 183 82 183 69', w: 7.5 },
  { d: 'M69 141 C109 138 148 151 176 131 C194 118 199 96 196 79', w: 7, turn: true },
  { d: 'M84 159 C120 160 153 171 183 150', w: 5.5 },
]

export function BrandMark({
  size = 16,
  className,
  label,
  tile = false,
}: MarkProps & { tile?: boolean }) {
  const ink = tile ? 'var(--sb-tile-fg)' : 'currentColor'
  const turn = tile ? 'var(--brand-turn-inv)' : 'var(--brand-turn)'
  const weight = size <= 18 ? 1.35 : size <= 28 ? 1.15 : 1
  return (
    <svg
      viewBox="42 46 156 156"
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`brand-mark${className ? ` ${className}` : ''}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <g transform="translate(-2 16)">
        {VOLTA_STROKES.map((stroke) => (
          <path
            key={stroke.d}
            d={stroke.d}
            stroke={stroke.turn ? turn : ink}
            strokeWidth={stroke.w * weight}
          />
        ))}
      </g>
    </svg>
  )
}

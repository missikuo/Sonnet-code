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

export function BrandMark({
  size = 16,
  className,
  label,
  tile = false,
}: MarkProps & { tile?: boolean }) {
  const stroke = tile ? 'var(--sb-tile-fg)' : 'var(--fg)'
  const accent = tile ? 'var(--c-acc)' : 'var(--accent)'
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeWidth={tile ? '2.4' : '2.1'}
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <line x1="4" y1="5.5" x2="20" y2="5.5" stroke={stroke} />
      <line x1="4" y1="10" x2="15" y2="10" stroke={stroke} />
      <line x1="4.3" y1="15.8" x2="18" y2="12.8" stroke={accent} />
      <line x1="11" y1="19.5" x2="20" y2="19.5" stroke={stroke} />
    </svg>
  )
}

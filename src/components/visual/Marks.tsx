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
  claude_code: 'claude',
  claude: 'claude',
  codex: 'codex',
  antigravity: 'antigravity',
  gemini: 'antigravity',
} as const

export type ProviderName = keyof typeof providers

export function ProviderLogo({
  provider,
  size = 14,
  className = '',
  label,
}: MarkProps & { provider: ProviderName }) {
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

export function BrandMark({ size = 16, className, label }: MarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeWidth="2.1"
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <line x1="3.5" y1="5" x2="20.5" y2="5" stroke="var(--fg)" />
      <line x1="3.5" y1="9.5" x2="15" y2="9.5" stroke="var(--fg)" />
      <line x1="3.8" y1="15.6" x2="18.2" y2="12.4" stroke="var(--accent)" />
      <line x1="11" y1="19.5" x2="20.5" y2="19.5" stroke="var(--fg)" />
    </svg>
  )
}

export function SonnetMark({ size = 34, className, label }: MarkProps) {
  return (
    <svg
      viewBox="0 0 34 34"
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeWidth="1.3"
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    >
      <path
        stroke="var(--fg)"
        d="M5 2h23 M5 4h17 M5 6h24 M5 8h19 M5 11h21 M5 13h24 M5 15h16 M5 17h20"
      />
      <path stroke="var(--accent)" d="M5 21l22 -2 M5 23l18 -1.6 M5 25l24 -2.2 M5 27l20 -1.8" />
      <path stroke="var(--fg)" d="M12 30h17 M12 32h13" />
    </svg>
  )
}

export function Meter({ active = true, className = '' }: { active?: boolean; className?: string }) {
  return (
    <span className={`meter ${active ? 'on' : ''} ${className}`.trim()} aria-hidden="true">
      {Array.from({ length: 10 }, (_, index) => (
        <i key={index} />
      ))}
    </span>
  )
}

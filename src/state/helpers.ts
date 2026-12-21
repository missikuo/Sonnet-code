import type { LimitWindow, ProviderProfile, Task } from '../ipc'

export function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000))
  if (Number.isNaN(diffSec) || diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d`
}

export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s ? `${m}m ${s}s` : `${m}m`
}

export function quotaClass(pct: number | null | undefined): '' | 'mid' | 'low' {
  if (pct === null || pct === undefined) return ''
  if (pct < 15) return 'low'
  if (pct < 35) return 'mid'
  return ''
}

export function profileLimits(limits: LimitWindow[], profileId: string | null | undefined) {
  if (!profileId) return { session: null as LimitWindow | null, weekly: null as LimitWindow | null }
  const session = limits.find((l) => l.profile_id === profileId && l.kind === 'session') ?? null
  const weekly = limits.find((l) => l.profile_id === profileId && l.kind === 'weekly') ?? null
  return { session, weekly }
}

export function taskProvider(task: Task | null, profiles: ProviderProfile[]) {
  if (!task?.profile_id) return null
  return profiles.find((p) => p.id === task.profile_id) ?? null
}

export function diffTotals(task: Task | null) {
  if (!task) return { count: 0, plus: 0, minus: 0 }
  let plus = 0
  let minus = 0
  for (const file of task.files) {
    plus += file.plus
    minus += file.minus
  }
  return { count: task.files.length, plus, minus }
}

export function resolveTheme(theme: 'dark' | 'light' | 'system'): 'dark' | 'light' {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  }
  return theme
}

export function defaultPreferences() {
  return {
    onboarded: false,
    theme: 'dark' as const,
    texture: 2,
    reduce_motion: false,
    default_mode: 'Auto' as const,
    worktree: true,
    enter_to_send: true,
    hidden_details: ['git', 'load'],
    notify_done: true,
    notify_approval: true,
    quiet_start: null,
    quiet_end: null,
    editor: 'VS Code',
  }
}

import type { LimitWindow, ProviderProfile, Task } from '../ipc'

export type SideFilter = 'all' | 'live'

export function isPinnedTask(task: Task): boolean {
  return task.group === '已置顶'
}

export function sortPinnedFirst(tasks: Task[]): Task[] {
  const pinned: Task[] = []
  const regular: Task[] = []
  for (const task of tasks) {
    if (isPinnedTask(task)) pinned.push(task)
    else regular.push(task)
  }
  return [...pinned, ...regular]
}

/**
 * 侧栏分区只看 `settled`（用户手动沉淀）和关闭状态。
 * 打开 / 读过一个已完成的会话不会让它掉进沉淀区。
 */
export function isActiveSidebarTask(task: Task): boolean {
  if (task.settled) return false
  if (task.state === 'closed') return false
  return true
}

export function partitionSidebarTasks(
  tasks: Task[],
  filter: SideFilter,
  settledOpen = false,
  collapsedParents?: ReadonlySet<string>,
) {
  const childrenByParent = new Map<string, Task[]>()
  for (const t of tasks) {
    if (!t.parent_id) continue
    const list = childrenByParent.get(t.parent_id)
    if (list) list.push(t)
    else childrenByParent.set(t.parent_id, [t])
  }

  const isLiveOrUnread = (t: Task) =>
    ['run', 'ask', 'wait'].includes(t.state) || t.unread

  const matchesFilter = (t: Task) => {
    if (filter !== 'live') return true
    if (isLiveOrUnread(t)) return true
    const kids = childrenByParent.get(t.id)
    return Boolean(kids?.some(isLiveOrUnread))
  }

  const roots = tasks.filter((t) => !t.parent_id && matchesFilter(t))
  const isRootActive = (t: Task) => {
    if (isActiveSidebarTask(t)) return true
    if (t.settled || t.state === 'closed') return false
    const kids = childrenByParent.get(t.id)
    return Boolean(kids?.some(isLiveOrUnread))
  }

  const active = sortPinnedFirst(roots.filter(isRootActive))
  const settled = sortPinnedFirst(roots.filter((t) => !isRootActive(t)))

  const expandOrder = (list: Task[]): Task[] => {
    const out: Task[] = []
    for (const root of list) {
      out.push(root)
      if (!collapsedParents?.has(root.id)) {
        const kids = childrenByParent.get(root.id)
        if (kids && kids.length > 0) {
          out.push(...kids)
        }
      }
    }
    return out
  }

  return {
    active,
    settled,
    childrenByParent,
    visibleOrder: settledOpen
      ? [...expandOrder(active), ...expandOrder(settled)]
      : expandOrder(active),
  }
}

export function relativeTime(iso: string): string {
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return '刚刚'
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d`
}

export function formatElapsed(seconds: number): string {
  const sTotal = Math.max(0, Math.floor(seconds))
  if (sTotal < 60) return `${sTotal}s`
  const m = Math.floor(sTotal / 60)
  const s = sTotal % 60
  return s ? `${m}m ${s}s` : `${m}m`
}

export function quotaClass(pct: number | null | undefined): '' | 'mid' | 'low' {
  if (pct === null || pct === undefined) return ''
  if (pct < 15) return 'low'
  if (pct < 35) return 'mid'
  return ''
}

export function formatQuotaPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return '本地'
  return `${pct}%`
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
    theme: 'system' as const,
    reduce_motion: false,
    default_mode: 'Auto' as const,
    worktree: true,
    enter_to_send: true,
    send_mode: 'steer' as const,
    compact_percent: 85,
    compact_idle: false,
    hidden_details: ['env', 'editor', 'repo', 'git', 'server', 'auto', 'side', 'tasks', 'load'],
    notify_done: true,
    notify_approval: true,
    quiet_start: null,
    quiet_end: null,
    editor: 'VS Code',
  }
}

export function stripDiffHeaders(raw: string): string[] {
  if (!raw) return []
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const hunks: string[] = []
  let current: string[] = []
  let inHunk = false

  for (const line of lines) {
    if (line.startsWith('@@')) {
      if (current.length > 0) hunks.push(current.join('\n'))
      current = [line]
      inHunk = true
    } else if (
      !inHunk &&
      (line.startsWith('diff --git ') ||
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('new file mode ') ||
        line.startsWith('deleted file mode ') ||
        line.startsWith('old mode ') ||
        line.startsWith('new mode ') ||
        line.startsWith('similarity index ') ||
        line.startsWith('rename from ') ||
        line.startsWith('rename to ') ||
        line.startsWith('copy from ') ||
        line.startsWith('copy to '))
    ) {
      continue
    } else if (inHunk) {
      current.push(line)
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      return [line]
    }
  }
  if (current.length > 0) hunks.push(current.join('\n'))
  return hunks.length > 0 ? hunks : [raw.replace(/\r\n/g, '\n')]
}

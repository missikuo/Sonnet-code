import type { DesktopSnapshot, Task, UsageSample } from '../ipc'

const now = () => new Date().toISOString()
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

/**
 * Browser-only empty/demo seed used strictly when running outside Tauri (`!isTauri()`).
 * Real desktop builds load exclusively from the Rust SQLite backend.
 */
export function createBrowserPreviewSnapshot(): DesktopSnapshot {
  const wsId = '00000000-0000-4000-8000-000000000001'
  const claudeId = '00000000-0000-4000-8000-000000000011'
  const codexId = '00000000-0000-4000-8000-000000000012'
  const agyId = '00000000-0000-4000-8000-000000000013'

  const taskDone: Task = {
    id: '00000000-0000-4000-8000-000000000101',
    updated_at: ago(12),
    title: '优化侧栏与会话详情布局',
    branch: 'sonnet/sidebar-details',
    dir: 'tree',
    state: 'done',
    profile_id: claudeId,
    model: 'Opus 4.6',
    mode: 'Auto',
    group: '今天',
    unread: true,
    elapsed: 38,
    started_at: null,
    turns: [
      {
        id: '00000000-0000-4000-8000-000000001001',
        prompt: '把会话详情卡片改成右上角浮动，1280px 以下默认收起。',
        refs: [],
        profile_id: claudeId,
        model: 'Opus 4.6',
        time: ago(14),
        state: 'done',
        steps: [
          { id: 's1', name: '读取', input: 'src/styles/tokens.css', output: 'ok' },
          { id: 's2', name: '编辑', input: 'src/App.tsx', output: 'ok' },
        ],
        reply: '已完成浮动详情卡定位，并在窄窗口下默认隐藏，可通过 ⓘ 按钮随时呼出。详情见 src/App.tsx。',
        command: null,
        planned_file: 'src/App.tsx',
        changed_files: [
          {
            path: 'src/App.tsx',
            kind: 'M',
            plus: 14,
            minus: 5,
            hunks: [
              '@@ -12,7 +12,9 @@ export function App() {\n-  const [det, setDet] = useState(false)\n+  const [det, setDet] = useState(true)\n+  // < 1280px 由媒体查询收起\n   return <main />',
            ],
            selected: true,
            reviewed: false,
            comments: [],
          },
        ],
        elapsed: 38,
        denied: false,
        error: null,
        approval: null,
        native_session_id: null,
        snapshot_ref: 'refs/sonnet/checkpoints/turn-1001',
      },
    ],
    files: [
      {
        path: 'src/App.tsx',
        kind: 'M',
        plus: 14,
        minus: 5,
        hunks: [
          '@@ -12,7 +12,9 @@ export function App() {\n-  const [det, setDet] = useState(false)\n+  const [det, setDet] = useState(true)\n+  // < 1280px 由媒体查询收起\n   return <main />',
        ],
        selected: true,
        reviewed: false,
        comments: [],
      },
      {
        path: 'src/styles/theme.css',
        kind: 'A',
        plus: 22,
        minus: 0,
        hunks: ['@@ -0,0 +1,4 @@\n+/* 主题令牌 */\n+:root {\n+  --r: 6px;\n+}'],
        selected: true,
        reviewed: false,
        comments: [],
      },
    ],
    log: [
      {
        sha: '1e8d7b8c9a12',
        message: 'feat: integrate Windows runtime and Git modules',
        time: ago(45),
        files: [],
      },
    ],
    draft: '',
    refs: [],
    queue: [],
    commit_draft: '调整会话详情卡响应式显示',
    terminal: ['PowerShell 5.1', 'PS C:\\Projects\\Sonnet> '],
  }

  const taskAsk: Task = {
    id: '00000000-0000-4000-8000-000000000102',
    updated_at: ago(3),
    title: '升级 Vite 与构建配置',
    branch: 'sonnet/vite-config',
    dir: 'tree',
    state: 'ask',
    profile_id: codexId,
    model: 'GPT-5.4',
    mode: 'Ask',
    group: '今天',
    unread: true,
    elapsed: 12,
    started_at: ago(3),
    turns: [
      {
        id: '00000000-0000-4000-8000-000000001002',
        prompt: '检查并运行类型检查与构建脚本。',
        refs: [],
        profile_id: codexId,
        model: 'GPT-5.4',
        time: ago(3),
        state: 'ask',
        steps: [{ id: 's3', name: '读取', input: 'package.json', output: 'ok' }],
        reply: '准备执行构建验证命令，等待审批。',
        command: 'pnpm build',
        planned_file: null,
        changed_files: [],
        elapsed: 12,
        denied: false,
        error: null,
        approval: {
          id: 'req-preview-1',
          title: '运行命令：pnpm build',
          details: '工作目录：C:\\Projects\\Sonnet\n命令：pnpm build\n修改文件：无',
        },
        native_session_id: null,
        snapshot_ref: 'refs/sonnet/checkpoints/turn-1002',
      },
    ],
    files: [],
    log: [],
    draft: '',
    refs: [],
    queue: [],
    commit_draft: '',
    terminal: [],
  }

  return {
    workspaces: [
      {
        id: wsId,
        name: 'Sonnet',
        path: 'C:\\Projects\\Sonnet',
        tasks: [taskDone, taskAsk],
        notes: [
          {
            id: '00000000-0000-4000-8000-000000000201',
            title: '视觉还原清单',
            body_md: '## 检查项\n- 动态星浪背景与径向遮罩\n- 深浅两套主题对比度\n- 1440px / 1100px 窗口断点',
            edited_at: ago(90),
          },
        ],
        automations: [
          {
            id: '00000000-0000-4000-8000-000000000301',
            profile_id: claudeId,
            model: 'Sonnet 4.6',
            mode: 'ReadOnly',
            title: '每日代码健康检查',
            trigger: 'daily0900',
            prompt: '检查未提交改动与潜在类型错误，输出简洁摘要。',
            enabled: true,
            last_run: ago(120),
            runs: [taskDone.id],
          },
        ],
        history: taskDone.log,
      },
    ],
    profiles: [
      {
        id: claudeId,
        provider: 'claude_code',
        label: '工作号',
        models: ['Opus 4.6', 'Sonnet 4.6'],
        auth_strategy: 'isolated_home',
        isolated_home: 'C:\\Users\\demo\\AppData\\Local\\Sonnet\\profiles\\claude',
        plan: 'Claude Max 5x',
      },
      {
        id: codexId,
        provider: 'codex',
        label: '个人号',
        models: ['GPT-5.4', 'GPT-5.3-Codex'],
        auth_strategy: 'isolated_home',
        isolated_home: 'C:\\Users\\demo\\AppData\\Local\\Sonnet\\profiles\\codex',
        plan: 'ChatGPT Business',
      },
      {
        id: agyId,
        provider: 'antigravity',
        label: '默认',
        models: ['Gemini Helium High', 'Gemini Hydrogen Medium'],
        auth_strategy: 'isolated_home',
        isolated_home: 'C:\\Users\\demo\\AppData\\Local\\Sonnet\\profiles\\agy',
        plan: 'Google AI Pro',
      },
    ],
    detected: ['claude_code', 'codex', 'antigravity'],
    limits: [
      {
        profile_id: claudeId,
        kind: 'session',
        remaining_pct: 72,
        resets_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
        pace_pct: 64,
        recover_note: null,
      },
      {
        profile_id: claudeId,
        kind: 'weekly',
        remaining_pct: 58,
        resets_at: new Date(Date.now() + 4 * 86400_000).toISOString(),
        pace_pct: 52,
        recover_note: null,
      },
      {
        profile_id: codexId,
        kind: 'session',
        remaining_pct: 31,
        resets_at: new Date(Date.now() + 90 * 60_000).toISOString(),
        pace_pct: 50,
        recover_note: '+50% 还需 18 分钟',
      },
      {
        profile_id: codexId,
        kind: 'weekly',
        remaining_pct: 84,
        resets_at: new Date(Date.now() + 5 * 86400_000).toISOString(),
        pace_pct: 70,
        recover_note: null,
      },
      {
        profile_id: agyId,
        kind: 'session',
        remaining_pct: null,
        resets_at: null,
        pace_pct: null,
        recover_note: null,
      },
      {
        profile_id: agyId,
        kind: 'weekly',
        remaining_pct: null,
        resets_at: null,
        pace_pct: null,
        recover_note: null,
      },
    ],
    preferences: {
      onboarded: true,
      theme: 'dark',
      texture: 2,
      reduce_motion: false,
      default_mode: 'Auto',
      worktree: true,
      enter_to_send: true,
      hidden_details: ['git', 'load'],
      notify_done: true,
      notify_approval: true,
      quiet_start: null,
      quiet_end: null,
      editor: 'VS Code',
    },
    active_workspace: wsId,
    active_task: taskDone.id,
  }
}

export function createBrowserPreviewUsage(): UsageSample[] {
  return []
}

export { now }

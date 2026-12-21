import { isTauri } from "@tauri-apps/api/core";
import type {
  ApprovalMode,
  DesktopSnapshot,
  FileChange,
  LimitWindow,
  ProviderProfile,
  Reference,
  Task,
  TaskState,
  Turn,
  Workspace,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
import type { DetailItemDef, ParsedDiffLine, WorkbenchProps } from "./types";

export const DETAIL_ITEMS: DetailItemDef[] = [
  { key: "env", label: "环境", defaultOn: true },
  { key: "wt", label: "本地检出或工作树", defaultOn: true },
  { key: "editor", label: "在编辑器中打开", defaultOn: true },
  { key: "scripts", label: "项目脚本", defaultOn: true },
  { key: "branch", label: "分支与 PR", defaultOn: true },
  { key: "git", label: "Git 操作", defaultOn: false },
  { key: "repo", label: "仓库", defaultOn: true },
  { key: "changes", label: "更改", defaultOn: true },
  { key: "server", label: "服务器", defaultOn: true },
  { key: "auto", label: "自动化", defaultOn: true },
  { key: "rel", label: "会话关系", defaultOn: true },
  { key: "side", label: "侧聊", defaultOn: true },
  { key: "tasks", label: "智能体任务", defaultOn: true },
  { key: "limits", label: "用量限制", defaultOn: true },
  { key: "ctx", label: "上下文窗口", defaultOn: true },
  { key: "load", label: "机器负载", defaultOn: false },
];

export const DEFAULT_HIDDEN_DETAILS: string[] = DETAIL_ITEMS.filter(
  (d) => !d.defaultOn,
).map((d) => d.key);

export const APPROVAL_MODES: ApprovalMode[] = ["Auto", "Ask", "ReadOnly"];

export const APPROVAL_MODE_META: Record<
  ApprovalMode,
  { label: string; desc: string }
> = {
  Auto: { label: "自动批准 · Auto", desc: "直接执行命令和文件修改" },
  Ask: { label: "逐项审批 · Ask", desc: "执行前请求你的批准" },
  ReadOnly: { label: "只读 · ReadOnly", desc: "只允许读取和分析，禁止修改" },
};

export const SLASH_COMMANDS: ReadonlyArray<{ cmd: string; desc: string }> = [
  { cmd: "/review", desc: "审阅当前改动" },
  { cmd: "/test", desc: "运行测试并修复失败" },
  { cmd: "/explain", desc: "解释选中的文件" },
  { cmd: "/compact", desc: "压缩上下文" },
  { cmd: "/commit", desc: "生成提交信息并提交" },
];

export const STARTER_PROMPTS: ReadonlyArray<string> = [
  "解释这个仓库的结构",
  "给路由模块补充单元测试",
  "分析首页资源加载顺序，给出优化建议",
  "审阅还没提交的改动",
];

export const isNewTask = (task: Task | null): boolean =>
  !task || (task.state === "draft" && task.turns.length === 0);

export const basename = (path: string): string => {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
};

export const dirname = (path: string): string => {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx) : "";
};

export const refLabel = (ref: Reference, workspace: Workspace | null): string => {
  if (ref.kind === "file") return basename(ref.path);
  const note = workspace?.notes.find((n) => n.id === ref.id);
  return note ? note.title : ref.id;
};

export const diffTotals = (files: FileChange[]) => {
  let plus = 0;
  let minus = 0;
  for (const f of files) {
    plus += f.plus;
    minus += f.minus;
  }
  return { plus, minus };
};

export const fmtMmss = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
};

export const fmtDuration = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m} 分钟` : `${m} 分 ${String(r).padStart(2, "0")} 秒`;
};

export const tagClassForState = (state: TaskState): string => {
  switch (state) {
    case "run":
      return "t-run";
    case "ask":
      return "t-wait";
    case "wait":
      return "t-queue";
    case "done":
      return "t-done";
    case "failed":
      return "t-fail";
    case "paused":
    case "stop":
    case "closed":
    case "draft":
      return "t-pause";
  }
};

export const limitLevelClass = (pct: number | null): string => {
  if (pct === null) return "";
  if (pct < 15) return "low";
  if (pct < 35) return "mid";
  return "";
};

export const nextApprovalMode = (mode: ApprovalMode): ApprovalMode => {
  const idx = APPROVAL_MODES.indexOf(mode);
  return APPROVAL_MODES[(idx + 1) % APPROVAL_MODES.length];
};

export const findProfile = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
): ProviderProfile | null => {
  if (profileId) {
    const found = snapshot.profiles.find((p) => p.id === profileId);
    if (found) return found;
  }
  return snapshot.profiles[0] ?? null;
};

export const findLimitsForProfile = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
): { session: LimitWindow | null; weekly: LimitWindow | null } => {
  if (!profileId) return { session: null, weekly: null };
  const session =
    snapshot.limits.find(
      (l) => l.profile_id === profileId && l.kind === "session",
    ) ?? null;
  const weekly =
    snapshot.limits.find(
      (l) => l.profile_id === profileId && l.kind === "weekly",
    ) ?? null;
  return { session, weekly };
};

export const profileRemainingPct = (
  snapshot: DesktopSnapshot,
  profileId: string,
): number | null => {
  const { session, weekly } = findLimitsForProfile(snapshot, profileId);
  const vals = [session?.remaining_pct, weekly?.remaining_pct].filter(
    (v): v is number => typeof v === "number",
  );
  if (vals.length === 0) return null;
  return Math.min(...vals);
};

export const isProfileExhausted = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
): boolean => {
  if (!profileId) return false;
  const pct = profileRemainingPct(snapshot, profileId);
  return pct === 0;
};

export const resolveActiveModel = (
  task: Task | null,
  profile: ProviderProfile | null,
): string => {
  if (task?.model) return task.model;
  return profile?.models[0] ?? "";
};

export const getElapsedSeconds = (task: Task, nowMs: number): number => {
  if (task.state === "run" && task.started_at) {
    const started = Date.parse(task.started_at);
    if (!Number.isNaN(started)) {
      return Math.max(task.elapsed, Math.floor((nowMs - started) / 1000));
    }
  }
  return task.elapsed;
};

export const generateCommitMessage = (files: FileChange[]): string => {
  const selected = files.filter((f) => f.selected);
  const target = selected.length > 0 ? selected : files;
  if (target.length === 0) return "";
  const added = target.filter((f) => f.kind === "A").length;
  const deleted = target.filter((f) => f.kind === "D").length;
  const prefix =
    added === target.length
      ? "feat"
      : deleted === target.length
        ? "chore"
        : "refactor";
  const names = target
    .slice(0, 3)
    .map((f) => basename(f.path))
    .join(", ");
  const more = target.length > 3 ? ` 等 ${target.length} 个文件` : "";
  return `${prefix}: 更新 ${names}${more}`;
};

export const formatDisplayTime = (iso: string): string => {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  if (d.getFullYear() === now.getFullYear()) return `${mo}-${da} ${hh}:${mm}`;
  return `${d.getFullYear()}-${mo}-${da} ${hh}:${mm}`;
};

export const isOverlayOpen = (): boolean =>
  typeof document !== "undefined" &&
  Boolean(
    document.querySelector(
      '.scrim.show, [role="dialog"], [role="menu"], .pal.show',
    ),
  );

export const asBoolOrVoid = (value: unknown): boolean | void =>
  typeof value === "boolean" ? value : undefined;

const DIFF_HEADER_RE =
  /^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files |GIT binary patch)/;

export const parseDiffLines = (hunks: string[]): ParsedDiffLine[] => {
  const lines: ParsedDiffLine[] = [];
  let oldLn = 0;
  let newLn = 0;
  let inHunk = false;

  for (const hunk of hunks) {
    const rawLines = hunk.replace(/\r\n/g, "\n").split("\n");
    for (const raw of rawLines) {
      if (raw.startsWith("@@")) {
        inHunk = true;
        const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
        if (match) {
          oldLn = Number(match[1]);
          newLn = Number(match[2]);
        }
        lines.push({ kind: "@", oldLine: "", newLine: "", text: raw });
      } else if (
        DIFF_HEADER_RE.test(raw) &&
        (!inHunk || raw.startsWith("diff --git "))
      ) {
        inHunk = false;
      } else if (raw.startsWith("+")) {
        if (!inHunk) continue;
        lines.push({
          kind: "+",
          oldLine: "",
          newLine: newLn > 0 ? String(newLn++) : "",
          text: raw.slice(1),
        });
      } else if (raw.startsWith("-")) {
        if (!inHunk) continue;
        lines.push({
          kind: "-",
          oldLine: oldLn > 0 ? String(oldLn++) : "",
          newLine: "",
          text: raw.slice(1),
        });
      } else if (inHunk || raw.trim().length > 0) {
        if (!inHunk && raw.startsWith("\\ No newline")) continue;
        const text = raw.startsWith(" ") ? raw.slice(1) : raw;
        lines.push({
          kind: " ",
          oldLine: oldLn > 0 ? String(oldLn++) : "",
          newLine: newLn > 0 ? String(newLn++) : "",
          text,
        });
      }
    }
  }
  return lines;
};

export const guessLangFromPath = (path: string): string => {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    mjs: "javascript",
    cjs: "javascript",
    rs: "rust",
    json: "json",
    css: "css",
    scss: "scss",
    html: "html",
    md: "markdown",
    toml: "toml",
    yaml: "yaml",
    yml: "yaml",
    sh: "bash",
    ps1: "powershell",
    py: "python",
    sql: "sql",
    go: "go",
  };
  return map[ext] ?? "text";
};

export const reconstructFileFromHunks = (file: FileChange): string => {
  const parsed = parseDiffLines(file.hunks);
  if (parsed.length === 0) return "";
  return parsed
    .filter((l) => l.kind !== "-" && l.kind !== "@")
    .map((l) => l.text)
    .join("\n");
};

/** Honest 2-line couplet derived strictly from real turn state & file counts. */
export const deriveCouplet = (turn: Turn): [string, string] | null => {
  if (turn.state !== "done" || turn.error) return null;
  const count = turn.changed_files.length;
  if (count > 0) {
    const first = basename(turn.changed_files[0].path);
    const line1 =
      count === 1
        ? `${first} 已更新，等待审阅。`
        : `${first} 等 ${count} 个文件已更新，等待审阅。`;
    const totals = diffTotals(turn.changed_files);
    return [line1, `本轮变更 +${totals.plus} −${totals.minus}，未运行额外检查。`];
  }
  return ["这一轮未改动文件。", `耗时 ${fmtDuration(turn.elapsed)}，可继续追问或审阅。`];
};

/** Match file paths mentioned in reply text so users can click to open Code Split. */
export const FILE_PATH_REGEX =
  /((?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}|(?:index\.html|vite\.config\.ts|package\.json|tsconfig\.json|Cargo\.toml|SPEC\.md))/g;

/** Count commits created after a given turn index (best effort from task log & snapshot). */
export const estimateRollbackStats = (task: Task, turnIndex: number) => {
  const removedTurns = Math.max(1, task.turns.length - turnIndex);
  const removedCommits = task.log.filter((c) => {
    const targetTime = task.turns[turnIndex]?.time;
    return targetTime ? c.time >= targetTime : false;
  }).length;
  return { removedTurns, removedCommits };
};

export const estimateContextPct = (task: Task): number =>
  Math.min(92, 8 + task.turns.length * 10);

export const collectKnownFiles = (
  task: Task | null,
  workspace: Workspace | null,
): string[] => {
  const set = new Set<string>();
  if (task) {
    for (const f of task.files) set.add(f.path);
    for (const tn of task.turns) {
      for (const f of tn.changed_files) set.add(f.path);
      if (tn.planned_file) set.add(tn.planned_file);
    }
  }
  if (workspace) {
    for (const t of workspace.tasks) {
      for (const f of t.files) set.add(f.path);
    }
  }
  return Array.from(set);
};

export const resolveThemeMode = (): "dark" | "light" => {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "light") return "light";
    if (attr === "dark") return "dark";
  }
  return "dark";
};

export const invokeStopTurn = async (
  props: WorkbenchProps,
  taskId: string,
  turnId: string,
): Promise<boolean> => {
  if (props.onStop) {
    const res = asBoolOrVoid(await props.onStop(taskId, turnId));
    return res !== false;
  }
  if (isTauri()) {
    await desktop.stop(taskId, turnId);
    await props.refreshTask(taskId);
    return true;
  }
  props.notify("当前环境不支持停止任务");
  return false;
};

export const invokeApprove = async (
  props: WorkbenchProps,
  taskId: string,
  turnId: string,
  requestId: string,
  decision: "allow_once" | "allow_session" | "deny",
): Promise<boolean> => {
  if (props.onApprove) {
    const res = asBoolOrVoid(
      await props.onApprove(taskId, turnId, requestId, decision),
    );
    return res !== false;
  }
  if (isTauri()) {
    await desktop.approve(taskId, turnId, requestId, decision);
    await props.refreshTask(taskId);
    return true;
  }
  props.notify("当前环境不支持审批操作");
  return false;
};

export const invokeRollback = async (
  props: WorkbenchProps,
  taskId: string,
  turnId: string,
): Promise<boolean> => {
  if (props.onRollback) {
    const res = asBoolOrVoid(await props.onRollback(taskId, turnId));
    return res === true;
  }
  if (isTauri()) {
    await desktop.rollback(taskId, turnId);
    await props.refreshTask(taskId);
    return true;
  }
  props.notify("当前环境不支持回滚转折点");
  return false;
};

export const invokeOpenExternal = async (
  props: WorkbenchProps,
  taskId: string,
  target: "editor" | "folder",
): Promise<void> => {
  if (props.onOpenExternal) {
    await props.onOpenExternal(taskId, target);
    return;
  }
  if (isTauri()) {
    await desktop.openExternal(taskId, target);
    return;
  }
  props.notify(
    target === "editor" ? "请在桌面端打开外部编辑器" : "请在桌面端打开文件夹",
  );
};

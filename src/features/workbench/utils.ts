import { accountStateLabel, accountStatus, profileModels } from "../../ipc/accounts";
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
import { pruneTurnFeedback } from "./feedback";
import { providerNames } from "../context";
import {
  APPROVAL_MODE_DESC,
  APPROVAL_MODE_LABEL,
  providerSupportsMode,
  unsupportedModeReason,
} from "../../state/approvalModes";
import type { DetailItemDef, ParsedDiffLine, WorkbenchProps } from "./types";

/**
 * 会话详情卡可选显示项——唯一一份（设置页与卡片右键菜单共用）。
 * 每一项只在有真实数据时渲染；「环境」没有真实来源，已移除（旧偏好里的 env 键会被忽略）。
 */
export const DETAIL_ITEMS: DetailItemDef[] = [
  { key: "wt", label: "本地检出或工作树", defaultOn: true },
  { key: "editor", label: "在编辑器中打开", defaultOn: false },
  { key: "scripts", label: "项目脚本", defaultOn: true },
  { key: "branch", label: "分支与 PR", defaultOn: true },
  { key: "git", label: "Git 操作", defaultOn: false },
  { key: "repo", label: "仓库", defaultOn: false },
  { key: "changes", label: "更改", defaultOn: true },
  { key: "server", label: "服务器", defaultOn: false },
  { key: "auto", label: "自动化", defaultOn: false },
  { key: "rel", label: "会话关系", defaultOn: true },
  { key: "side", label: "旁聊", defaultOn: false },
  { key: "tasks", label: "智能体任务", defaultOn: false },
  { key: "limits", label: "用量限制", defaultOn: true },
  { key: "ctx", label: "上下文窗口", defaultOn: true },
  { key: "load", label: "机器负载", defaultOn: false },
];

export const DEFAULT_HIDDEN_DETAILS: string[] = DETAIL_ITEMS.filter(
  (d) => !d.defaultOn,
).map((d) => d.key);

/** Shift Tab 循环顺序：权限四档由严到松，再到计划；完全访问不进循环（见 nextApprovalMode）。 */
export const APPROVAL_MODES: ApprovalMode[] = ["ReadOnly", "Ask", "Auto", "Plan", "FullAccess"];

export const APPROVAL_MODE_META: Record<
  ApprovalMode,
  { label: string; desc: string; warning?: boolean }
> = {
  ReadOnly: { label: APPROVAL_MODE_LABEL.ReadOnly, desc: APPROVAL_MODE_DESC.ReadOnly },
  Ask: { label: APPROVAL_MODE_LABEL.Ask, desc: APPROVAL_MODE_DESC.Ask },
  Auto: { label: APPROVAL_MODE_LABEL.Auto, desc: APPROVAL_MODE_DESC.Auto },
  Plan: { label: APPROVAL_MODE_LABEL.Plan, desc: APPROVAL_MODE_DESC.Plan },
  FullAccess: { label: APPROVAL_MODE_LABEL.FullAccess, desc: APPROVAL_MODE_DESC.FullAccess, warning: true },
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
  if(ref.kind==="attachment")return ref.name;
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

export const supportsMode = (profile: ProviderProfile | null, mode: ApprovalMode): boolean =>
  providerSupportsMode(profile?.provider, mode);

/**
 * 账号不支持某模式时的说明（按模式区分；给了账号就写明提供方和原因）。
 * 模型选择器只传 mode（账号组置灰提示），保持原来的短句不变。
 */
export const unsupportedModeHint = (mode: ApprovalMode, profile?: ProviderProfile | null): string =>
  profile
    ? unsupportedModeReason(mode, providerNames[profile.provider])
    : mode === "ReadOnly"
      ? "当前账号不支持只读"
      : mode === "Plan"
        ? "当前账号不支持计划模式"
        : "当前账号不支持";

/**
 * Shift Tab 循环：只读 → 逐项审批 → 自动审批 → 计划 → 回到只读，跳过该账号不支持的。
 * 完全访问风险高，只能在权限开关里显式点选，不进入循环；当前是完全访问时按一次回到最严的一档。
 */
export const nextApprovalMode = (mode: ApprovalMode, profile: ProviderProfile | null): ApprovalMode => {
  const modes = APPROVAL_MODES.filter((candidate) => candidate !== "FullAccess" && supportsMode(profile, candidate));
  return modes[(modes.indexOf(mode) + 1) % modes.length];
};

export const findProfile = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
): ProviderProfile | null => {
  if (profileId) {
    return snapshot.profiles.find((p) => p.id === profileId) ?? null;
  }
  return null;
};

const LIMIT_MAX_AGE_MS = 10 * 60_000;

export function limitExpiresAt(limit: LimitWindow): number {
  if (limit.error || limit.remaining_pct == null) return NaN;
  const measured = Date.parse(limit.checked_at ?? "");
  const reset = limit.resets_at ? Date.parse(limit.resets_at) : Infinity;
  return Math.min(measured + LIMIT_MAX_AGE_MS + 1, reset);
}

function effectiveLimit(limit: LimitWindow, now: number): boolean {
  return Date.parse(limit.checked_at ?? "") <= now && limitExpiresAt(limit) > now;
}

function modelLimits(
  snapshot: DesktopSnapshot,
  profileId: string | null,
  model?: string | null,
): LimitWindow[] {
  if (!profileId || !model) return [];
  const now = Date.now();
  return snapshot.limits.filter((limit) => {
    if (limit.profile_id !== profileId || !effectiveLimit(limit, now)) return false;
    switch (limit.pool_id) {
      case "codex":
      case "codex/primary":
      case "codex/secondary":
      case "claude":
        return true;
      case "gemini":
      case "gemini-weekly":
      case "gemini-5h":
        return model.startsWith("gemini-");
      case "3p-weekly":
      case "3p-5h":
        return /^(claude|gpt)-/.test(model);
      default:
        return false;
    }
  });
}

export const findLimitsForProfile = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
  model?: string | null,
): { session: LimitWindow | null; weekly: LimitWindow | null } => {
  const limits = modelLimits(snapshot, profileId, model);
  const session = limits.find(limit => limit.kind === "session") ?? null;
  const weekly = limits.find(limit => limit.kind === "weekly") ?? null;
  return { session, weekly };
};

export const profileRemainingPct = (
  snapshot: DesktopSnapshot,
  profileId: string,
  model?: string | null,
): number | null => {
  const vals = modelLimits(snapshot, profileId, model).map((limit) => limit.remaining_pct!);
  if (vals.length === 0) return null;
  return Math.min(...vals);
};

export function modelQuotaBlockReason(
  snapshot: DesktopSnapshot,
  profileId: string,
  model: string,
): string | undefined {
  const depleted = modelLimits(snapshot, profileId, model).filter((limit) => limit.remaining_pct === 0);
  if (!depleted.length) return;
  const reset = depleted.every((limit) => limit.resets_at)
    ? new Date(Math.max(...depleted.map((limit) => Date.parse(limit.resets_at!))))
    : null;
  return reset
    ? `额度已用完，${reset.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 恢复`
    : "额度已用完";
}

export function accountModelBlockReason(profile: ProviderProfile, mode: ApprovalMode) {
  if (!supportsMode(profile, mode)) return unsupportedModeHint(mode, profile);
  const status = accountStatus(profile.id);
  if (isTauri() && status?.state !== "connected") return accountStateLabel(status);
}

export function accountModelTarget(
  snapshot: DesktopSnapshot,
  profile: ProviderProfile,
  task: Task,
  requestedModel?: string,
): { model: string; label: string; mode: ApprovalMode; reason?: never } | { model?: never; reason: string } {
  const { mode } = effectiveMode(task, profile, task.mode);
  const blocked = accountModelBlockReason(profile, mode);
  if (blocked) return { reason: blocked };
  const models = profileModels(profile);
  const target = requestedModel === undefined
    ? models.find(({ id }) => !modelQuotaBlockReason(snapshot, profile.id, id))
    : models.find(({ id }) => id === requestedModel);
  if (!target) {
    return {
      reason: models.length && requestedModel === undefined
        ? "此账号的可选模型额度均已用完"
        : "目标账号没有所选模型",
    };
  }
  const reason = modelQuotaBlockReason(snapshot, profile.id, target.id);
  return reason ? { reason } : { model: target.id, label: target.label, mode };
}

/**
 * 账号剩余额度的一行中文摘要：「5 小时 72% · 本周 58%」。
 * 窗口名按 kind 取（不显示 session / weekly 原始枚举）；同一 kind 有多个额度池时（Antigravity 的 Gemini / Claude 与 GPT），
 * 用后端标签的池名区分，如「Gemini 5 小时 80%」。
 */
export const limitSummary = (limits: LimitWindow[]): string => {
  const now = Date.now();
  const known = limits.filter((limit) => effectiveLimit(limit, now));
  const name = (limit: LimitWindow) =>
    limit.kind === "session" ? "5 小时" : limit.kind === "weekly" ? "本周" : (limit.label?.split(" · ").at(-1) ?? "额度");
  return known
    .map((limit) => {
      const shared = known.filter((other) => other.kind === limit.kind).length > 1;
      const pool = shared ? limit.label?.split(" · ")[0] : undefined;
      return `${pool ? `${pool} ` : ""}${name(limit)} ${limit.remaining_pct}%`;
    })
    .join(" · ");
};

export const isProfileExhausted = (
  snapshot: DesktopSnapshot,
  profileId: string | null,
  model?: string | null,
): boolean => {
  if (!profileId) return false;
  const pct = profileRemainingPct(snapshot, profileId, model);
  return pct === 0;
};

export const resolveActiveModel = (
  task: Task | null,
  profile: ProviderProfile | null,
): string => {
  if (task?.model) return task.model;
  return profile ? (profileModels(profile)[0]?.id ?? "") : "";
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

/** 工具名是否是「执行命令」类步骤（与 TurnItem 的 stepVerb 同一套规则）。 */
export const isCommandStep = (name: string): boolean =>
  /bash|shell|command|exec|terminal|run_?cmd|命令|终端/i.test(name);

/**
 * 折叠头展开后的一句话摘要，只取本轮真实数据：命令步骤数、改动文件数、其余步骤数。
 * 例：「运行 2 条命令，改了 1 个文件」。没有任何步骤和改动时返回 null。
 */
export const summarizeTurnWork = (turn: Turn): string | null => {
  const commands = turn.steps.filter((step) => isCommandStep(step.name)).length;
  const files = turn.changed_files.length;
  const others = turn.steps.length - commands;
  const parts: string[] = [];
  if (commands > 0) parts.push(`运行 ${commands} 条命令`);
  if (files > 0) parts.push(`改了 ${files} 个文件`);
  if (others > 0) parts.push(`${parts.length ? "另有" : "执行了"} ${others} 个步骤`);
  return parts.length ? parts.join("，") : null;
};

/**
 * 发送时后端真正使用的审批模式（ade-core sessions/engine.rs：旁聊在 Codex 下强制只读，其他提供方强制逐项审批）。
 * 返回 reason 时输入框锁定权限胶囊并显示原因，不让用户选一个不会生效的模式。
 */
export const effectiveMode = (
  task: Task | null,
  profile: ProviderProfile | null,
  selected: ApprovalMode,
): { mode: ApprovalMode; reason: string | null } => {
  if (task?.kind !== "side") return { mode: selected, reason: null };
  return profile?.provider === "codex"
    ? { mode: "ReadOnly", reason: "旁聊只回答问题，不改文件：Codex 下固定为只读沙箱" }
    : { mode: "Ask", reason: "旁聊只回答问题，不改文件：该提供方没有只读沙箱，固定为逐项审批" };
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

export const estimateContextPct = (task: Task) => {
  const usage = task.context_usage;
  const latest = task.turns.at(-1);
  const measuredIndex = task.turns.findIndex((turn) => turn.id === usage?.turn_id);
  const measuredTurn = task.turns[measuredIndex];
  if (
    !usage || usage.window_tokens <= 0 || !measuredTurn || !latest ||
    latest.profile_id !== measuredTurn.profile_id || latest.model !== measuredTurn.model ||
    task.profile_id !== latest.profile_id || task.model !== latest.model
  ) {
    return { percent: null, used: null, window: null, estimated: false };
  }
  const estimated = latest.id !== usage.turn_id;
  const extraBytes = estimated
    ? task.turns.slice(measuredIndex + 1).reduce(
        (size, turn) => size + new TextEncoder().encode(turn.prompt + turn.reply).length,
        0,
      )
    : 0;
  const used = usage.used_tokens + Math.ceil(extraBytes / 4);
  const window = usage.window_tokens;
  return { percent: Math.min(100, Math.round((used * 100) / window)), used, window, estimated };
};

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

export const invokeStopTurn = async (
  props: WorkbenchProps,
  taskId: string,
  turnId: string,
  waiting = false,
): Promise<boolean> => {
  if (props.onStop) {
    const res = asBoolOrVoid(await props.onStop(taskId, turnId, waiting));
    return res !== false;
  }
  if (isTauri()) {
    if (waiting) await desktop.cancelWaitingTurn(taskId, turnId);
    else await desktop.stop(taskId, turnId);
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
  decision: import("../../ipc").ApprovalDecision,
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
  mode: import("./types").RollbackMode,
  revision?: string,
): Promise<boolean> => {
  if (props.onRollback) {
    const res = asBoolOrVoid(await props.onRollback(taskId, turnId, mode, revision));
    return res === true;
  }
  if (isTauri()) {
    const updated = await desktop.rollback(taskId, turnId, mode, revision);
    if (updated.id === taskId) {
      pruneTurnFeedback(
        taskId,
        updated.turns.map((turn) => turn.id),
      );
    }
    await props.refreshTask(taskId);
    return true;
  }
  props.notify("当前环境不支持回滚转折点");
  return false;
};

export function openRollbackMenu(
  props: WorkbenchProps,
  anchor: HTMLElement,
  task: Task,
  index: number,
) {
  const turn = task.turns[index];
  if (!turn) return;
  const { removedTurns, removedCommits } = estimateRollbackStats(task, index);
  const start = `移除最近 ${removedTurns} 轮对话，并将本轮指令和引用放回输入框。`;
  const actions = [
    { mode: "conversation", label: "仅回滚对话", body: start, danger: true },
    {
      mode: "files",
      label: "回滚文件和对话",
      body: `恢复 ${task.branch || "当前目录"} 的工作区、暂存区和分支提交，涉及最近 ${removedCommits} 条会话提交。${start}`,
      danger: true,
    },
    {
      mode: "fork",
      label: "从此转折点分叉",
      body: "以当时的文件和对话创建新的会话及独立工作树，本轮指令会放入新会话的输入框。",
      danger: false,
    },
  ] as const;
  props.menu(anchor, actions.map(({ mode, label, body, danger }) => ({
    label,
    danger,
    disabled: mode !== "conversation" && !turn.snapshot_ref,
    run: async () => {
      try {
        const preview = isTauri() ? await desktop.rollbackPreview(task.id, turn.id, mode) : null;
        const summary = preview && mode === "files"
          ? `恢复 ${preview.branch ?? "当前分支"} 的工作区和暂存区，涉及 ${preview.files.length} 个文件与 ${preview.commits} 条提交。移除最近 ${preview.rounds} 轮对话。本轮指令和引用会放回输入框。`
          : preview && mode === "conversation"
            ? `移除最近 ${preview.rounds} 轮对话，并将本轮指令和引用放回输入框。`
            : body;
        const paths = preview && preview.files.length > 0 ? `\n${preview.files.slice(0, 6).join("\n")}${preview.files.length > 6 ? `\n另有 ${preview.files.length - 6} 个文件` : ""}` : "";
        if (!(await props.confirm(label, mode === "files" ? summary + paths : summary, label, danger))) return;
        if (await invokeRollback(props, task.id, turn.id, mode, preview?.revision)) {
          props.notify(mode === "fork" ? "已创建分叉会话" : "已回滚，指令已放回输入框");
        }
      } catch (error) {
        props.reportError(error);
      }
    },
  })));
}

export const invokeOpenExternal = async (
  props: WorkbenchProps,
  taskId: string,
  target: "editor" | "folder",
  path?: string,
  line?: number,
): Promise<void> => {
  if (props.onOpenExternal) {
    await props.onOpenExternal(taskId, target, path, line);
    return;
  }
  if (isTauri()) {
    await desktop.openExternal(taskId, target, path, line);
    return;
  }
  props.notify(
    target === "editor" ? "请在桌面端打开外部编辑器" : "请在桌面端打开文件夹",
  );
};

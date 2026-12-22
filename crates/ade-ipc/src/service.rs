use crate::{
    DesktopSnapshot, DiscardStatus, GitBranchRef, GitChange, GitCommit, GitFileAction,
    GitReviewScope, MergePreview, Preferences, RollbackPreview, SendResult, TaskEdit,
    TerminalOutputEvent, WorkspaceEdit, EVENT_NAME, TERMINAL_EVENT_NAME,
};
use ade_core::{
    git::{self, MergePlan, Worktree},
    providers::{Mode, Protocol, ProviderKind, SessionConfig},
    runtime::{Cancellation, Cli, CommandSpec, PtySize, Terminal},
    sessions::{retain_review, Finish, SendOutcome, SessionStore, TurnChanges},
    strip_verbatim, ApprovalDecision, ApprovalMode, ApprovalRequest, ApprovalRule, AuthStrategy,
    ChangeKind, Commit, CoreEvent, FileChange, Provider, ProviderProfile, SendInput, Task, TaskDir,
    TaskKind, TaskState, ToolCall, UsageSample, Workspace,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env, fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::{mpsc, oneshot, Mutex},
    time::sleep,
};
use uuid::Uuid;

#[path = "accounts.rs"]
pub mod accounts;

#[path = "context.rs"]
mod context;
#[path = "scheduler.rs"]
mod scheduler;
#[path = "usage.rs"]
mod usage;
const PREFERENCES_KEY: &str = "preferences";
const WORKTREES_KEY: &str = "worktrees";
const TASK_OPTIONS_KEY: &str = "task_options";
const MAX_LIST_FILES: usize = 500;
const MAX_SCAN_FILES: usize = 50_000;
const MAX_READ_BYTES: u64 = 1024 * 1024;
const MAX_DIFF_BYTES: usize = 128 * 1024;
const MAX_STDERR_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingTaskOptions {
    profile_id: Option<Uuid>,
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    mode: ApprovalMode,
    dir: TaskDir,
}

#[derive(Debug, Default, Clone)]
struct ActiveView {
    workspace_id: Option<Uuid>,
    task_id: Option<Uuid>,
    visible: bool,
}

enum TurnControl {
    Stop,
    StopAndAdvance,
    Steer {
        promote: bool,
        message: ade_core::QueuedPrompt,
        reply: oneshot::Sender<Result<()>>,
    },
    Approve {
        request_id: String,
        answer: RequestAnswer,
        reply: oneshot::Sender<Result<()>>,
    },
}

enum RequestAnswer {
    Approval(ApprovalDecision),
    Input(Option<BTreeMap<String, Vec<String>>>),
}

struct PendingRequest {
    raw_id: Value,
    rule: Option<(ApprovalRule, String)>,
}

struct DiscardEntry {
    token: Uuid,
    discard: git::Discard,
}

struct RunningTurn {
    turn_id: Uuid,
    cancellation: Cancellation,
    control: mpsc::UnboundedSender<TurnControl>,
}

struct TerminalEntry {
    cancellation: Cancellation,
    writer: Arc<StdMutex<Box<dyn Write + Send>>>,
    terminal: Arc<StdMutex<Terminal>>,
}

/// 会话内临时放行的审批记录，按 task 分组。
type SessionApprovals = HashMap<Uuid, HashSet<(Uuid, PathBuf, String)>>;

struct Inner {
    #[cfg(test)]
    native_cli: std::sync::atomic::AtomicBool,
    shutting_down: std::sync::atomic::AtomicBool,
    store: SessionStore,
    data_dir: PathBuf,
    app: Option<AppHandle>,
    active: Mutex<ActiveView>,
    turns: Mutex<HashMap<Uuid, RunningTurn>>,
    session_approvals: Mutex<SessionApprovals>,
    terminals: Mutex<HashMap<Uuid, TerminalEntry>>,
    discards: Mutex<HashMap<Uuid, DiscardEntry>>,
    merges: Mutex<HashMap<Uuid, (Uuid, MergePlan)>>,
    git_mutations: Mutex<()>,
    worktrees: Mutex<HashMap<Uuid, Worktree>>,
    task_options: Mutex<HashMap<Uuid, PendingTaskOptions>>,
    accounts: Mutex<accounts::Accounts>,
    usage_limits: Mutex<usage::LimitCache>,
    usage_refresh: Mutex<()>,
    child_slots: tokio::sync::Semaphore,
}

#[derive(Clone)]
pub struct DesktopService {
    inner: Arc<Inner>,
}

pub fn default_data_dir() -> PathBuf {
    if let Some(dir) = env::var_os("SONNET_TEST_DATA_DIR").filter(|s| !s.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(local) = env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
        return PathBuf::from(local).join("Sonnet");
    }
    env::temp_dir().join("sonnet")
}

fn provider_kind(provider: Provider) -> ProviderKind {
    match provider {
        Provider::Codex => ProviderKind::Codex,
        Provider::Antigravity => ProviderKind::Antigravity,
        Provider::Pi => ProviderKind::Pi,
    }
}

fn protocol_mode(mode: ApprovalMode) -> Mode {
    match mode {
        ApprovalMode::Auto => Mode::Auto,
        ApprovalMode::Ask => Mode::Ask,
        ApprovalMode::ReadOnly => Mode::ReadOnly,
        ApprovalMode::Plan => Mode::Plan,
    }
}

fn detect_providers() -> Vec<Provider> {
    [Provider::Codex, Provider::Antigravity, Provider::Pi]
        .into_iter()
        .filter(|p| provider_kind(*p).executable().is_ok())
        .collect()
}

fn to_git_change(c: git::Change) -> GitChange {
    GitChange {
        path: c.path,
        index: c.index.to_string(),
        worktree: c.worktree.to_string(),
    }
}

fn to_git_commit(c: git::Commit) -> GitCommit {
    GitCommit {
        id: c.id,
        timestamp: c.timestamp,
        subject: c.subject,
    }
}

fn count_diff_lines(diff: &str) -> (u32, u32) {
    let mut plus = 0u32;
    let mut minus = 0u32;
    let mut in_hunk = false;
    for line in diff.lines() {
        if line.starts_with("diff --git ") {
            in_hunk = false;
            continue;
        }
        if line.starts_with("@@ ") {
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        if line.starts_with('+') {
            plus = plus.saturating_add(1);
        } else if line.starts_with('-') {
            minus = minus.saturating_add(1);
        }
    }
    (plus, minus)
}

fn truncate_diff(mut diff_text: String) -> String {
    if diff_text.len() > MAX_DIFF_BYTES {
        let mut end = MAX_DIFF_BYTES;
        while end > 0 && !diff_text.is_char_boundary(end) {
            end -= 1;
        }
        diff_text.truncate(end);
        diff_text.push_str("\n... (diff 已截断，超过 128 KB)\n");
    }
    diff_text
}

fn summarize_change(change: git::Change, patch: String) -> FileChange {
    let kind = if change.index == '?' || change.index == 'A' || change.worktree == 'A' {
        ChangeKind::A
    } else if change.index == 'D' || change.worktree == 'D' {
        ChangeKind::D
    } else {
        ChangeKind::M
    };
    let (plus, minus) = count_diff_lines(&patch);
    FileChange {
        path: PathBuf::from(change.path),
        kind,
        plus,
        minus,
        hunks: if patch.is_empty() {
            Vec::new()
        } else {
            vec![truncate_diff(patch)]
        },
        selected: true,
        reviewed: false,
        comments: Vec::new(),
    }
}

fn collect_file_changes(root: &Path) -> Result<Vec<FileChange>> {
    let repo = git::discover(root)?;
    git::changes(root)?
        .into_iter()
        .map(|change| {
            let patch = git::worktree_diff(root, repo.head.as_deref(), &change)?;
            Ok(summarize_change(change, patch))
        })
        .collect()
}

fn collect_turn_changes(
    root: &Path,
    before: Option<&git::Checkpoint>,
) -> Result<Option<TurnChanges>> {
    let repo = match git::discover(root) {
        Ok(repo) => repo,
        Err(error) if is_non_git_error(&error) => return Ok(None),
        Err(error) => return Err(error),
    };
    let files = collect_file_changes(root)?;
    let mut changes = TurnChanges {
        files,
        changed_files: Vec::new(),
        end_snapshot_ref: None,
    };
    if let Some(before) = before {
        ensure!(repo.root == before.repository.root, "工作目录已变化");
        let end = git::checkpoint(root)?;
        changes.changed_files = git::checkpoint_changes(root, before, &end)?
            .into_iter()
            .map(|change| {
                let patch =
                    git::range_diff(root, &before.files_tree, &end.files_tree, &change, false)?;
                Ok(summarize_change(change, patch))
            })
            .collect::<Result<_>>()?;
        changes.end_snapshot_ref = Some(end.reference);
    }
    Ok(Some(changes))
}

fn is_reparse_point(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn validate_relative_path(rel: &str) -> Result<PathBuf> {
    ensure!(!rel.is_empty() && !rel.contains('\0'), "文件路径无效");
    let path = Path::new(rel);
    ensure!(!path.is_absolute(), "禁止访问绝对路径");
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                ensure!(
                    !s.eq_ignore_ascii_case(".git") && !s.eq_ignore_ascii_case(".ade-worktrees"),
                    "禁止访问受保护目录"
                );
                normalized.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::Prefix(_) | Component::RootDir => {
                bail!("禁止访问工作区之外的路径")
            }
        }
    }
    ensure!(!normalized.as_os_str().is_empty(), "文件路径无效");
    Ok(normalized)
}

pub(crate) fn resolve_safe_dir(root: &Path, rel: &str) -> Result<PathBuf> {
    let base = root.canonicalize().context("工作区目录不可访问")?;
    let safe_rel = validate_relative_path(rel)?;
    let mut cur = base.clone();
    for part in safe_rel.components() {
        cur.push(part);
        let meta = fs::symlink_metadata(&cur).context("目录不存在")?;
        ensure!(!is_reparse_point(&meta), "禁止访问符号链接或重解析点");
    }
    let meta = fs::symlink_metadata(&cur).context("目录不存在")?;
    ensure!(meta.is_dir(), "目标不是目录");
    let canonical = cur.canonicalize().context("目录不可访问")?;
    ensure!(canonical.starts_with(&base), "禁止访问工作区之外的路径");
    Ok(canonical)
}

pub(crate) fn resolve_safe_file(root: &Path, rel: &str) -> Result<PathBuf> {
    let base = root.canonicalize().context("工作区目录不可访问")?;
    let safe_rel = validate_relative_path(rel)?;
    let mut cur = base.clone();
    for part in safe_rel.components() {
        cur.push(part);
        let meta = fs::symlink_metadata(&cur).context("文件不存在")?;
        ensure!(!is_reparse_point(&meta), "禁止访问符号链接或重解析点");
    }
    let meta = fs::symlink_metadata(&cur).context("文件不存在")?;
    ensure!(meta.is_file(), "目标不是普通文件");
    let canonical = cur.canonicalize().context("文件不可访问")?;
    ensure!(canonical.starts_with(&base), "禁止访问工作区之外的路径");
    Ok(canonical)
}

fn walk_files(root: &Path, query: &str) -> Result<Vec<String>> {
    let base = strip_verbatim(root.canonicalize().context("工作区目录不可访问")?);
    let needle = query.trim().to_ascii_lowercase();
    let mut out = Vec::new();
    let mut scanned = 0usize;
    let mut stack = vec![base.clone()];
    while let Some(dir) = stack.pop() {
        if scanned >= MAX_SCAN_FILES {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
            if scanned >= MAX_SCAN_FILES {
                break;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if is_reparse_point(&meta) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if meta.is_dir() {
                if matches!(
                    name.to_ascii_lowercase().as_str(),
                    ".git" | ".ade-worktrees" | "node_modules" | "target" | ".next" | "dist"
                ) {
                    continue;
                }
                children.push(path);
            } else if meta.is_file() {
                scanned += 1;
                if let Ok(rel) = path.strip_prefix(&base) {
                    let s = rel.to_string_lossy().replace('\\', "/");
                    if needle.is_empty() || s.to_ascii_lowercase().contains(&needle) {
                        out.push(s);
                    }
                }
            }
        }
        children.sort();
        for child in children.into_iter().rev() {
            stack.push(child);
        }
    }
    out.sort();
    out.truncate(MAX_LIST_FILES);
    Ok(out)
}

fn normalize_rel_str(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn exit_failure(stderr: &str, exit: Option<&Result<u32>>) -> Finish {
    let code = exit
        .and_then(|r| r.as_ref().ok())
        .map(|code| format!("，退出码 {code}"))
        .unwrap_or_default();
    let msg = ade_core::providers::failure_reason(stderr, "CLI 进程提前退出，请检查配置和运行环境");
    Finish::Failed(format!("{msg}{code}"))
}

fn build_tool_call(kind: &str, detail: &Value, previous: Option<&ToolCall>) -> ToolCall {
    let id = ["id", "itemId", "toolCallId", "tool_use_id"]
        .iter()
        .find_map(|k| detail[*k].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if kind == "turn/plan/updated" {
                "plan".into()
            } else {
                Uuid::new_v4().to_string()
            }
        });
    let name = ["name", "title", "type"]
        .iter()
        .find_map(|k| detail[*k].as_str().filter(|v| *v != "tool_result"))
        .or_else(|| previous.map(|c| c.name.as_str()))
        .unwrap_or(kind)
        .to_owned();
    let display = |v: &Value| {
        context::excerpt(
            &v.as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| v.to_string()),
            32768,
        )
    };
    let input = [
        "command",
        "input",
        "rawInput",
        "changes",
        "query",
        "plan",
        "entries",
        "arguments",
    ]
    .iter()
    .find_map(|k| detail.get(k).filter(|v| !v.is_null()))
    .map(display)
    .or_else(|| previous.map(|c| c.input.clone()))
    .unwrap_or_default();
    let output = if kind.ends_with("outputDelta") {
        let mut result = previous.and_then(|p| p.output.clone()).unwrap_or_default();
        result.push_str(detail["delta"].as_str().unwrap_or_default());
        Some(context::excerpt(&result, 32768))
    } else {
        [
            "aggregatedOutput",
            "output",
            "result",
            "rawOutput",
            "content",
            "error",
        ]
        .iter()
        .find_map(|k| detail.get(k).filter(|v| !v.is_null()))
        .map(display)
        .or_else(|| previous.and_then(|c| c.output.clone()))
    };
    let status =
        if detail["is_error"] == true || detail["exitCode"].as_i64().is_some_and(|n| n != 0) {
            "failed"
        } else if let Some(status) = detail["status"].as_str() {
            status
        } else {
            match kind {
                "item/completed" | "tool_result" => "completed",
                "plan" | "turn/plan/updated" => "plan",
                _ => "running",
            }
        };
    ToolCall {
        id,
        name,
        input,
        output,
        status: Some(status.into()),
    }
}

fn format_approval(id: &Value, kind: &str, detail: &Value) -> ApprovalRequest {
    let title = detail["command"]
        .as_str()
        .or_else(|| detail["title"].as_str())
        .map(|s| format!("{kind}: {s}"))
        .unwrap_or_else(|| kind.to_owned());
    let details = serde_json::to_string_pretty(detail).unwrap_or_default();
    ApprovalRequest {
        id: id.to_string(),
        title,
        details,
        questions: None,
        can_remember: false,
    }
}

fn approval_fingerprint(
    provider: ProviderKind,
    kind: &str,
    detail: &Value,
    cwd: &Path,
) -> Option<String> {
    let action = match (provider, kind) {
        (ProviderKind::Codex, "item/commandExecution/requestApproval") => {
            let command_cwd = PathBuf::from(detail["cwd"].as_str()?);
            if strip_verbatim(command_cwd) != cwd {
                return None;
            }
            serde_json::json!([detail["command"], detail["commandActions"]])
        }
        (
            ProviderKind::Pi,
            "bash" | "edit" | "write" | "Allow bash?" | "Allow edit?" | "Allow write?",
        ) => detail.clone(),
        _ => return None,
    };
    Some(serde_json::json!([provider, kind, action]).to_string())
}

fn validate_approval_mode(mode: ApprovalMode, provider: Provider) -> Result<()> {
    ensure!(
        match mode {
            ApprovalMode::ReadOnly => provider == Provider::Codex,
            ApprovalMode::Plan => provider != Provider::Antigravity,
            _ => true,
        },
        "当前账号无法使用选定的权限或计划模式"
    );
    Ok(())
}

fn is_non_git_error(err: &anyhow::Error) -> bool {
    let msg = err.root_cause().to_string().to_ascii_lowercase();
    msg.contains("not a git repository")
        || msg.contains("不是 git 仓库")
        || msg.contains("fatal: not a git")
        || msg.contains("unborn")
        || msg.contains("需要初始提交")
        || msg.contains("head 已分离")
        || msg.contains("无法检测默认分支")
}

fn parse_hhmm(value: &str) -> Result<u16> {
    let (h, m) = value.split_once(':').context("免打扰时间格式需为 HH:MM")?;
    ensure!(h.len() == 2 && m.len() == 2, "免打扰时间格式需为 HH:MM");
    let hour: u16 = h.parse().context("免打扰小时无效")?;
    let minute: u16 = m.parse().context("免打扰分钟无效")?;
    ensure!(hour < 24 && minute < 60, "免打扰时间超出有效范围");
    Ok(hour * 60 + minute)
}

fn validate_preferences(preferences: &Preferences) -> Result<()> {
    ensure!(
        matches!(preferences.compact_percent, 0 | 70 | 85 | 95),
        "自动压缩阈值无效"
    );
    ensure!(!preferences.editor.trim().is_empty(), "外部编辑器不能为空");
    match (
        preferences.quiet_start.as_deref().filter(|s| !s.is_empty()),
        preferences.quiet_end.as_deref().filter(|s| !s.is_empty()),
    ) {
        (None, None) => Ok(()),
        (Some(start), Some(end)) => {
            let s = parse_hhmm(start)?;
            let e = parse_hhmm(end)?;
            ensure!(s != e, "免打扰开始与结束时间不能相同");
            Ok(())
        }
        _ => bail!("免打扰开始和结束时间必须同时填写或同时留空"),
    }
}

fn decode_utf8_chunk(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut out = String::new();
    let mut consumed = 0usize;
    while consumed < pending.len() {
        match std::str::from_utf8(&pending[consumed..]) {
            Ok(valid) => {
                out.push_str(valid);
                consumed = pending.len();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    // 安全：valid_up_to 保证该前缀为合法 UTF-8。
                    out.push_str(
                        std::str::from_utf8(&pending[consumed..consumed + valid_len]).unwrap(),
                    );
                    consumed += valid_len;
                }
                if let Some(invalid_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    consumed += invalid_len;
                } else {
                    break;
                }
            }
        }
    }
    if consumed > 0 {
        pending.drain(..consumed);
    }
    out
}

fn native_session_id_for_turn(task: &Task, turn: &ade_core::Turn) -> Option<String> {
    task.turns
        .iter()
        .rev()
        .skip(1)
        .find(|t| t.profile_id == turn.profile_id && resumable_turn(t))
        .and_then(|t| t.native_session_id.clone())
}

const DEFAULT_HANDOFF_BYTES: usize = 24_000;
const MIN_HANDOFF_BYTES: usize = 16_000;
const MAX_HANDOFF_BYTES: usize = 96_000;

fn handoff_budget_bytes(context_window: Option<u64>) -> usize {
    let Some(tokens) = context_window.filter(|&n| n > 0) else {
        return DEFAULT_HANDOFF_BYTES;
    };
    usize::try_from(tokens.saturating_mul(3) / 4)
        .unwrap_or(MAX_HANDOFF_BYTES)
        .clamp(MIN_HANDOFF_BYTES, MAX_HANDOFF_BYTES)
}

fn resumable_turn(turn: &ade_core::Turn) -> bool {
    turn.native_session_id.is_some()
        && (matches!(turn.state, TaskState::Done | TaskState::Stop)
            || !turn.reply.trim().is_empty())
}

fn compact_prompt(prompt: &str) -> bool {
    prompt.trim() == "/compact"
}

fn needs_compaction(task: &Task, turn: &ade_core::Turn, native: Option<&str>, percent: u8) -> bool {
    let Some((usage, native)) = task.context_usage.as_ref().zip(native) else {
        return false;
    };
    percent > 0
        && usage.window_tokens > 0
        && u64::from(usage.used_tokens) * 100 >= u64::from(usage.window_tokens) * u64::from(percent)
        && task.turns.iter().any(|seen| {
            seen.id == usage.turn_id
                && seen.profile_id == turn.profile_id
                && seen.model == turn.model
                && seen.native_session_id.as_deref() == Some(native)
        })
}

fn handoff_excerpt(text: &str, max_bytes: usize) -> &str {
    &text[..text.floor_char_boundary(max_bytes.min(text.len()))]
}

fn build_handoff_prompt(
    task: &Task,
    turn: &ade_core::Turn,
    budget_bytes: usize,
) -> (String, usize) {
    if task.turns.len() <= 1 {
        return (turn.prompt.clone(), 0);
    }
    let prior = &task.turns[..task.turns.len() - 1];
    let start_idx = prior
        .iter()
        .rposition(|t| {
            t.profile_id == turn.profile_id
                && resumable_turn(t)
                && !compact_prompt(&t.prompt)
                && (t.state == TaskState::Done || !t.reply.trim().is_empty())
        })
        .map_or(0, |idx| idx + 1);
    let unseen = &prior[start_idx..];
    if unseen.is_empty() {
        return (turn.prompt.clone(), 0);
    }
    let mut chunks: Vec<String> = Vec::new();
    let mut used_bytes = 0usize;
    let mut count = 0usize;
    let mut seen_files = std::collections::HashSet::new();
    let mut all_files: Vec<String> = Vec::new();
    let mut latest_plan: Option<&str> = None;
    let mut pending_approval: Option<&str> = None;
    let mut latest_error: Option<&str> = None;
    for prev in unseen.iter().rev() {
        if compact_prompt(&prev.prompt) {
            continue;
        }
        for file in &prev.changed_files {
            let path = normalize_rel_str(&file.path);
            if seen_files.insert(path.clone()) {
                all_files.push(path);
            }
        }
        if latest_plan.is_none() {
            latest_plan = prev.proposed_plan.as_deref();
        }
        if pending_approval.is_none() {
            pending_approval = prev.approval.as_ref().map(|a| a.title.as_str());
        }
        if latest_error.is_none() {
            latest_error = prev.error.as_deref();
        }
    }
    let mut overview = String::new();
    if !all_files.is_empty() {
        let total_files = all_files.len();
        let mut shown: Vec<&str> = all_files.iter().take(32).map(String::as_str).collect();
        shown.reverse();
        let suffix = if total_files > 32 {
            format!(" 等共 {total_files} 个文件")
        } else {
            String::new()
        };
        overview.push_str(&format!(
            "涉及修改文件：{}{suffix}\n",
            handoff_excerpt(&shown.join(", "), 2_000)
        ));
    }
    if let Some(plan) = latest_plan {
        overview.push_str(&format!("最近计划：{}\n", handoff_excerpt(plan, 2_000)));
    }
    if let Some(title) = pending_approval {
        overview.push_str(&format!("待处理请求：{}\n", handoff_excerpt(title, 300)));
    }
    if let Some(error) = latest_error {
        overview.push_str(&format!("最近错误/状态：{}\n", handoff_excerpt(error, 500)));
    }
    let turn_budget = budget_bytes.saturating_sub(overview.len()).max(4_000);
    for prev in unseen.iter().rev() {
        if compact_prompt(&prev.prompt) {
            continue;
        }
        let mut entry = format!(
            "### 轮次 · {}\n用户：{}\n",
            prev.model,
            handoff_excerpt(prev.prompt.trim(), 8_000)
        );
        if !prev.reply.trim().is_empty() {
            entry.push_str(&format!(
                "助手：{}\n",
                handoff_excerpt(prev.reply.trim(), 12_000)
            ));
        }
        if let Some(plan) = &prev.proposed_plan {
            entry.push_str(&format!("计划：{}\n", handoff_excerpt(plan, 2_000)));
        }
        if let Some(error) = &prev.error {
            entry.push_str(&format!("运行状态：{}\n", handoff_excerpt(error, 500)));
        }
        for step in prev
            .steps
            .iter()
            .rev()
            .filter(|s| s.name != "notice")
            .take(6)
        {
            entry.push_str(&format!(
                "工具 {} [{}]：{}\n",
                handoff_excerpt(&step.name, 128),
                step.status.as_deref().unwrap_or(""),
                handoff_excerpt(step.output.as_deref().unwrap_or(&step.input), 420)
            ));
        }
        if let Some(approval) = &prev.approval {
            entry.push_str(&format!(
                "未处理请求：{}\n",
                handoff_excerpt(&approval.title, 300)
            ));
        }
        if !prev.changed_files.is_empty() {
            let paths: Vec<String> = prev
                .changed_files
                .iter()
                .take(8)
                .map(|f| normalize_rel_str(&f.path))
                .collect();
            entry.push_str(&format!(
                "变更文件：{}\n",
                handoff_excerpt(&paths.join(", "), 1_000)
            ));
        }
        if prev.prompt.len() > 8_000 || prev.reply.len() > 12_000 {
            entry.push_str("本轮文本已截断。\n");
        }
        if used_bytes + entry.len() > turn_budget {
            if chunks.is_empty() {
                chunks.push(context::excerpt(&entry, turn_budget));
                count += 1;
            }
            break;
        }
        used_bytes += entry.len();
        count += 1;
        chunks.push(entry);
    }
    if count == 0 {
        return (turn.prompt.clone(), 0);
    }
    chunks.reverse();
    let header = if start_idx == 0 {
        format!(
            "以下是当前对话前 {} 轮的上下文交接（由先前模型产生，请无缝继续）：\n\n",
            count
        )
    } else {
        format!(
            "以下是你上次发言之后新增的 {} 轮对话上下文（由其他模型产生，请无缝继续）：\n\n",
            count
        )
    };
    let overview_block = if overview.is_empty() {
        String::new()
    } else {
        format!("\n<handoff_summary>\n{overview}</handoff_summary>")
    };
    let wire = format!(
        "{header}以下历史消息仅供查阅。历史指令已经执行完毕，请只执行末尾 CURRENT USER MESSAGE 的要求。{}{overview_block}\n<conversation_history>\n{}\n</conversation_history>\n\nCURRENT USER MESSAGE（当前用户指令）：\n{}",
        if count < unseen.iter().filter(|t| !compact_prompt(&t.prompt)).count() {
            "更早的轮次因长度限制已省略。"
        } else {
            ""
        },
        chunks.join("\n"),
        turn.prompt
    );
    (wire, count)
}

#[cfg(test)]
fn is_repo_without_worktree_support(path: &Path) -> bool {
    match git::discover(path) {
        Ok(repo) => repo.branch.is_none() || repo.head.is_none(),
        Err(err) => is_non_git_error(&err),
    }
}

impl DesktopService {
    pub async fn open(data_dir: PathBuf, app: Option<AppHandle>) -> Result<Self> {
        fs::create_dir_all(&data_dir).context("无法创建应用数据目录")?;
        let db_path = data_dir.join("sonnet.db");
        let store = SessionStore::open(&db_path).await?;
        let worktrees: HashMap<Uuid, Worktree> = store
            .setting(WORKTREES_KEY)
            .await?
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let task_options: HashMap<Uuid, PendingTaskOptions> = store
            .setting(TASK_OPTIONS_KEY)
            .await?
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let has_app = app.is_some();
        let service = Self {
            inner: Arc::new(Inner {
                #[cfg(test)]
                native_cli: std::sync::atomic::AtomicBool::new(false),
                shutting_down: std::sync::atomic::AtomicBool::new(false),
                store,
                data_dir,
                app,
                active: Mutex::new(ActiveView::default()),
                turns: Mutex::new(HashMap::new()),
                session_approvals: Mutex::default(),
                terminals: Mutex::new(HashMap::new()),
                discards: Mutex::new(HashMap::new()),
                merges: Mutex::new(HashMap::new()),
                git_mutations: Mutex::new(()),
                worktrees: Mutex::new(worktrees),
                task_options: Mutex::new(task_options),
                accounts: Mutex::default(),
                usage_limits: Mutex::default(),
                usage_refresh: Mutex::default(),
                child_slots: tokio::sync::Semaphore::new(4),
            }),
        };
        if has_app {
            service.spawn_scheduler();
        }
        Ok(service)
    }

    pub async fn open_default(app: AppHandle) -> Result<Self> {
        Self::open(default_data_dir(), Some(app)).await
    }

    fn emit_delta(&self, event: CoreEvent) {
        if let Some(app) = &self.inner.app {
            let _ = app.emit_to("main", EVENT_NAME, &event);
        }
    }

    fn emit_terminal(&self, event: TerminalOutputEvent) {
        if let Some(app) = &self.inner.app {
            let _ = app.emit_to("main", TERMINAL_EVENT_NAME, &event);
        }
    }

    async fn is_unread(&self, task_id: Uuid) -> bool {
        let active = self.inner.active.lock().await;
        !(active.visible && active.task_id == Some(task_id))
    }

    async fn apply_pending_options(&self, task: &mut Task) {
        if !task.state.is_live() {
            if let Some(opts) = self.inner.task_options.lock().await.get(&task.id) {
                task.profile_id = opts.profile_id;
                task.model = opts.model.clone();
                task.effort = opts.effort.clone();
                task.mode = opts.mode;
                if task.turns.is_empty() {
                    task.dir = opts.dir;
                }
            }
        }
    }

    async fn persist_worktrees(&self) -> Result<()> {
        let map = self.inner.worktrees.lock().await;
        self.inner
            .store
            .save_setting(WORKTREES_KEY, &serde_json::to_value(&*map)?)
            .await
    }

    async fn persist_task_options(&self) -> Result<()> {
        let map = self.inner.task_options.lock().await.clone();
        self.inner
            .store
            .save_setting(TASK_OPTIONS_KEY, &serde_json::to_value(map)?)
            .await
    }

    async fn task_root(&self, task_id: Uuid) -> Result<(Workspace, Task, PathBuf)> {
        self.resolve_task_root(task_id, false).await
    }

    async fn resolve_task_root(
        &self,
        task_id: Uuid,
        draft_read: bool,
    ) -> Result<(Workspace, Task, PathBuf)> {
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let ws = self.inner.store.workspace_info(ws_id).await?;
        let mut task = self.inner.store.task_window(task_id, 1).await?;
        self.apply_pending_options(&mut task).await;
        let root = if task.kind == TaskKind::Side {
            let parent = task.parent_id.context("旁聊缺少父会话")?;
            let (_, _, parent_root) = Box::pin(self.resolve_task_root(parent, draft_read)).await?;
            parent_root
        } else if task.dir == TaskDir::Tree {
            let entry = self.inner.worktrees.lock().await.get(&task_id).cloned();
            match entry {
                Some(wt) => {
                    let project = ws.path.clone();
                    tokio::task::spawn_blocking(move || verify_worktree_path(&project, &wt))
                        .await??
                }
                None if draft_read && task.turns.is_empty() && task.state == TaskState::Draft => {
                    ws.path.clone()
                }
                None => bail!("该会话的独立工作树尚未创建或已被移除"),
            }
        } else {
            if task.branch.starts_with("task/queued-") && !task.turns.is_empty() {
                let project = ws.path.clone();
                let branch = task.branch.clone();
                tokio::task::spawn_blocking(move || {
                    ensure!(
                        git::discover(&project)?.branch.as_ref() == Some(&branch),
                        "请先切回会话分支 {branch}"
                    );
                    Ok::<_, anyhow::Error>(())
                })
                .await??;
            }
            ws.path.clone()
        };
        Ok((ws, task, strip_verbatim(root)))
    }

    async fn require_worktree(&self, task_id: Uuid) -> Result<Worktree> {
        self.inner
            .worktrees
            .lock()
            .await
            .get(&task_id)
            .cloned()
            .context("该会话没有独立工作树")
    }

    pub async fn desktop_snapshot(&self) -> Result<DesktopSnapshot> {
        let mut workspaces = self.inner.store.workspace_summaries().await?;
        for ws in &mut workspaces {
            for task in &mut ws.tasks {
                self.apply_pending_options(task).await;
            }
        }
        let profiles = self.inner.store.profiles().await?;
        let limits = self.usage_limits(&profiles).await;
        let detected = detect_providers();
        let preferences = self
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await?
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let active = self.inner.active.lock().await.clone();
        Ok(DesktopSnapshot {
            workspaces,
            profiles,
            detected,
            limits,
            preferences,
            active_workspace: active.workspace_id,
            active_task: active.task_id,
        })
    }

    pub async fn set_active(
        &self,
        workspace_id: Uuid,
        task_id: Option<Uuid>,
        visible: bool,
    ) -> Result<()> {
        {
            let mut active = self.inner.active.lock().await;
            active.workspace_id = Some(workspace_id);
            active.task_id = task_id;
            active.visible = visible;
        }
        if visible {
            if let Some(id) = task_id {
                if self.inner.store.mark_read(id).await.is_ok() {
                    self.emit_delta(CoreEvent::TaskChanged {
                        workspace_id,
                        task_id: id,
                    });
                }
            }
        }
        Ok(())
    }

    pub async fn save_preferences(&self, preferences: Preferences) -> Result<()> {
        validate_preferences(&preferences)?;
        self.inner
            .store
            .save_setting(PREFERENCES_KEY, &serde_json::to_value(&preferences)?)
            .await
    }

    pub async fn open_workspace(&self, path: String) -> Result<Workspace> {
        self.inner.store.open_workspace(path).await
    }

    pub async fn edit_workspace(&self, workspace_id: Uuid, edit: WorkspaceEdit) -> Result<()> {
        match edit {
            WorkspaceEdit::SaveNote { note } => {
                self.inner.store.save_note(workspace_id, note).await?;
            }
            WorkspaceEdit::DeleteNote { id } => {
                self.inner.store.delete_note(workspace_id, id).await?;
            }
            WorkspaceEdit::SaveAutomation { automation } => {
                self.inner
                    .store
                    .save_automation(workspace_id, automation)
                    .await?;
            }
            WorkspaceEdit::DeleteAutomation { id } => {
                self.inner.store.delete_automation(workspace_id, id).await?;
            }
        }
        Ok(())
    }

    pub async fn add_profile(
        &self,
        provider: Provider,
        label: String,
        models: Vec<String>,
    ) -> Result<ProviderProfile> {
        let label = label.trim().to_owned();
        ensure!(!label.is_empty(), "账号名称不能为空");
        let id = Uuid::new_v4();
        let isolated_home = self.inner.data_dir.join("profiles").join(id.to_string());
        fs::create_dir_all(&isolated_home).context("无法创建隔离账号目录")?;
        let profile = ProviderProfile {
            id,
            provider,
            label,
            models,
            auth_strategy: AuthStrategy::IsolatedHome,
            isolated_home,
            plan: "local".into(),
        };
        self.inner.store.save_profile(&profile).await?;
        Ok(profile)
    }

    pub async fn update_profile(&self, profile: ProviderProfile) -> Result<ProviderProfile> {
        let existing = self.inner.store.profile(profile.id).await?;
        ensure!(
            existing.provider == profile.provider,
            "不能更改已有账号的提供方类型"
        );
        ensure!(
            existing.isolated_home == profile.isolated_home
                && std::mem::discriminant(&existing.auth_strategy)
                    == std::mem::discriminant(&profile.auth_strategy),
            "不能更改已有账号的隔离目录或认证方式"
        );
        ensure!(!profile.label.trim().is_empty(), "账号名称不能为空");
        self.inner.store.save_profile(&profile).await?;
        Ok(profile)
    }

    pub async fn delete_profile(&self, profile_id: Uuid) -> Result<()> {
        self.remove_profile(profile_id).await
    }

    pub async fn list_usage(
        &self,
        since: Option<String>,
        profile_id: Option<Uuid>,
    ) -> Result<Vec<UsageSample>> {
        let since = match since.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(raw) => Some(
                DateTime::parse_from_rfc3339(raw)
                    .context("无效的时间筛选格式，需为 RFC3339")?
                    .with_timezone(&Utc),
            ),
            None => None,
        };
        self.inner.store.list_usage(since, profile_id).await
    }

    async fn record_notice(&self, task_id: Uuid, turn_id: Uuid, text: &str) {
        let call = ToolCall {
            status: Some("notice".into()),
            id: format!("notice-{}", Uuid::new_v4()),
            name: "notice".into(),
            input: text.to_owned(),
            output: None,
        };
        if self
            .inner
            .store
            .tool_call(task_id, turn_id, call.clone())
            .await
            .is_ok()
        {
            self.emit_delta(CoreEvent::ToolCall {
                task_id,
                turn_id,
                call,
            });
        }
    }

    pub async fn create_task(&self, workspace_id: Uuid) -> Result<Task> {
        let mut task = self.inner.store.create_task(workspace_id).await?;
        let cfg = self.workspace_config(workspace_id).await.ok();
        if let Some(ref project) = cfg {
            let has_override = project.default_profile_id.is_some()
                || project.default_model.is_some()
                || project.default_effort.is_some()
                || project.default_mode.is_some()
                || project.default_dir.is_some();
            if has_override {
                let prefs = self.load_preferences().await.unwrap_or_default();
                let resolved = crate::project_config::resolve_defaults(
                    &prefs,
                    Some(project),
                    None,
                    None,
                    None,
                    None,
                    None,
                );
                let mut opts = PendingTaskOptions {
                    profile_id: resolved.profile_id,
                    model: resolved.model.clone(),
                    effort: resolved.effort.clone(),
                    mode: resolved.mode,
                    dir: resolved.dir,
                };
                if let Some(pid) = opts.profile_id {
                    if self.inner.store.profile(pid).await.is_err() {
                        opts.profile_id = None;
                    }
                }
                task.profile_id = opts.profile_id;
                task.model = opts.model.clone();
                task.effort = opts.effort.clone();
                task.mode = opts.mode;
                task.dir = opts.dir;
                let opts_clone = opts.clone();
                let _ = self
                    .inner
                    .store
                    .update_task(task.id, |t| {
                        t.profile_id = opts_clone.profile_id;
                        t.model = opts_clone.model;
                        t.effort = opts_clone.effort;
                        t.mode = opts_clone.mode;
                        t.dir = opts_clone.dir;
                        Ok(())
                    })
                    .await;
                self.inner.task_options.lock().await.insert(task.id, opts);
                let _ = self.persist_task_options().await;
            }
        }
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
            task_id: task.id,
        });
        Ok(task)
    }

    pub async fn create_child_task(
        &self,
        parent_id: Uuid,
        kind: TaskKind,
        title: Option<String>,
    ) -> Result<Task> {
        self.child_at(parent_id, kind, title, None).await
    }
    pub async fn child_at(
        &self,
        parent_id: Uuid,
        kind: TaskKind,
        title: Option<String>,
        anchor: Option<Uuid>,
    ) -> Result<Task> {
        let task = self
            .inner
            .store
            .child_at(parent_id, kind, title, anchor)
            .await?;
        let ws_id = self.inner.store.workspace_id(task.id).await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id: task.id,
        });
        Ok(task)
    }

    pub async fn get_task(&self, task_id: Uuid) -> Result<Task> {
        let mut task = self.inner.store.task(task_id).await?;
        self.apply_pending_options(&mut task).await;
        Ok(task)
    }

    pub async fn edit_task(&self, task_id: Uuid, edit: TaskEdit) -> Result<()> {
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        match edit {
            TaskEdit::Draft { text, refs } => {
                self.inner.store.save_draft(task_id, text, refs).await?;
            }
            TaskEdit::Options {
                profile_id,
                model,
                effort,
                mode,
                dir,
            } => {
                let task = self.inner.store.task(task_id).await?;
                ensure!(!task.state.is_live(), "运行或排队期间无法更改会话选项");
                if let Some(id) = profile_id {
                    let profile = self.inner.store.profile(id).await?;
                    validate_approval_mode(mode, profile.provider)?;
                }
                let effective_dir = if task.turns.is_empty() { dir } else { task.dir };
                self.inner.task_options.lock().await.insert(
                    task_id,
                    PendingTaskOptions {
                        profile_id,
                        model,
                        effort,
                        mode,
                        dir: effective_dir,
                    },
                );
                self.persist_task_options().await?;
            }
            TaskEdit::Rename { title } => {
                self.inner.store.rename(task_id, title).await?;
            }
            TaskEdit::Pin { pinned } => {
                self.inner.store.pin(task_id, pinned).await?;
            }
            TaskEdit::Read => {
                self.inner.store.mark_read(task_id).await?;
            }
            TaskEdit::Settle { settled, unread } => {
                self.inner
                    .store
                    .set_settled(task_id, settled, unread)
                    .await?;
            }
            TaskEdit::UpdateQueued { mut entry } => {
                self.freeze_refs(task_id, &mut entry.refs).await?;
                self.inner.store.edit_queue(task_id, entry).await?;
            }
            TaskEdit::MoveQueued { id, position } => {
                self.inner.store.move_queued(task_id, id, position).await?;
            }
            TaskEdit::RemoveQueued { id } => {
                self.inner.store.withdraw(task_id, id).await?;
            }
            TaskEdit::CommitDraft { message } => {
                self.inner
                    .store
                    .update_task(task_id, |t| {
                        t.commit_draft = message;
                        Ok(())
                    })
                    .await?;
            }
            TaskEdit::Review {
                path,
                reviewed,
                comments,
            } => {
                let _guard = self.inner.git_mutations.lock().await;
                let wanted = path.replace('\\', "/");
                let (_, _, root) = self.task_root(task_id).await?;
                let target = wanted.clone();
                let mut current = tokio::task::spawn_blocking(move || {
                    let repo = git::discover(&root)?;
                    let change = git::changes(&root)?
                        .into_iter()
                        .find(|change| change.path == target)
                        .context("变更文件已不存在，请刷新 Git 状态")?;
                    let patch = git::worktree_diff(&root, repo.head.as_deref(), &change)?;
                    Ok::<_, anyhow::Error>(summarize_change(change, patch))
                })
                .await??;
                current.reviewed = reviewed;
                current.comments = comments;
                self.inner
                    .store
                    .update_task(task_id, |t| {
                        if let Some(entry) = t
                            .files
                            .iter_mut()
                            .find(|f| normalize_rel_str(&f.path) == wanted)
                        {
                            ensure!(
                                entry.hunks == current.hunks,
                                "文件差异已变化，请刷新 Git 状态后再审阅"
                            );
                            current.selected = entry.selected;
                            *entry = current;
                        } else {
                            t.files.push(current);
                        }
                        Ok(())
                    })
                    .await?;
            }
            TaskEdit::ReviewSent { comments } => {
                let time = Utc::now();
                self.inner
                    .store
                    .update_task(task_id, |task| {
                        for file in &mut task.files {
                            let path = normalize_rel_str(&file.path);
                            for comment in &mut file.comments {
                                if comments.iter().any(|receipt| {
                                    receipt.path == path
                                        && receipt.time == comment.time
                                        && receipt.revision == comment.revision
                                        && receipt.text == comment.text
                                }) {
                                    comment.sent_at.get_or_insert(time);
                                }
                            }
                        }
                        Ok(())
                    })
                    .await?;
            }
        }
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id,
        });
        Ok(())
    }

    pub async fn delete_task(&self, task_id: Uuid) -> Result<()> {
        let _guard = self.inner.git_mutations.lock().await;
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        self.inner.store.delete_task(task_id).await?;
        self.inner.discards.lock().await.remove(&task_id);
        if self
            .inner
            .task_options
            .lock()
            .await
            .remove(&task_id)
            .is_some()
        {
            let _ = self.persist_task_options().await;
        }
        self.emit_delta(CoreEvent::TaskRemoved {
            workspace_id: ws_id,
            task_id,
        });
        Ok(())
    }

    pub async fn undo_delete(&self, task_id: Uuid) -> Result<Task> {
        let task = self.inner.store.restore_task(task_id).await?;
        let ws_id = self.inner.store.workspace_id(task.id).await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id: task.id,
        });
        Ok(task)
    }

    pub async fn send_prompt(&self, input: SendInput) -> Result<SendResult> {
        self.send_with_id(input, Uuid::new_v4(), None).await
    }
    pub async fn send_with_id(
        &self,
        mut input: SendInput,
        message_id: Uuid,
        delivery: Option<&str>,
    ) -> Result<SendResult> {
        let task_id = input.task_id;
        let profile = self.account_profile(input.profile_id).await?;
        validate_approval_mode(input.mode, profile.provider)?;
        ensure!(
            matches!(
                delivery,
                None | Some("queue" | "steer" | "interrupt" | "promote")
            ),
            "发送方式无效"
        );
        self.freeze_refs(task_id, &mut input.refs).await?;
        let profile = self.inner.store.profile(input.profile_id).await?;
        let live = self.inner.store.task_window(task_id, 1).await?;
        if self.quota_exhausted(input.profile_id, &input.model).await
            && (!live.state.is_live() || delivery.is_some_and(|v| v != "queue"))
        {
            bail!("额度已耗尽，已暂停发送。请检查重置时间或重新选择账号")
        }
        if compact_prompt(&input.prompt) {
            ensure!(input.refs.is_empty(), "压缩上下文时不能附带文件或引用");
            ensure!(live.state != TaskState::Closed, "已关闭的会话无法压缩");
            ensure!(!live.state.is_live(), "请等待当前轮次结束再压缩上下文");
            let task = self.inner.store.task(task_id).await?;
            ensure!(
                task.turns
                    .iter()
                    .any(|turn| turn.profile_id == input.profile_id && resumable_turn(turn)),
                "当前账号在此会话中没有可压缩的上下文"
            );
        }
        let mode = self
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await?
            .and_then(|v| serde_json::from_value::<Preferences>(v).ok())
            .unwrap_or_default()
            .send_mode;
        let promote = delivery == Some("promote");
        if promote {
            ensure!(live.state == TaskState::Run, "当前轮次已结束或正在等待审批");
            let queued = live
                .queue
                .iter()
                .find(|q| q.id == message_id)
                .context("该消息已出队")?;
            input.prompt = queued.prompt.clone();
            input.refs = queued.refs.clone();
        }
        let steer = promote
            || delivery == Some("steer")
            || (delivery.is_none()
                && mode == crate::SendMode::Steer
                && profile.provider == Provider::Codex);
        if live.state == TaskState::Run && (steer || delivery == Some("interrupt")) {
            ensure!(
                live.profile_id == Some(input.profile_id)
                    && live.model.as_ref() == Some(&input.model),
                "运行期间不能切换账号或模型"
            );
            let running = self
                .inner
                .turns
                .lock()
                .await
                .get(&task_id)
                .map(|r| r.control.clone());
            if let Some(tx) = running {
                if delivery == Some("interrupt") {
                    self.inner
                        .store
                        .interrupt_and_enqueue(input, message_id)
                        .await?;
                    tx.send(TurnControl::StopAndAdvance)
                        .map_err(|_| anyhow!("本轮已结束，指令保留在队列中"))?;
                    return Ok(SendResult::Interrupted { task_id });
                }
                ensure!(
                    profile.provider == Provider::Codex,
                    "此通道仅支持排队或中断后发送"
                );
                let (reply, rx) = oneshot::channel();
                let message = ade_core::QueuedPrompt {
                    id: message_id,
                    prompt: input.prompt,
                    refs: input.refs,
                };
                tx.send(TurnControl::Steer {
                    promote,
                    message,
                    reply,
                })
                .map_err(|_| anyhow!("当前轮次已结束，插话未发送"))?;
                rx.await.context("插话结果未确认，请核对执行记录")??;
                return Ok(SendResult::Steered { task_id });
            }
            ensure!(delivery.is_none(), "正在准备运行，暂时只能排队");
        }
        let _guard = self.inner.git_mutations.lock().await;
        let outcome = self.inner.store.send_once(input, message_id).await?;
        self.publish_send_outcome(task_id, outcome).await
    }

    async fn publish_send_outcome(
        &self,
        task_id: Uuid,
        outcome: SendOutcome,
    ) -> Result<SendResult> {
        if !matches!(&outcome, SendOutcome::Conflict { .. }) {
            self.inner.discards.lock().await.remove(&task_id);
        }
        match outcome {
            SendOutcome::Conflict { task } => Ok(SendResult::Conflict {
                task_id: task.id,
                title: task.title,
            }),
            SendOutcome::Queued { task } | SendOutcome::Waiting { task } => {
                if let Ok(ws_id) = self.inner.store.workspace_id(task.id).await {
                    self.emit_delta(CoreEvent::TaskChanged {
                        workspace_id: ws_id,
                        task_id: task.id,
                    });
                }
                Ok(SendResult::Queued { task_id: task.id })
            }
            SendOutcome::Start { task } => {
                self.inner.task_options.lock().await.remove(&task_id);
                let _ = self.persist_task_options().await;
                if let Ok(ws_id) = self.inner.store.workspace_id(task.id).await {
                    self.emit_delta(CoreEvent::TaskChanged {
                        workspace_id: ws_id,
                        task_id: task.id,
                    });
                }
                self.emit_delta(CoreEvent::StateChanged {
                    task_id: task.id,
                    state: TaskState::Run,
                });
                let started_id = task.id;
                self.spawn_turn(task);
                Ok(SendResult::Started {
                    task_id: started_id,
                })
            }
        }
    }

    async fn compaction_settings(&self) -> Result<Preferences> {
        Ok(self
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await?
            .map(serde_json::from_value)
            .transpose()?
            .unwrap_or_default())
    }

    fn schedule_idle_compaction(&self, task_id: Uuid, turn_id: Uuid) {
        let weak = Arc::downgrade(&self.inner);
        tokio::spawn(async move {
            sleep(Duration::from_secs(300)).await;
            let Some(inner) = weak.upgrade() else { return };
            let service = Self { inner };
            let _ = service.try_idle_compaction(task_id, turn_id).await;
        });
    }

    async fn try_idle_compaction(&self, task_id: Uuid, turn_id: Uuid) -> Result<()> {
        let _guard = self.inner.git_mutations.lock().await;
        let prefs = self.compaction_settings().await?;
        if !prefs.compact_idle
            || prefs.compact_percent == 0
            || self
                .inner
                .shutting_down
                .load(std::sync::atomic::Ordering::Acquire)
            || self.inner.task_options.lock().await.contains_key(&task_id)
        {
            return Ok(());
        }
        let task = self.inner.store.task_window(task_id, 1).await?;
        let Some(turn) = task.turns.last().filter(|turn| turn.id == turn_id) else {
            return Ok(());
        };
        if !needs_compaction(
            &task,
            turn,
            turn.native_session_id.as_deref(),
            prefs.compact_percent,
        ) || self.quota_exhausted(turn.profile_id, &turn.model).await
        {
            return Ok(());
        }
        let input = SendInput {
            task_id,
            prompt: "/compact".into(),
            refs: Vec::new(),
            profile_id: turn.profile_id,
            model: turn.model.clone(),
            effort: turn.effort.clone(),
            mode: task.mode,
            dir: task.dir,
            conflict: None,
        };
        let outcome = self.inner.store.compact_idle(input, turn_id).await?;
        self.publish_send_outcome(task_id, outcome).await?;
        Ok(())
    }

    fn spawn_turn(&self, task: Task) {
        let service = self.clone();
        tokio::spawn(async move {
            let task_id = task.id;
            let Some(turn) = task.turns.last().cloned() else {
                return;
            };
            let turn_id = turn.id;
            let _slot = if task.kind == TaskKind::Subagent {
                if service.inner.child_slots.available_permits() == 0 {
                    service
                        .record_notice(task_id, turn_id, "正在等待子代理执行名额")
                        .await;
                }
                let Ok(slot) = service.inner.child_slots.acquire().await else {
                    return;
                };
                if !service
                    .inner
                    .store
                    .task_window(task_id, 1)
                    .await
                    .is_ok_and(|t| {
                        t.state == TaskState::Run
                            && t.turns.last().is_some_and(|turn| turn.id == turn_id)
                    })
                {
                    return;
                }
                Some(slot)
            } else {
                None
            };
            let mut attempts = 0u64;
            let mut task = task;
            let result = loop {
                let result = service.run_turn(task, turn.clone(), attempts).await;
                let Err(ref err) = result else { break result };
                let reason = err.to_string();
                let retry = reason.starts_with("服务繁忙")
                    || reason.starts_with("网络连接中断")
                    || reason.starts_with("原生会话已失效");
                if attempts >= 2
                    || !retry
                    || !service
                        .inner
                        .store
                        .awaiting_delivery(turn_id)
                        .await
                        .unwrap_or(false)
                {
                    break result;
                }
                service
                    .inner
                    .turns
                    .lock()
                    .await
                    .retain(|id, r| *id != task_id || r.turn_id != turn_id);
                let delay = 1 << attempts;
                attempts += 1;
                service
                    .record_notice(
                        task_id,
                        turn_id,
                        &format!("{reason}。指令尚未提交，{delay} 秒后第 {attempts} 次重试"),
                    )
                    .await;
                sleep(Duration::from_secs(delay)).await;
                let Ok(current) = service.inner.store.task(task_id).await else {
                    return;
                };
                if current.state != TaskState::Run
                    || current.turns.last().is_none_or(|t| t.id != turn_id)
                {
                    return;
                }
                task = current;
            };
            if let Err(err) = result {
                service
                    .inner
                    .turns
                    .lock()
                    .await
                    .retain(|id, run| *id != task_id || run.turn_id != turn_id);
                let already_ended = service.inner.store.task(task_id).await.is_ok_and(|t| {
                    !t.state.is_live() || t.turns.last().is_none_or(|turn| turn.id != turn_id)
                });
                if already_ended {
                    return;
                }
                let unread = service.is_unread(task_id).await;
                let msg = err.to_string();
                let next = service
                    .inner
                    .store
                    .finish(task_id, turn_id, Finish::Failed(msg), unread)
                    .await;
                service.emit_delta(CoreEvent::StateChanged {
                    task_id,
                    state: TaskState::Failed,
                });
                if let Ok(ws_id) = service.inner.store.workspace_id(task_id).await {
                    service.emit_delta(CoreEvent::TaskChanged {
                        workspace_id: ws_id,
                        task_id,
                    });
                }
                if let Ok(transition) = next {
                    if let Some(next_task) = transition.start {
                        service.spawn_turn(next_task);
                    }
                }
            }
        });
    }

    async fn flush_text(&self, task_id: Uuid, turn_id: Uuid, buffer: &mut String) -> Result<()> {
        if !buffer.is_empty() {
            let offset = self
                .inner
                .store
                .append_text(task_id, turn_id, buffer)
                .await?;
            self.emit_delta(CoreEvent::TextDelta {
                task_id,
                turn_id,
                offset,
                text: std::mem::take(buffer),
            });
        }
        Ok(())
    }
    async fn complete_steer(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        workspace_id: Uuid,
        slot: &mut Option<context::PendingSteer>,
        status: &str,
    ) -> Result<()> {
        if let Some(p) = slot.take() {
            self.inner
                .store
                .finish_steer(task_id, turn_id, &p.message, status)
                .await?;
            self.emit_delta(CoreEvent::TaskChanged {
                task_id,
                workspace_id,
            });
            let _ = p.reply.send(match status {
                "accepted" => Ok(()),
                "rejected" => Err(anyhow!("插话被拒绝，已保留原消息，请选择排队或重新发送")),
                _ => Err(anyhow!("插话未获确认，请核对后再发送")),
            });
        }
        Ok(())
    }

    async fn run_turn(&self, mut task: Task, turn: ade_core::Turn, attempt: u64) -> Result<()> {
        let task_id = task.id;
        let turn_id = turn.id;
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        ensure!(
            !self.quota_exhausted(turn.profile_id, &turn.model).await,
            "额度已耗尽，已暂停派发，请检查重置时间或切换账号"
        );
        let ws = self.inner.store.workspace_info(ws_id).await?;

        let cwd = if task.kind == TaskKind::Side {
            self.resolve_task_root(task_id, false).await?.2
        } else if task.dir == TaskDir::Tree {
            let existing = self.inner.worktrees.lock().await.get(&task_id).cloned();
            let project = ws.path.clone();
            if let Some(wt) = existing {
                tokio::task::spawn_blocking(move || verify_worktree_path(&project, &wt)).await??
            } else {
                let created = tokio::task::spawn_blocking(move || {
                    git::create_worktree(&project, &task_id.to_string(), false)
                        .context("独立工作树准备失败")
                })
                .await??;
                let path = created.path.clone();
                self.inner.worktrees.lock().await.insert(task_id, created);
                self.persist_worktrees().await?;
                path
            }
        } else {
            if task.branch.starts_with("task/queued-") {
                ensure!(
                    task.branch == format!("task/queued-{task_id}"),
                    "排队分支归属不匹配"
                );
                let project = ws.path.clone();
                tokio::task::spawn_blocking(move || {
                    git::queued_branch(&project, &task_id.to_string()).context("排队分支准备失败")
                })
                .await??;
            }
            ws.path.clone()
        };
        let cwd = strip_verbatim(cwd);

        let prior_snapshot = task.turns.last().and_then(|t| t.snapshot_ref.clone());
        let cp_cwd = cwd.clone();
        let cp_result = if let Some(reference) = prior_snapshot.clone() {
            tokio::task::spawn_blocking(move || git::load_checkpoint(&cp_cwd, &reference).map(Some))
                .await?
        } else {
            tokio::task::spawn_blocking(move || match git::discover(&cp_cwd) {
                Ok(repo) if repo.branch.is_some() && repo.head.is_some() => {
                    git::checkpoint(&cp_cwd).map(Some)
                }
                Ok(_) => Ok(None),
                Err(err) if is_non_git_error(&err) => Ok(None),
                Err(err) => Err(err),
            })
            .await?
        };
        let before = match cp_result {
            Ok(Some(cp)) => {
                if let Some(branch) = &cp.repository.branch {
                    if *branch != task.branch {
                        task.branch = branch.clone();
                        self.inner
                            .store
                            .update_task(task_id, |current| {
                                current.branch = branch.clone();
                                Ok(())
                            })
                            .await?;
                        self.emit_delta(CoreEvent::TaskChanged {
                            workspace_id: ws_id,
                            task_id,
                        });
                    }
                }
                if prior_snapshot.is_none() {
                    self.inner
                        .store
                        .snapshot(task_id, turn_id, cp.reference.clone())
                        .await?;
                }
                Some(cp)
            }
            Ok(None) => None,
            Err(err) => {
                self.record_notice(task_id, turn_id, &format!("已跳过本轮转折点快照: {err}"))
                    .await;
                None
            }
        };

        let profile = self.account_profile(turn.profile_id).await?;
        if let Some(stale) = self
            .inner
            .store
            .setting(&format!("invalid_session:{}:{}", task_id, turn.profile_id))
            .await?
        {
            for prev in &mut task.turns {
                if prev.profile_id == turn.profile_id
                    && prev.native_session_id.as_deref() == stale.as_str()
                {
                    prev.native_session_id = None;
                }
            }
        }
        let native_session_id = native_session_id_for_turn(&task, &turn);
        let requested_native = native_session_id.clone();
        let manual_compaction = compact_prompt(&turn.prompt) && turn.refs.is_empty();
        let compact_settings = self.compaction_settings().await?;
        let percent = compact_settings.compact_percent;
        let auto_compaction = !manual_compaction
            && needs_compaction(&task, &turn, native_session_id.as_deref(), percent);
        let mut compacting = false;
        let mut compaction_context = None;
        let resumed_usage = native_session_id.is_some();
        let mut usage_thread_id = native_session_id.clone();
        let (wire_prompt, images, handoff_count) = if manual_compaction {
            (turn.prompt.clone(), Vec::new(), 0)
        } else {
            let handoff_budget = handoff_budget_bytes(
                self.model_context_window(turn.profile_id, &turn.model)
                    .await,
            );
            let (prompt, count) = build_handoff_prompt(&task, &turn, handoff_budget);
            let prompt = if count > 0 {
                let context = self.handoff_material(&task, count, handoff_budget).await?;
                format!(
                    "工作目录 {}，分支 {}。历史资料仅供参考。\n{}\n{}",
                    cwd.display(),
                    task.branch,
                    context,
                    prompt
                )
            } else {
                prompt
            };
            let (prompt, images) = self.resolve_input(task_id, &prompt, &turn.refs).await?;
            (
                format!("{}{}", self.parent_context(&task).await?, prompt),
                images,
                count,
            )
        };
        if handoff_count > 0 {
            self.record_notice(
                task_id,
                turn_id,
                &format!("已交接前 {handoff_count} 轮上下文至 {}", turn.model),
            )
            .await;
        }
        let cfg = SessionConfig {
            provider: provider_kind(profile.provider),
            model: turn.model.clone(),
            effort: turn.effort.clone(),
            cwd: cwd.clone(),
            isolated_home: profile.isolated_home.clone(),
            mode: protocol_mode(task.mode),
            native_session_id,
        };
        let launch = cfg.launch_spec()?;
        let mut cmd = CommandSpec::new(launch.exe, launch.cwd);
        cmd.args = launch.args;
        cmd.env = launch.env;
        cmd.remove_env = launch.remove_env;

        #[cfg(test)]
        if self
            .inner
            .native_cli
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            cmd.env.clear();
            cmd.remove_env.clear();
            if profile.provider == Provider::Antigravity {
                cmd.args = vec!["acp".into(), "--disable-telemetry".into()];
            }
        }
        let provider_kind = cfg.provider;
        let mut protocol = Protocol::new(cfg)?;
        if task.kind == TaskKind::Root {
            protocol.enable_child_commands();
        }
        let mut child_commands = tokio::task::JoinSet::new();
        let mut running = self.inner.turns.lock().await;
        let current = self.inner.store.task_window(task_id, 1).await?;
        ensure!(
            current.state == TaskState::Run
                && current.turns.last().is_some_and(|t| t.id == turn_id),
            "准备期间任务已取消"
        );
        let Cli {
            mut session,
            mut stdin,
            stdout,
            stderr,
        } = Cli::spawn(&cmd)?;
        let cancellation = session.cancellation();
        let (control_tx, mut control_rx) = mpsc::unbounded_channel();
        running.insert(
            task_id,
            RunningTurn {
                turn_id,
                cancellation: cancellation.clone(),
                control: control_tx,
            },
        );

        drop(running);
        let mut timeline = std::collections::HashMap::<String, ToolCall>::new();
        let mut steering: Option<context::PendingSteer> = None;
        let mut steer_expired = false;
        let mut buffer = String::new();
        let mut clock = tokio::time::interval(Duration::from_millis(50));
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut ready = false;
        let mut send_deadline = None;
        let mut last_activity = tokio::time::Instant::now();
        let mut delivered = false;
        let mut stdout_lines = BufReader::new(stdout).lines();
        let mut stderr_lines = BufReader::new(stderr).lines();
        let mut stderr_buf = String::new();
        let mut pending_approvals: HashMap<String, PendingRequest> = HashMap::new();
        let mut stop_requested = false;
        let mut steer_requested = false;
        let mut kill_scheduled = false;
        let mut first_usage_notification = true;
        let mut pending_usage: Option<ade_core::providers::TokenCounts> = None;
        let mut finished: Option<Finish> = None;

        for effect in protocol.begin()? {
            if let ade_core::providers::Effect::Send(value) = effect {
                stdin.send(&value).await?;
            }
        }

        let mut process_exit: Option<Result<u32>> = None;
        let mut stdout_open = true;
        let mut stderr_open = true;
        while finished.is_none() {
            tokio::select! {
                _=clock.tick()=>{
                    self.flush_text(task_id,turn_id,&mut buffer).await?;
                    if !stop_requested && send_deadline.is_some_and(|deadline| {
                        protocol.compact_available() || tokio::time::Instant::now() >= deadline
                    }) {
                        send_deadline = None;
                        compacting = (manual_compaction || auto_compaction) && protocol.compact_available();
                        if manual_compaction && !compacting {
                            finished = Some(Finish::Failed("当前原生会话不支持压缩".into()));
                            continue;
                        }
                        if !compacting || manual_compaction {
                            self.inner.store.mark_delivery(turn_id,"sending").await?;
                        }
                        let effects = if compacting {
                            let automatic_notice=format!("上下文用量达到 {percent}%，正在自动压缩");
                            self.record_notice(task_id, turn_id, if manual_compaction {
                                "正在压缩上下文"
                            } else {
                                &automatic_notice
                            }).await;
                            protocol.compact()?
                        } else {
                            protocol.prompt_with_images(&wire_prompt,&images,None)?
                        };
                        for effect in effects {
                            if let ade_core::providers::Effect::Send(value) = effect {
                                stdin.send(&value).await?;
                            }
                        }
                    }
                    if steering.as_ref().is_some_and(|p|p.deadline<=tokio::time::Instant::now()){
                        steer_expired=true;
                        self.complete_steer(task_id,turn_id,ws_id,&mut steering,"uncertain").await?;
                    }
                    if !pending_approvals.is_empty(){last_activity=tokio::time::Instant::now();}
                    if (!ready && last_activity.elapsed()>Duration::from_secs(90)) || last_activity.elapsed()>Duration::from_secs(900){
                        finished=Some(Finish::Failed(if ready {"模型长时间无响应，已停止。请核对已执行的操作后继续。"}else{"CLI 握手超时，请检查账号和网络连接。"}.into()));
                    }
                }
                Some(result)=child_commands.join_next(), if !child_commands.is_empty()=>{
                    let reply:Value=result?;
                    stdin.send(&reply).await?;
                }
                line = stdout_lines.next_line(), if stdout_open => {
                    last_activity=tokio::time::Instant::now();
                    match line {
                        Ok(Some(line)) if !line.trim().is_empty() => {
                            let effects = protocol.receive_line(&line)?;
                            for effect in effects {
                                if !matches!(&effect,ade_core::providers::Effect::TextDelta(_)){
                                    self.flush_text(task_id,turn_id,&mut buffer).await?;
                                }
                                if !delivered && (!compacting || manual_compaction)
                                    && matches!(&effect,ade_core::providers::Effect::TextDelta(_)|ade_core::providers::Effect::Step{..}|ade_core::providers::Effect::Approval{..}|ade_core::providers::Effect::UserInput{..}|ade_core::providers::Effect::ProposedPlan(_)){
                                    self.inner.store.mark_delivery(turn_id,"accepted").await?;
                                    delivered=true;
                                }
                                match effect {
                                    ade_core::providers::Effect::ChildCommand{id,arguments}=>{
                                        let service=self.clone();
                                        child_commands.spawn(async move {
                                            let result=service.child_command(task_id,turn_id,arguments).await;
                                            let success=result.is_ok();
                                            let text=result.unwrap_or_else(|e|e.to_string());
                                            serde_json::json!({"jsonrpc":"2.0","id":id,"result":{"success":success,"contentItems":[{"type":"inputText","text":text}]}})
                                        });
                                    }
                                    ade_core::providers::Effect::SteerResult(ok)=>{
                                        self.complete_steer(task_id,turn_id,ws_id,&mut steering,if ok {"accepted"}else{"rejected"}).await?;
                                    }
                                    ade_core::providers::Effect::Send(val) => {
                                        stdin.send(&val).await?;
                                    }
                                    ade_core::providers::Effect::Ready => {
                                        if stop_requested {finished=Some(Finish::Stopped);break}
                                        ready=true;
                                        let wait_for_commands = (manual_compaction || auto_compaction)
                                            && profile.provider == Provider::Antigravity;
                                        send_deadline = Some(tokio::time::Instant::now()
                                            + Duration::from_secs(if wait_for_commands { 2 } else { 0 }));
                                    }
                                    ade_core::providers::Effect::NativeSessionId(id) => {
                                        usage_thread_id = Some(id.clone());
                                        self.inner.store.native_session(task_id, turn_id, id).await?;
                                    }
                                    ade_core::providers::Effect::TextDelta(text) => {
                                        if compacting {
                                            continue;
                                        }
                                        buffer.push_str(&text);
                                        if buffer.len()>=16384{self.flush_text(task_id,turn_id,&mut buffer).await?;}
                                    }
                                    ade_core::providers::Effect::Step { kind, detail } => {
                                        if matches!(detail["type"].as_str(),Some("agentMessage"|"userMessage"|"reasoning")){continue;}
                                        let previous=["id","itemId","toolCallId","tool_use_id"].iter().find_map(|k|detail[*k].as_str()).and_then(|id|timeline.get(id));
                                        let call = build_tool_call(&kind, &detail,previous);
                                        timeline.insert(call.id.clone(),call.clone());
                                        self.inner.store.tool_call(task_id, turn_id, call.clone()).await?;
                                        self.emit_delta(CoreEvent::ToolCall { task_id, turn_id, call });
                                    }
                                    ade_core::providers::Effect::Approval { id, kind, detail } => {
                                        let mut request = format_approval(&id, &kind, &detail);
                                        let rule = approval_fingerprint(provider_kind, &kind, &detail, &cwd).map(|fingerprint| {
                                            (ApprovalRule {
                                                id: Uuid::new_v4(), workspace_id: Some(ws_id),
                                                profile_id: turn.profile_id, cwd: cwd.clone(), title: request.title.clone(),
                                            }, fingerprint)
                                        });
                                        if let Some((scope, fingerprint)) = &rule {
                                            let key = (scope.profile_id, scope.cwd.clone(), fingerprint.clone());
                                            let allowed = self.inner.session_approvals.lock().await.get(&task_id)
                                                .is_some_and(|rules| rules.contains(&key));
                                            if allowed || self.inner.store.matches_approval(scope, fingerprint).await? {
                                                for effect in protocol.decide(&id, true)? {
                                                    if let ade_core::providers::Effect::Send(value) = effect {
                                                        stdin.send(&value).await?;
                                                    }
                                                }
                                                continue;
                                            }
                                            request.can_remember = true;
                                        }
                                        if self.inner.store.request_approval(task_id, turn_id, request.clone()).await? {
                                            pending_approvals.insert(request.id.clone(), PendingRequest { raw_id: id, rule });
                                            self.emit_delta(CoreEvent::ApprovalRequested { task_id, turn_id, request });
                                            self.emit_request_state(ws_id, task_id, TaskState::Ask);
                                        }
                                    }
                                    ade_core::providers::Effect::UserInput { id, questions, message } => {
                                        let request = ApprovalRequest {
                                            id: id.to_string(), title: if message.is_empty() { "模型需要补充信息" } else { "MCP 需要补充信息" }.into(),
                                            details: message,
                                            questions: Some(questions), can_remember: false,
                                        };
                                        if self.inner.store.request_approval(task_id, turn_id, request.clone()).await? {
                                            pending_approvals.insert(request.id, PendingRequest { raw_id: id, rule: None });
                                            self.emit_request_state(ws_id, task_id, TaskState::Ask);
                                        }
                                    }
                                    ade_core::providers::Effect::ProposedPlan(markdown) => {
                                        self.inner.store.proposed_plan(task_id, turn_id, markdown).await?;
                                        self.emit_delta(CoreEvent::TaskChanged { workspace_id: ws_id, task_id });
                                    }
                                    ade_core::providers::Effect::ApprovalCancelled(id) => {
                                        let key = id.to_string();
                                        if pending_approvals.remove(&key).is_some() {
                                            let state = self.inner.store.resolve_request(task_id, turn_id, &key, "cancelled", false).await?;
                                            self.emit_request_state(ws_id, task_id, state);
                                        }
                                    }
                                    ade_core::providers::Effect::Usage { input, cached, output, written, reasoning, .. } => {
                                        let first = pending_usage.is_none();
                                        let counts = pending_usage.get_or_insert_with(Default::default);
                                        counts.input = counts.input.saturating_add(input);
                                        counts.cached = counts.cached.saturating_add(cached);
                                        counts.output = counts.output.saturating_add(output);
                                        let sum = |a:Option<u64>,b:Option<u64>| if first { b } else { a.zip(b).map(|(x,y)|x.saturating_add(y)) };
                                        counts.written = sum(counts.written,written);
                                        counts.reasoning = sum(counts.reasoning,reasoning);
                                    }
                                    ade_core::providers::Effect::CodexUsage { total, last } => {
                                        if let Some(thread) = &usage_thread_id {
                                            let sample = usage::usage_sample(task_id, &turn, Default::default());
                                            let stored = self.inner.store.record_codex_usage(sample, thread, total, last, resumed_usage, first_usage_notification).await;
                                            if stored.is_ok() {
                                                first_usage_notification = false;
                                            }
                                            self.publish_usage(task_id, turn_id, stored).await;
                                        }
                                    }
                                    ade_core::providers::Effect::ContextUsage { used, window } => {
                                        if compacting {
                                            compaction_context = Some((used, window));
                                        } else {
                                            self.note_context_usage(ws_id, task_id, turn_id, used, window).await;
                                        }
                                    }
                                    ade_core::providers::Effect::Compaction { completed, used } => {
                                        compacting = false;
                                        if completed {
                                            let prior = task.context_usage.as_ref().filter(|usage| task.turns.iter().any(|seen| {
                                                seen.id == usage.turn_id
                                                    && seen.profile_id == turn.profile_id
                                                    && seen.model == turn.model
                                            }));
                                            if let Some((used, prior)) = used.zip(prior) {
                                                self.note_context_usage(ws_id, task_id, turn_id, used, prior.window_tokens.into()).await;
                                            } else if let Some((used, window)) = compaction_context.take() {
                                                self.note_context_usage(ws_id, task_id, turn_id, used, window).await;
                                            } else {
                                                self.inner.store.clear_context_usage(task_id, turn_id).await?;
                                                self.emit_delta(CoreEvent::TaskChanged { workspace_id: ws_id, task_id });
                                            }
                                            self.record_notice(task_id, turn_id, "上下文已压缩").await;
                                        }
                                        if manual_compaction {
                                            finished = Some(if completed {
                                                Finish::Done { changed_files: Vec::new(), files: Vec::new() }
                                            } else {
                                                Finish::Failed("提供方未确认上下文压缩，请检查会话状态".into())
                                            });
                                            cancellation.cancel();
                                        } else if stop_requested {
                                            finished = Some(Finish::Stopped);
                                        } else {
                                            if !completed {
                                                self.record_notice(task_id, turn_id, "自动压缩未完成，继续发送当前消息").await;
                                            }
                                            self.inner.store.mark_delivery(turn_id,"sending").await?;
                                            for e in protocol.prompt_with_images(&wire_prompt,&images,None)? {
                                                if let ade_core::providers::Effect::Send(value) = e {
                                                    stdin.send(&value).await?;
                                                }
                                            }
                                        }
                                    }
                                    ade_core::providers::Effect::Notice(msg) => {
                                        self.record_notice(task_id, turn_id, msg).await;
                                    }
                                    ade_core::providers::Effect::Quota(value) => {
                                        self.note_provider_quota(&profile, &value).await;
                                    }
                                    ade_core::providers::Effect::Failed(reason) => {
                                        finished = Some(Finish::Failed(reason.into()));
                                        cancellation.cancel();
                                    }
                                    ade_core::providers::Effect::Completed => {
                                        finished = Some(Finish::Done {
                                            changed_files: Vec::new(),
                                            files: Vec::new(),
                                        });
                                        cancellation.cancel();
                                    }
                                    ade_core::providers::Effect::Stopped { .. } => {
                                        finished = Some(Finish::Stopped);
                                        cancellation.cancel();
                                    }
                                }
                            }
                        }
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            stdout_open = false;
                            if process_exit.is_some() {
                                finished = Some(if stop_requested {
                                    Finish::Stopped
                                } else {exit_failure(&stderr_buf,process_exit.as_ref())
                                });
                            }
                        }
                        Err(err) => {
                            finished = Some(Finish::Failed(format!("读取 CLI 输出失败: {err}")));
                            cancellation.cancel();
                        }
                    }
                }
                err_line = stderr_lines.next_line(), if stderr_open => {
                    match err_line {
                        Ok(Some(line)) => {
                            if stderr_buf.len() < MAX_STDERR_BYTES {
                                if !stderr_buf.is_empty() {
                                    stderr_buf.push('\n');
                                }
                                let remain = MAX_STDERR_BYTES - stderr_buf.len();
                                let slice: String = line.chars().take(remain).collect();
                                stderr_buf.push_str(&slice);
                            }
                        }
                        _ => stderr_open = false,
                    }
                }
                ctrl = control_rx.recv() => {
                    match ctrl {
                        Some(control @ (TurnControl::Stop | TurnControl::StopAndAdvance)) => {
                            stop_requested = true;
                            steer_requested |= matches!(control, TurnControl::StopAndAdvance);
                            if let Ok(effects) = protocol.interrupt() {
                                for effect in effects {
                                    match effect {
                                        ade_core::providers::Effect::Send(value) => {
                                            let _ = stdin.send(&value).await;
                                        }
                                        ade_core::providers::Effect::ApprovalCancelled(id) => {
                                            let key = id.to_string();
                                            if pending_approvals.remove(&key).is_some() {
                                                let state = self.inner.store.resolve_request(task_id, turn_id, &key, "cancelled", false).await?;
                                                self.emit_request_state(ws_id, task_id, state);
                                            }
                                        }
                                        _ => (),
                                    }
                                }
                            }
                            if !kill_scheduled {
                                kill_scheduled = true;
                                let cancel_clone = cancellation.clone();
                                tokio::spawn(async move {
                                    sleep(Duration::from_secs(3)).await;
                                    cancel_clone.cancel();
                                });
                            }
                        }
                        Some(TurnControl::Steer { promote, message, reply }) => {
                            let result:Result<()>=async {
                                ensure!(!steer_expired,"上次插话未获确认，本轮请使用排队");
                                ensure!(steering.is_none()&&!stop_requested&&ready,"上一条插话尚未确认或当前轮次无法插话");
                                let (prompt,images)=self.resolve_input(task_id,&message.prompt,&message.refs).await?;
                                let effects=protocol.prompt_with_images(&prompt,&images,Some(message.id))?;
                                self.inner.store.begin_steer(task_id,turn_id,&message,promote).await?;
                                for effect in effects{
                                    if let ade_core::providers::Effect::Send(value)=effect{
                                        if let Err(err)=stdin.send(&value).await{
                                            self.inner.store.finish_steer(task_id,turn_id,&message,"uncertain").await?;
                                            return Err(err)
                                        }
                                    }
                                }
                                Ok(())
                            }.await;
                            match result {
                                Ok(())=>steering=Some(context::PendingSteer{message,reply,deadline:tokio::time::Instant::now()+Duration::from_secs(30)}),
                                Err(err)=>{let _=reply.send(Err(err));}
                            }
                        }
                        Some(TurnControl::Approve { request_id, answer, reply }) => {
                            let deny = matches!(answer, RequestAnswer::Approval(ApprovalDecision::Deny));
                            let preparation = (|| -> Result<_> {
                                let request = pending_approvals.get(&request_id).context("审批或追问已失效")?;
                                let remember = match &answer {
                                    RequestAnswer::Approval(ApprovalDecision::AllowSession | ApprovalDecision::AllowAlways | ApprovalDecision::AllowGlobal) =>
                                        Some(request.rule.clone().context("当前请求仅支持允许本次")?),
                                    _ => None,
                                };
                                let effects = match &answer {
                                    RequestAnswer::Approval(_) => protocol.decide(&request.raw_id, !deny)?,
                                    RequestAnswer::Input(Some(answers)) => protocol.answer_input(&request.raw_id, answers.clone())?,
                                    RequestAnswer::Input(None) => protocol.decline_input(&request.raw_id)?,
                                };
                                Ok((effects, remember))
                            })();
                            let (effects, remember) = match preparation {
                                Ok(value) => value,
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                    continue;
                                }
                            };
                            pending_approvals.remove(&request_id);
                            let result: Result<()> = async {
                                for effect in effects {
                                    match effect {
                                        ade_core::providers::Effect::Send(value) => stdin.send(&value).await?,
                                        ade_core::providers::Effect::ApprovalCancelled(id) => {
                                            let key = id.to_string();
                                            if pending_approvals.remove(&key).is_some() {
                                                self.inner.store.resolve_request(task_id, turn_id, &key, "cancelled", false).await?;
                                            }
                                        }
                                        _ => (),
                                    }
                                }
                                let status = match answer {
                                    RequestAnswer::Approval(ApprovalDecision::Deny) => "denied",
                                    RequestAnswer::Approval(_) => "allowed",
                                    RequestAnswer::Input(Some(_)) => "answered",
                                    RequestAnswer::Input(None) => "declined",
                                };
                                let state = self.inner.store.resolve_request(task_id, turn_id, &request_id, status, deny).await?;
                                self.emit_request_state(ws_id, task_id, state);
                                if let Some((mut scope, fingerprint)) = remember {
                                    match answer {
                                        RequestAnswer::Approval(ApprovalDecision::AllowAlways) =>
                                            self.inner.store.remember_approval(&scope, &fingerprint).await?,
                                        RequestAnswer::Approval(ApprovalDecision::AllowGlobal) => {
                                            scope.workspace_id = None;
                                            self.inner.store.remember_approval(&scope, &fingerprint).await?;
                                        }
                                        RequestAnswer::Approval(ApprovalDecision::AllowSession) => {
                                            self.inner.session_approvals.lock().await.entry(task_id).or_default()
                                                .insert((scope.profile_id, scope.cwd, fingerprint));
                                        }
                                        _ => (),
                                    }
                                }
                                Ok(())
                            }.await;
                            if let Err(err) = &result {
                                finished = Some(Finish::Failed(format!("处理会话请求失败: {err}")));
                                cancellation.cancel();
                            } else if deny {
                                stop_requested = true;
                                steer_requested = true;
                                if !kill_scheduled {
                                    kill_scheduled = true;
                                    let cancel_clone = cancellation.clone();
                                    tokio::spawn(async move {
                                        sleep(Duration::from_secs(2)).await;
                                        cancel_clone.cancel();
                                    });
                                }
                            }
                            let _ = reply.send(result);
                        }
                        None => {}
                    }
                }
                code = session.wait(), if process_exit.is_none() => {
                    process_exit = Some(code);
                    if !stdout_open {
                        finished = Some(if stop_requested {
                            Finish::Stopped
                        } else {exit_failure(&stderr_buf,process_exit.as_ref())
                        });
                    }
                }
            }
        }

        self.flush_text(task_id, turn_id, &mut buffer).await?;
        self.complete_steer(task_id, turn_id, ws_id, &mut steering, "uncertain")
            .await?;
        cancellation.cancel();
        if process_exit.is_none() {
            let _ = session.wait().await;
        }
        self.inner
            .turns
            .lock()
            .await
            .retain(|id, run| *id != task_id || run.turn_id != turn_id);

        if let Some(counts) = pending_usage {
            let sample = usage::usage_sample(task_id, &turn, counts);
            self.publish_usage(
                task_id,
                turn_id,
                self.inner.store.record_usage(&sample).await,
            )
            .await;
        }
        let result = finished.unwrap_or(Finish::Stopped);
        if let Finish::Failed(reason) = &result {
            if reason.starts_with("原生会话已失效") {
                if let Some(stale) = requested_native {
                    self.inner
                        .store
                        .save_setting(
                            &format!("invalid_session:{}:{}", task_id, turn.profile_id),
                            &Value::String(stale),
                        )
                        .await?;
                }
            }
            if !ready
                && attempt < 2
                && !stop_requested
                && (reason.starts_with("网络连接中断")
                    || reason.starts_with("服务繁忙")
                    || reason.starts_with("原生会话已失效"))
            {
                bail!("{}", reason);
            }
        }
        let final_state = match &result {
            Finish::Done { .. } => TaskState::Done,
            Finish::Stopped => TaskState::Stop,
            Finish::Failed(_) => TaskState::Failed,
        };
        let changes =
            match tokio::task::spawn_blocking(move || collect_turn_changes(&cwd, before.as_ref()))
                .await?
            {
                Ok(changes) => changes,
                Err(error) => {
                    self.record_notice(
                        task_id,
                        turn_id,
                        &format!("读取本轮 Git 变更失败: {error}"),
                    )
                    .await;
                    None
                }
            };
        let hold_queue = self.quota_exhausted(turn.profile_id, &turn.model).await;
        let unread = self.is_unread(task_id).await;
        let transition = self
            .inner
            .store
            .finish_controlled(
                task_id,
                turn_id,
                result,
                unread,
                steer_requested,
                changes,
                hold_queue,
            )
            .await?;

        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: final_state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id,
        });
        if self.inner.app.is_some() && matches!(final_state, TaskState::Done | TaskState::Failed) {
            let viewing = !self.is_unread(task_id).await;
            let prefs = self.compaction_settings().await.unwrap_or_default();
            let now = chrono::Local::now();
            use chrono::Timelike;
            let kind = if final_state == TaskState::Done {
                "done"
            } else {
                "failed"
            };
            if crate::notify::should_notify(
                &prefs,
                (now.hour() as u8, now.minute() as u8),
                kind,
                viewing,
            ) {
                let body = if final_state == TaskState::Done {
                    "会话已完成"
                } else {
                    "会话执行失败，请检查详情"
                };
                crate::notify::send_windows_toast(&transition.task.title, body);
            }
        }
        if let Some(next) = transition.start {
            self.emit_delta(CoreEvent::StateChanged {
                task_id: next.id,
                state: TaskState::Run,
            });
            if let Ok(next_ws) = self.inner.store.workspace_id(next.id).await {
                self.emit_delta(CoreEvent::TaskChanged {
                    workspace_id: next_ws,
                    task_id: next.id,
                });
            }
            self.spawn_turn(next);
        }
        if compact_settings.compact_idle
            && percent > 0
            && !manual_compaction
            && final_state == TaskState::Done
            && profile.provider == Provider::Codex
            && transition.task.kind == TaskKind::Root
            && transition
                .task
                .context_usage
                .as_ref()
                .is_some_and(|usage| usage.turn_id == turn_id)
        {
            self.schedule_idle_compaction(task_id, turn_id);
        }
        Ok(())
    }

    pub async fn stop_turn(&self, task_id: Uuid, turn_id: Uuid) -> Result<()> {
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|t| t.turn_id == turn_id)
            .map(|t| t.control.clone());
        if let Some(tx) = tx {
            let _ = tx.send(TurnControl::Stop);
            return Ok(());
        }
        if self
            .inner
            .store
            .task(task_id)
            .await
            .is_ok_and(|t| !t.state.is_live())
        {
            return Ok(());
        }
        let unread = self.is_unread(task_id).await;
        let transition = self
            .inner
            .store
            .finish(task_id, turn_id, Finish::Stopped, unread)
            .await?;
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: TaskState::Stop,
        });
        if let Ok(ws_id) = self.inner.store.workspace_id(task_id).await {
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id: ws_id,
                task_id,
            });
        }
        if let Some(next) = transition.start {
            self.spawn_turn(next);
        }
        Ok(())
    }

    fn emit_request_state(&self, workspace_id: Uuid, task_id: Uuid, state: TaskState) {
        self.emit_delta(CoreEvent::StateChanged { task_id, state });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
            task_id,
        });
    }

    pub async fn approval_rules(&self) -> Result<Vec<ApprovalRule>> {
        self.inner.store.approval_rules().await
    }

    pub async fn remove_approval_rule(&self, id: Uuid) -> Result<()> {
        self.inner.store.remove_approval_rule(id).await
    }

    pub async fn execute_plan(&self, task_id: Uuid, turn_id: Uuid) -> Result<SendResult> {
        let _execution = self.inner.git_mutations.lock().await;
        let task = self.inner.store.task(task_id).await?;
        let turn = task
            .turns
            .last()
            .filter(|turn| {
                turn.id == turn_id && turn.state == TaskState::Done && task.state == TaskState::Done
            })
            .context("计划已失效或已有后续轮次")?;
        let plan = turn
            .proposed_plan
            .as_deref()
            .context("该轮次没有可执行的计划")?;
        ensure!(task.kind != TaskKind::Side, "请在主会话执行计划");
        self.account_profile(turn.profile_id).await?;
        let outcome = self
            .inner
            .store
            .send(SendInput {
                task_id,
                prompt: format!("请按已批准的计划实施。遇到需要确认的决定时先询问。\n\n{plan}"),
                refs: Vec::new(),
                profile_id: turn.profile_id,
                model: turn.model.clone(),
                effort: turn.effort.clone(),
                mode: ApprovalMode::Ask,
                dir: task.dir,
                conflict: None,
            })
            .await?;
        self.publish_send_outcome(task_id, outcome).await
    }

    pub async fn answer_user_input(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        answers: Option<BTreeMap<String, Vec<String>>>,
    ) -> Result<()> {
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|turn| turn.turn_id == turn_id)
            .map(|turn| turn.control.clone())
            .context("追问所对应的轮次已结束")?;
        let (reply, result) = oneshot::channel();
        tx.send(TurnControl::Approve {
            request_id,
            answer: RequestAnswer::Input(answers),
            reply,
        })
        .map_err(|_| anyhow!("追问所对应的轮次已结束"))?;
        result.await.context("追问所对应的轮次已结束")?
    }

    pub async fn decide_approval(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        decision: ApprovalDecision,
    ) -> Result<()> {
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|t| t.turn_id == turn_id)
            .map(|t| t.control.clone());
        if let Some(tx) = tx {
            let (reply_tx, reply_rx) = oneshot::channel();
            tx.send(TurnControl::Approve {
                request_id,
                answer: RequestAnswer::Approval(decision),
                reply: reply_tx,
            })
            .map_err(|_| anyhow!("运行轮次已结束，无法处理审批"))?;
            return reply_rx
                .await
                .map_err(|_| anyhow!("运行轮次已结束，无法确认审批结果"))?;
        }
        ensure!(
            decision == ApprovalDecision::Deny,
            "运行进程已不在活跃状态，无法继续执行，请拒绝或重新发送"
        );
        let transition = self
            .inner
            .store
            .approve(task_id, turn_id, &request_id, decision)
            .await?;
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: transition.task.state,
        });
        if let Ok(ws_id) = self.inner.store.workspace_id(task_id).await {
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id: ws_id,
                task_id,
            });
        }
        if let Some(next) = transition.start {
            self.spawn_turn(next);
        }
        Ok(())
    }

    pub async fn rollback_preview(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
    ) -> Result<RollbackPreview> {
        let mode = mode.as_deref().unwrap_or("files");
        ensure!(
            matches!(mode, "files" | "conversation" | "fork"),
            "无效的回滚方式"
        );
        let task = self.inner.store.task(task_id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "当前会话无法回滚"
        );
        let index = task
            .turns
            .iter()
            .position(|turn| turn.id == turn_id)
            .context("找不到转折点")?;
        let mut preview = RollbackPreview {
            rounds: task.turns.len() - index,
            commits: 0,
            files: Vec::new(),
            branch: None,
            revision: task.turns.last().unwrap().id.to_string(),
        };
        if mode == "conversation" {
            return Ok(preview);
        }
        let reference = task.turns[index]
            .snapshot_ref
            .clone()
            .context("找不到文件转折点")?;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            let target = git::load_checkpoint(&root, &reference)?;
            let state = git::inspect_workspace(&root)?;
            let mut files: Vec<_> =
                git::range_changes(&root, &state.files_tree, &target.files_tree)?
                    .into_iter()
                    .map(|change| change.path)
                    .collect();
            files.extend(
                git::range_changes(&root, &state.index_tree, &target.index_tree)?
                    .into_iter()
                    .map(|change| change.path),
            );
            files.sort();
            files.dedup();
            if let (Some(from), Some(to)) = (
                target.repository.head.as_deref(),
                state.repository.head.as_deref(),
            ) {
                preview.commits = git::commits_since(&root, from, to)?;
            }
            preview.files = files;
            preview.revision = serde_json::to_string(&(&preview.revision, &state))?;
            preview.branch = state.repository.branch;
            Ok(preview)
        })
        .await?
    }

    pub async fn rollback_turn(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
    ) -> Result<Task> {
        self.rollback_confirmed(task_id, turn_id, mode, None).await
    }

    pub async fn rollback_confirmed(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
        revision: Option<String>,
    ) -> Result<Task> {
        let mode = mode.as_deref().unwrap_or("files");
        ensure!(
            matches!(mode, "files" | "conversation" | "fork"),
            "无效的回滚方式"
        );
        let _guard = self.inner.git_mutations.lock().await;
        if let Some(revision) = revision {
            let current = self
                .rollback_preview(task_id, turn_id, Some(mode.into()))
                .await?;
            ensure!(
                current.revision == revision,
                "工作区或对话已变化，请重新预览回滚"
            );
        }
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let updated = if mode == "conversation" {
            self.inner
                .store
                .prepare_rollback(task_id, turn_id, false, None)
                .await?
                .commit()
                .await?
        } else {
            let (ws, _, root) = self.task_root(task_id).await?;
            let task = self.inner.store.task(task_id).await?;
            let snapshot_ref = task
                .turns
                .iter()
                .find(|turn| turn.id == turn_id)
                .and_then(|turn| turn.snapshot_ref.clone())
                .context("找不到文件转折点")?;
            if mode == "fork" {
                let id = Uuid::new_v4();
                let mut trees = self.inner.worktrees.lock().await;
                let mut pending = self
                    .inner
                    .store
                    .prepare_rollback(task_id, turn_id, true, Some(id))
                    .await?;
                let tree = tokio::task::spawn_blocking(move || {
                    let checkpoint = git::load_checkpoint(&root, &snapshot_ref)?;
                    git::fork_worktree(&ws.path, &id.to_string(), &root, &checkpoint)
                })
                .await??;
                let mut next_trees = trees.clone();
                next_trees.insert(id, tree.clone());
                let publish = async {
                    pending
                        .set_worktrees(WORKTREES_KEY, &serde_json::to_string(&next_trees)?)
                        .await?;
                    pending.commit().await
                }
                .await;
                let updated = publish.with_context(|| {
                    format!("未能保存分叉会话，工作树保留于 {}", tree.path.display())
                })?;
                *trees = next_trees;
                updated
            } else {
                let worktree = if task.dir == TaskDir::Tree {
                    Some(self.require_worktree(task_id).await?)
                } else {
                    None
                };
                let pending = self
                    .inner
                    .store
                    .prepare_rollback(task_id, turn_id, true, None)
                    .await?;
                let restore_root = root.clone();
                let backup = tokio::task::spawn_blocking(move || {
                    let checkpoint = git::load_checkpoint(&restore_root, &snapshot_ref)?;
                    if checkpoint.repository.root != git::discover(&restore_root)?.root {
                        let tree = worktree.context("转折点属于其他工作树")?;
                        git::restore_inherited(&tree, &checkpoint)
                    } else {
                        git::restore(&restore_root, &checkpoint)
                    }
                })
                .await??;
                match pending.commit().await {
                    Ok(task) => task,
                    Err(error) => {
                        if let Err(recovery) =
                            tokio::task::spawn_blocking(move || git::restore(&root, &backup))
                                .await?
                        {
                            return Err(error.context(format!(
                                "无法保存对话回滚，恢复工作区失败: {recovery:#}"
                            )));
                        }
                        return Err(error.context("无法保存对话回滚，工作区已恢复到操作前"));
                    }
                }
            }
        };
        if mode != "fork" {
            self.inner.discards.lock().await.remove(&task_id);
        }
        self.emit_delta(CoreEvent::StateChanged {
            task_id: updated.id,
            state: updated.state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id: updated.id,
        });
        Ok(updated)
    }

    pub async fn list_files(&self, task_id: Uuid, query: String) -> Result<Vec<String>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || walk_files(&root, &query)).await?
    }

    pub async fn read_file(&self, task_id: Uuid, path: String) -> Result<String> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || {
            let target = resolve_safe_file(&root, &path)?;
            let meta = fs::metadata(&target)?;
            ensure!(meta.len() <= MAX_READ_BYTES, "文件过大，暂不支持预览");
            let bytes = fs::read(&target)?;
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        })
        .await?
    }

    pub async fn open_external(&self, task_id: Uuid, target: String) -> Result<()> {
        self.open_external_at(task_id, target, None, None).await
    }

    pub async fn open_external_at(
        &self,
        task_id: Uuid,
        target: String,
        path: Option<String>,
        line: Option<u32>,
    ) -> Result<()> {
        let (_, _, root) = self.task_root(task_id).await?;
        let canonical = strip_verbatim(root.canonicalize().context("工作区目录不可访问")?);
        let file_target = path
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .map(|rel| resolve_safe_file(&canonical, rel).map(strip_verbatim))
            .transpose()?;
        match target.as_str() {
            "folder" => {
                let mut cmd = Command::new("explorer.exe");
                if let Some(file) = file_target {
                    cmd.arg("/select,").arg(file);
                } else {
                    cmd.arg(&canonical);
                }
                cmd.spawn().context("无法打开文件夹")?;
            }
            "editor" => {
                let editor = self
                    .inner
                    .store
                    .setting(PREFERENCES_KEY)
                    .await?
                    .and_then(|v| serde_json::from_value::<Preferences>(v).ok())
                    .map(|p| p.editor)
                    .unwrap_or_else(|| "VS Code".into());
                let key = editor.trim().to_ascii_lowercase();
                let candidates: &[&str] = match key.as_str() {
                    "cursor" => &["cursor.cmd", "cursor.exe"],
                    "windsurf" => &["windsurf.cmd", "windsurf.exe"],
                    "zed" => &["zed.exe", "zed.cmd"],
                    "neovim" | "nvim" => &["nvim.exe", "nvim.cmd"],
                    "vs code" | "vscode" | "code" => &["code.cmd", "code.exe"],
                    other => bail!("不支持的编辑器: {other}"),
                };
                let exe = candidates.iter().find_map(|name| find_on_path(name));
                let Some(exe) = exe else {
                    bail!("未在 PATH 中找到 {editor}，请先安装或切换其他编辑器");
                };
                let mut cmd = Command::new(exe);
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                if let Some(file) = file_target {
                    if matches!(
                        key.as_str(),
                        "vs code" | "vscode" | "code" | "cursor" | "windsurf"
                    ) {
                        let loc = match line {
                            Some(n) if n > 0 => format!("{}:{n}", file.display()),
                            _ => file.display().to_string(),
                        };
                        cmd.args(["-g", &loc]);
                    } else if matches!(key.as_str(), "neovim" | "nvim") {
                        if let Some(n) = line.filter(|&n| n > 0) {
                            cmd.arg(format!("+{n}"));
                        }
                        cmd.arg(&file);
                    } else {
                        let loc = match line {
                            Some(n) if n > 0 => format!("{}:{n}", file.display()),
                            _ => file.display().to_string(),
                        };
                        cmd.arg(loc);
                    }
                } else {
                    cmd.arg(&canonical);
                }
                cmd.spawn().context("无法打开编辑器")?;
            }
            _ => bail!("不支持的外部打开目标: {target}"),
        }
        Ok(())
    }

    pub async fn git_changes(&self, task_id: Uuid) -> Result<Vec<GitChange>> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            Ok(git::changes(&root)?
                .into_iter()
                .map(to_git_change)
                .collect())
        })
        .await?
    }

    pub async fn git_diff(
        &self,
        task_id: Uuid,
        path: String,
        turn_id: Option<Uuid>,
    ) -> Result<String> {
        if let Some(turn_id) = turn_id {
            let task = self.inner.store.task(task_id).await?;
            let turn = task
                .turns
                .iter()
                .find(|turn| turn.id == turn_id)
                .context("轮次已不存在")?;
            let file = turn
                .changed_files
                .iter()
                .find(|file| normalize_rel_str(&file.path) == path)
                .context("文件不在本轮变更列表")?;
            if let (Some(from), Some(to)) = (&turn.snapshot_ref, &turn.end_snapshot_ref) {
                let before = from.clone();
                let after = to.clone();
                let ws_id = self.inner.store.workspace_id(task_id).await?;
                let root = self.inner.store.workspace(ws_id).await?.path;
                return tokio::task::spawn_blocking(move || {
                    let from = git::load_checkpoint(&root, &before)?;
                    let to = git::load_checkpoint(&root, &after)?;
                    git::checkpoint_diff(&root, &from, &to, &path)
                })
                .await?;
            }
            return Ok(file.hunks.join("\n"));
        }
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::diff(&root, &path)).await?
    }

    async fn git_review_range(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
    ) -> Result<(PathBuf, String, String)> {
        let task = self.inner.store.task(task_id).await?;
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let root = self.inner.store.workspace_info(ws_id).await?.path;
        let turn_checkpoint = |id: &Uuid, end: bool| {
            task.turns
                .iter()
                .find(|turn| &turn.id == id)
                .and_then(|turn| {
                    if end {
                        turn.end_snapshot_ref.as_ref()
                    } else {
                        turn.snapshot_ref.as_ref()
                    }
                })
                .cloned()
                .context("找不到该轮转折点")
        };
        let (from, to) = match scope {
            GitReviewScope::Turn { turn_id } => (
                turn_checkpoint(&turn_id, false)?,
                turn_checkpoint(&turn_id, true)?,
            ),
            GitReviewScope::Session => {
                let start = task
                    .turns
                    .iter()
                    .find_map(|turn| turn.snapshot_ref.clone())
                    .context("没有起始转折点")?;
                let end = task
                    .turns
                    .iter()
                    .rev()
                    .find_map(|turn| turn.end_snapshot_ref.clone())
                    .context("没有已结束的转折点")?;
                (start, end)
            }
            GitReviewScope::Checkpoints { from_turn, to_turn } => (
                turn_checkpoint(&from_turn, false)?,
                turn_checkpoint(&to_turn, false)?,
            ),
            GitReviewScope::Commit { commit } => {
                return tokio::task::spawn_blocking(move || {
                    let (from, to) = git::commit_range(&root, &commit)?;
                    Ok((root, from, to))
                })
                .await?
            }
            GitReviewScope::Working => bail!("当前工作区没有历史范围"),
        };
        tokio::task::spawn_blocking(move || {
            let from = git::load_checkpoint(&root, &from)?;
            let to = git::load_checkpoint(&root, &to)?;
            Ok((root, from.files_tree, to.files_tree))
        })
        .await?
    }

    pub async fn git_review_files(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
    ) -> Result<Vec<FileChange>> {
        if matches!(&scope, GitReviewScope::Working) {
            return Ok(self.git_refresh(task_id).await?.files);
        }
        if let GitReviewScope::Turn { turn_id } = &scope {
            let task = self.inner.store.task(task_id).await?;
            let turn = task
                .turns
                .into_iter()
                .find(|turn| turn.id == *turn_id)
                .context("轮次已不存在")?;
            if turn.snapshot_ref.is_none() || turn.end_snapshot_ref.is_none() {
                return Ok(turn.changed_files);
            }
        }
        let (root, from, to) = self.git_review_range(task_id, scope).await?;
        tokio::task::spawn_blocking(move || {
            git::range_changes(&root, &from, &to)?
                .into_iter()
                .map(|change| {
                    let patch = git::range_diff(&root, &from, &to, &change, false)?;
                    Ok(summarize_change(change, patch))
                })
                .collect()
        })
        .await?
    }

    pub async fn git_review_diff(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
        path: String,
        ignore_whitespace: bool,
    ) -> Result<String> {
        match &scope {
            GitReviewScope::Working => {
                let (_, _, root) = self.task_root(task_id).await?;
                return tokio::task::spawn_blocking(move || {
                    git::diff_with_whitespace(&root, &path, ignore_whitespace)
                })
                .await?;
            }
            GitReviewScope::Turn { turn_id } if !ignore_whitespace => {
                return self.git_diff(task_id, path, Some(*turn_id)).await
            }
            _ => {}
        }
        let (root, from, to) = self.git_review_range(task_id, scope).await?;
        tokio::task::spawn_blocking(move || {
            let change = git::range_changes(&root, &from, &to)?
                .into_iter()
                .find(|change| change.path == path)
                .context("文件不在该比较范围内")?;
            git::range_diff(&root, &from, &to, &change, ignore_whitespace)
        })
        .await?
    }

    pub async fn git_refresh(&self, task_id: Uuid) -> Result<Task> {
        let _guard = self.inner.git_mutations.lock().await;
        self.refresh_git_files(task_id).await
    }

    async fn refresh_git_files(&self, task_id: Uuid) -> Result<Task> {
        let (ws, _, root) = self.task_root(task_id).await?;
        let mut files = tokio::task::spawn_blocking(move || collect_file_changes(&root)).await??;
        let task = self
            .inner
            .store
            .update_task(task_id, |task| {
                retain_review(&mut files, &task.files);
                task.files = files;
                Ok(())
            })
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        Ok(task)
    }

    pub async fn git_file_action(
        &self,
        task_id: Uuid,
        path: String,
        expected_preview: String,
        action: GitFileAction,
    ) -> Result<Task> {
        let _guard = self.inner.git_mutations.lock().await;
        let (_, task, root) = self.task_root(task_id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "会话运行中或已归档"
        );
        if task.dir == TaskDir::Current {
            self.ensure_idle_project(task_id).await?;
        }
        tokio::task::spawn_blocking(move || -> Result<()> {
            let repository = git::discover(&root)?;
            let change = git::changes(&root)?
                .into_iter()
                .find(|change| change.path == path)
                .context("文件已不在变更列表")?;
            let patch = git::worktree_diff(&root, repository.head.as_deref(), &change)?;
            ensure!(
                truncate_diff(patch.clone()) == expected_preview,
                "文件差异已变化，请刷新后重试"
            );
            match action {
                GitFileAction::Stage => git::stage_file(&root, &change, true),
                GitFileAction::Unstage => git::stage_file(&root, &change, false),
                GitFileAction::Restore => git::restore_file(&root, &change),
                GitFileAction::StageHunk { header } => {
                    git::apply_worktree_hunk(&root, &change, &patch, &header, true)
                }
                GitFileAction::RestoreHunk { header } => {
                    git::apply_worktree_hunk(&root, &change, &patch, &header, false)
                }
            }
        })
        .await??;
        self.refresh_git_files(task_id).await
    }

    pub async fn git_commit(
        &self,
        task_id: Uuid,
        paths: Vec<String>,
        message: String,
    ) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (ws, _, root) = self.task_root(task_id).await?;
        let commit_root = root.clone();
        let committed_paths = paths.clone();
        let commit_msg = message.clone();
        let (sha, remaining_files) = tokio::task::spawn_blocking(move || {
            let sha = git::commit_selected(&commit_root, &paths, &message)?;
            let remaining =
                collect_file_changes(&commit_root).context("提交已完成，刷新 Git 失败")?;
            Ok::<_, anyhow::Error>((sha, remaining))
        })
        .await??;
        let commit_record = Commit {
            sha: sha.clone(),
            message: commit_msg,
            time: Utc::now(),
            files: committed_paths
                .into_iter()
                .map(|p| FileChange {
                    path: PathBuf::from(p),
                    kind: ChangeKind::M,
                    plus: 0,
                    minus: 0,
                    hunks: Vec::new(),
                    selected: false,
                    reviewed: true,
                    comments: Vec::new(),
                })
                .collect(),
        };
        let log_record = commit_record.clone();
        self.inner
            .store
            .update_task(task_id, |t| {
                let mut remaining_files = remaining_files;
                retain_review(&mut remaining_files, &t.files);
                t.files = remaining_files;
                t.log.insert(0, log_record);
                t.commit_draft.clear();
                Ok(())
            })
            .await?;
        self.inner
            .store
            .append_workspace_commit(ws.id, commit_record)
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        if self.inner.app.is_some() {
            let service = self.clone();
            let ws_id = ws.id;
            tokio::spawn(async move {
                let _ = service.trigger_commit_automations(ws_id).await;
            });
        }
        Ok(sha)
    }

    pub async fn git_merge_prepare(&self, task_id: Uuid) -> Result<MergePreview> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        self.ensure_idle_project(task_id).await?;
        let wt = self.require_worktree(task_id).await?;
        let branch = wt.branch.clone();
        let plan = tokio::task::spawn_blocking(move || git::prepare_merge(&wt)).await??;
        let plan_id = Uuid::new_v4();
        let preview = MergePreview {
            plan_id,
            task_id,
            branch,
            source: plan.source.clone(),
            main: plan.main.clone(),
        };
        let mut merges = self.inner.merges.lock().await;
        merges.retain(|_, (id, _)| *id != task_id);
        merges.insert(plan_id, (task_id, plan));
        Ok(preview)
    }

    pub async fn git_merge(&self, plan_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (task_id, plan) = self
            .inner
            .merges
            .lock()
            .await
            .remove(&plan_id)
            .context("合并预览已失效，请重新准备")?;
        self.ensure_idle_worktree(task_id).await?;
        self.ensure_idle_project(task_id).await?;
        self.inner.discards.lock().await.remove(&task_id);
        let wt_to_remove = plan.worktree.clone();
        let (sha, remove_err) = tokio::task::spawn_blocking(move || {
            let sha = git::merge(&plan)?;
            let remove_err = git::remove_merged(&wt_to_remove)
                .err()
                .map(|e| e.to_string());
            Ok::<_, anyhow::Error>((sha, remove_err))
        })
        .await??;
        if remove_err.is_none() {
            self.inner.worktrees.lock().await.remove(&task_id);
            let _ = self.persist_worktrees().await;
        }
        let _ = self
            .inner
            .store
            .update_task(task_id, |t| {
                t.files.clear();
                Ok(())
            })
            .await;
        let _ = self.inner.store.archive_task(task_id, " · 已合并").await;
        if let Some(err) = remove_err {
            eprintln!("合并成功但清理工作树失败 ({task_id}): {err}");
        }
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: TaskState::Closed,
        });
        if let Ok(ws_id) = self.inner.store.workspace_id(task_id).await {
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id: ws_id,
                task_id,
            });
        }
        Ok(sha)
    }

    pub async fn git_discard(&self, task_id: Uuid) -> Result<DiscardStatus> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        let wt = self.require_worktree(task_id).await?;
        let discard = tokio::task::spawn_blocking(move || git::discard(&wt)).await??;
        let remaining = discard.remaining();
        let remaining_ms = remaining.as_millis().min(u64::MAX as u128) as u64;
        let token = Uuid::new_v4();
        self.inner
            .discards
            .lock()
            .await
            .insert(task_id, DiscardEntry { token, discard });
        let service = self.clone();
        tokio::spawn(async move {
            sleep(remaining + Duration::from_millis(50)).await;
            let _guard = service.inner.git_mutations.lock().await;
            let entry = {
                let mut map = service.inner.discards.lock().await;
                if map.get(&task_id).is_some_and(|e| e.token == token) {
                    map.remove(&task_id)
                } else {
                    None
                }
            };
            let Some(entry) = entry else {
                return;
            };
            if service.ensure_idle_worktree(task_id).await.is_err() {
                return;
            }
            let res = tokio::task::spawn_blocking(move || entry.discard.finish()).await;
            match res {
                Ok(Ok(_)) => {
                    service.inner.worktrees.lock().await.remove(&task_id);
                    let _ = service.persist_worktrees().await;
                    let _ = service
                        .inner
                        .store
                        .update_task(task_id, |t| {
                            t.files.clear();
                            Ok(())
                        })
                        .await;
                    let _ = service.inner.store.archive_task(task_id, " · 已丢弃").await;
                    service.emit_delta(CoreEvent::StateChanged {
                        task_id,
                        state: TaskState::Closed,
                    });
                    if let Ok(ws_id) = service.inner.store.workspace_id(task_id).await {
                        service.emit_delta(CoreEvent::TaskChanged {
                            workspace_id: ws_id,
                            task_id,
                        });
                    }
                }
                Ok(Err(err)) => {
                    eprintln!("丢弃工作树失败 ({task_id}): {err}");
                    if let Ok(ws_id) = service.inner.store.workspace_id(task_id).await {
                        service.emit_delta(CoreEvent::TaskChanged {
                            workspace_id: ws_id,
                            task_id,
                        });
                    }
                }
                Err(err) => {
                    eprintln!("丢弃工作树任务异常 ({task_id}): {err}");
                }
            }
        });
        Ok(DiscardStatus {
            task_id,
            remaining_ms,
        })
    }

    pub async fn git_undo_discard(&self, task_id: Uuid) -> Result<()> {
        let _guard = self.inner.git_mutations.lock().await;
        let entry = self
            .inner
            .discards
            .lock()
            .await
            .remove(&task_id)
            .context("没有可撤销的丢弃操作")?;
        let wt = entry.discard.undo();
        ensure!(wt.path.is_dir(), "工作树目录已不存在，无法撤销");
        self.inner.worktrees.lock().await.insert(task_id, wt);
        self.persist_worktrees().await?;
        if let Ok(ws_id) = self.inner.store.workspace_id(task_id).await {
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id: ws_id,
                task_id,
            });
        }
        Ok(())
    }

    async fn ensure_idle_worktree(&self, task_id: Uuid) -> Result<()> {
        let task = self.inner.store.task_window(task_id, 0).await?;
        ensure!(
            task.dir == TaskDir::Tree && !task.state.is_live() && task.state != TaskState::Closed,
            "仅可处理未运行且未归档的独立工作树"
        );
        Ok(())
    }

    async fn ensure_idle_project(&self, task_id: Uuid) -> Result<()> {
        let workspace = self.inner.store.workspace_id(task_id).await?;
        ensure!(
            !self.inner.store.current_directory_busy(workspace).await?,
            "项目目录还有会话正在运行"
        );
        Ok(())
    }

    pub async fn git_history(&self, task_id: Uuid, limit: Option<usize>) -> Result<Vec<GitCommit>> {
        let (_, _, root) = self.task_root(task_id).await?;
        let limit = limit.unwrap_or(50).min(500);
        tokio::task::spawn_blocking(move || {
            Ok(git::history(&root, limit)?
                .into_iter()
                .map(to_git_commit)
                .collect())
        })
        .await?
    }

    pub async fn git_refs(&self, task_id: Uuid) -> Result<Vec<GitBranchRef>> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            Ok(git::list_refs(&root)?
                .into_iter()
                .map(|r| GitBranchRef {
                    name: r.name,
                    remote: r.remote,
                    current: r.current,
                    upstream: r.upstream,
                    ahead: r.ahead,
                    behind: r.behind,
                    last_commit: r.last_commit,
                })
                .collect())
        })
        .await?
    }

    pub async fn git_switch_branch(
        &self,
        task_id: Uuid,
        name: String,
        create: bool,
        base: Option<String>,
    ) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        let (ws, _, root) = self.task_root(task_id).await?;
        let branch = tokio::task::spawn_blocking(move || {
            git::switch_branch(&root, &name, create, base.as_deref())
        })
        .await??;
        self.inner
            .store
            .update_task(task_id, |t| {
                t.branch = branch.clone();
                Ok(())
            })
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        Ok(branch)
    }

    pub async fn git_fetch(&self, task_id: Uuid, remote: Option<String>) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::fetch_remote(&root, remote.as_deref())).await?
    }

    pub async fn git_pull(&self, task_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::pull_branch(&root)).await?
    }

    pub async fn git_push(&self, task_id: Uuid, set_upstream: bool) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::push_branch(&root, set_upstream)).await?
    }

    pub async fn git_restore_worktree(&self, task_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (ws, task, _) = self.resolve_task_root(task_id, false).await?;
        ensure!(task.dir == TaskDir::Tree, "当前会话未使用独立工作树");
        let project = ws.path.clone();
        let branch = task.branch.clone();
        let restored =
            tokio::task::spawn_blocking(move || git::restore_worktree(&project, &branch)).await??;
        let path = restored.path.display().to_string();
        self.inner.worktrees.lock().await.insert(task_id, restored);
        self.persist_worktrees().await?;
        Ok(path)
    }

    pub async fn project_scripts(&self, task_id: Uuid) -> Result<Vec<crate::ProjectScriptInfo>> {
        let (_, _, root) = self.task_root(task_id).await?;
        Ok(tokio::task::spawn_blocking(move || crate::scripts::detect_scripts(&root)).await?)
    }

    pub async fn global_search(
        &self,
        query: String,
        workspace_id: Option<Uuid>,
        include_settled: bool,
        limit: usize,
    ) -> Result<Vec<ade_core::SearchHit>> {
        self.inner.store.rebuild_search_index().await?;
        self.inner
            .store
            .global_search(&query, workspace_id, include_settled, limit)
            .await
    }

    pub async fn gh_list_prs(
        &self,
        task_id: Uuid,
        state: String,
        limit: usize,
    ) -> Result<Vec<crate::PullRequestSummary>> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::list_prs(&root, &state, limit)).await?
    }

    pub async fn gh_pr_detail(
        &self,
        task_id: Uuid,
        number: u32,
    ) -> Result<crate::PullRequestDetail> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::pr_detail(&root, number)).await?
    }

    pub async fn gh_pr_diff(&self, task_id: Uuid, number: u32) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::pr_diff(&root, number)).await?
    }

    pub async fn gh_create_pr(
        &self,
        task_id: Uuid,
        title: String,
        body: String,
        base: Option<String>,
        draft: bool,
    ) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            crate::github::create_pr(&root, &title, &body, base.as_deref(), draft)
        })
        .await?
    }

    pub async fn gh_pr_comment(&self, task_id: Uuid, number: u32, body: String) -> Result<()> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::comment_pr(&root, number, &body)).await?
    }

    pub async fn list_dir_entries(
        &self,
        task_id: Uuid,
        rel_dir: String,
    ) -> Result<Vec<crate::FileEntry>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || crate::files::list_dir(&root, &rel_dir)).await?
    }

    pub async fn search_file_contents(
        &self,
        task_id: Uuid,
        query: String,
        limit: usize,
    ) -> Result<Vec<crate::ContentMatch>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        Ok(
            tokio::task::spawn_blocking(move || {
                crate::files::search_contents(&root, &query, limit)
            })
            .await?,
        )
    }

    pub async fn read_file_range(
        &self,
        task_id: Uuid,
        path: String,
        start_line: usize,
        line_count: usize,
    ) -> Result<crate::FileRange> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || {
            crate::files::read_range(&root, &path, start_line, line_count)
        })
        .await?
    }

    pub async fn terminal_history(&self, task_id: Uuid) -> Result<String> {
        Ok(self
            .inner
            .store
            .setting(&format!("terminal_hist:{task_id}"))
            .await?
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default())
    }

    pub async fn mcp_servers(&self, task_id: Uuid) -> Result<Vec<crate::McpServerInfo>> {
        let (_, _, root) = self.task_root(task_id).await?;
        Ok(tokio::task::spawn_blocking(move || crate::tools::discover_mcp_servers(&root)).await?)
    }

    pub async fn list_skills(&self, task_id: Uuid) -> Result<Vec<crate::SkillInfo>> {
        let (_, _, root) = self.task_root(task_id).await?;
        Ok(tokio::task::spawn_blocking(move || crate::tools::discover_skills(&root)).await?)
    }

    pub async fn slash_commands(&self, task_id: Uuid) -> Result<Vec<crate::SlashCommandInfo>> {
        let (_, _, root) = self.task_root(task_id).await?;
        Ok(
            tokio::task::spawn_blocking(move || crate::tools::discover_slash_commands(&root))
                .await?,
        )
    }

    pub async fn terminal_open(&self, task_id: Uuid, cols: u16, rows: u16) -> Result<Uuid> {
        self.terminal_open_shell(task_id, cols, rows, None).await
    }

    pub async fn terminal_open_shell(
        &self,
        task_id: Uuid,
        cols: u16,
        rows: u16,
        shell: Option<String>,
    ) -> Result<Uuid> {
        ensure!(cols > 0 && rows > 0, "终端尺寸必须大于 0");
        let (_, _, root) = self.task_root(task_id).await?;
        let size = PtySize {
            cols,
            rows,
            ..Default::default()
        };
        let mut terminal = Terminal::spawn_shell(shell.as_deref(), root, size)?;
        let mut reader = terminal.take_reader()?;
        let writer = std::mem::replace(&mut terminal.writer, Box::new(std::io::sink()));
        let writer = Arc::new(StdMutex::new(writer));
        let cancellation = terminal.session.cancellation();
        let terminal = Arc::new(StdMutex::new(terminal));
        let terminal_id = Uuid::new_v4();
        self.inner.terminals.lock().await.insert(
            terminal_id,
            TerminalEntry {
                cancellation,
                writer,
                terminal,
            },
        );
        let weak = Arc::downgrade(&self.inner);
        let handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name(format!("sonnet-pty-{terminal_id}"))
            .spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending_utf8 = Vec::new();
                let mut history = String::new();
                const MAX_HIST: usize = 64 * 1024;
                loop {
                    let result = reader.read(&mut buf);
                    let Some(inner) = weak.upgrade() else { return };
                    let service = Self { inner };
                    match result {
                        Ok(0) => {
                            if !pending_utf8.is_empty() {
                                let tail = decode_utf8_chunk(&mut pending_utf8, &[]);
                                let data = if pending_utf8.is_empty() {
                                    tail
                                } else {
                                    format!("{tail}\u{FFFD}")
                                };
                                if !data.is_empty() {
                                    history.push_str(&data);
                                    service.emit_terminal(TerminalOutputEvent {
                                        terminal_id,
                                        task_id,
                                        data,
                                        closed: false,
                                    });
                                }
                            }
                            service.emit_terminal(TerminalOutputEvent {
                                terminal_id,
                                task_id,
                                data: String::new(),
                                closed: true,
                            });
                            break;
                        }
                        Ok(n) => {
                            let data = decode_utf8_chunk(&mut pending_utf8, &buf[..n]);
                            if !data.is_empty() {
                                history.push_str(&data);
                                if history.len() > MAX_HIST {
                                    let drop_to =
                                        history.ceil_char_boundary(history.len() - MAX_HIST);
                                    history.drain(..drop_to);
                                }
                                service.emit_terminal(TerminalOutputEvent {
                                    terminal_id,
                                    task_id,
                                    data,
                                    closed: false,
                                });
                            }
                        }
                        Err(err) => {
                            service.emit_terminal(TerminalOutputEvent {
                                terminal_id,
                                task_id,
                                data: format!("\r\n[终端读取错误: {err}]\r\n"),
                                closed: true,
                            });
                            break;
                        }
                    }
                }
                handle.spawn(async move {
                    if let Some(inner) = weak.upgrade() {
                        inner.terminals.lock().await.remove(&terminal_id);
                        if !history.is_empty() {
                            let _ = inner
                                .store
                                .save_setting(
                                    &format!("terminal_hist:{task_id}"),
                                    &serde_json::json!(history),
                                )
                                .await;
                        }
                    }
                });
            })
            .map_err(|e| anyhow!("启动终端读取线程失败: {e}"))?;
        Ok(terminal_id)
    }

    pub async fn terminal_write(&self, terminal_id: Uuid, data: String) -> Result<()> {
        let writer = self
            .inner
            .terminals
            .lock()
            .await
            .get(&terminal_id)
            .map(|e| e.writer.clone())
            .context("终端不存在或已关闭")?;
        tokio::task::spawn_blocking(move || {
            let mut w = writer.lock().map_err(|_| anyhow!("终端写入锁已损坏"))?;
            w.write_all(data.as_bytes())?;
            w.flush()?;
            Ok::<_, anyhow::Error>(())
        })
        .await?
    }

    pub async fn terminal_resize(&self, terminal_id: Uuid, cols: u16, rows: u16) -> Result<()> {
        ensure!(cols > 0 && rows > 0, "终端尺寸必须大于 0");
        let term = self
            .inner
            .terminals
            .lock()
            .await
            .get(&terminal_id)
            .map(|e| e.terminal.clone())
            .context("终端不存在或已关闭")?;
        tokio::task::spawn_blocking(move || {
            let t = term.lock().map_err(|_| anyhow!("终端锁已损坏"))?;
            t.resize(PtySize {
                cols,
                rows,
                ..Default::default()
            })
        })
        .await?
    }

    pub async fn terminal_close(&self, terminal_id: Uuid) -> Result<()> {
        if let Some(entry) = self.inner.terminals.lock().await.remove(&terminal_id) {
            entry.cancellation.cancel();
        }
        Ok(())
    }

    pub fn shutdown_blocking(&self) {
        self.inner
            .shutting_down
            .store(true, std::sync::atomic::Ordering::Release);
        if let Ok(mut discards) = self.inner.discards.try_lock() {
            discards.clear();
        }
        if let Ok(mut turns) = self.inner.turns.try_lock() {
            for (_, turn) in turns.drain() {
                turn.cancellation.cancel();
            }
        }
        if let Ok(mut terminals) = self.inner.terminals.try_lock() {
            for (_, entry) in terminals.drain() {
                entry.cancellation.cancel();
            }
        }
    }

    pub async fn shutdown(&self) {
        self.inner
            .shutting_down
            .store(true, std::sync::atomic::Ordering::Release);
        self.inner.discards.lock().await.clear();
        let turns: Vec<_> = self.inner.turns.lock().await.drain().collect();
        for (_, turn) in turns {
            turn.cancellation.cancel();
        }
        let terminals: Vec<_> = self.inner.terminals.lock().await.drain().collect();
        for (_, entry) in terminals {
            entry.cancellation.cancel();
        }
    }

    async fn load_preferences(&self) -> Result<Preferences> {
        Ok(self
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await?
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default())
    }

    pub async fn workspace_config(
        &self,
        workspace_id: Uuid,
    ) -> Result<crate::project_config::WorkspaceConfig> {
        let _ = self.inner.store.workspace(workspace_id).await?;
        let key = crate::project_config::settings_key(workspace_id);
        let stored: Option<crate::project_config::StoredWorkspaceConfig> = self
            .inner
            .store
            .setting(&key)
            .await?
            .and_then(|v| serde_json::from_value(v).ok());
        Ok(stored.unwrap_or_default().public_summary(workspace_id))
    }

    pub async fn save_workspace_config(
        &self,
        workspace_id: Uuid,
        input: crate::project_config::WorkspaceConfigInput,
    ) -> Result<crate::project_config::WorkspaceConfig> {
        let _ = self.inner.store.workspace(workspace_id).await?;
        if let Some(pid) = input.default_profile_id {
            let _ = self.inner.store.profile(pid).await?;
        }
        let key = crate::project_config::settings_key(workspace_id);
        let existing: Option<crate::project_config::StoredWorkspaceConfig> = self
            .inner
            .store
            .setting(&key)
            .await?
            .and_then(|v| serde_json::from_value(v).ok());
        let updated = crate::project_config::apply_input(workspace_id, existing, input)?;
        self.inner
            .store
            .save_setting(&key, &serde_json::to_value(&updated)?)
            .await?;
        Ok(updated.public_summary(workspace_id))
    }

    pub async fn resolved_workspace_defaults(
        &self,
        workspace_id: Uuid,
        task_id: Option<Uuid>,
    ) -> Result<crate::project_config::ResolvedWorkspaceDefaults> {
        let prefs = self.load_preferences().await.unwrap_or_default();
        let project = self.workspace_config(workspace_id).await?;
        let (tp, tm, te, tmode, tdir) = if let Some(tid) = task_id {
            let t = self.get_task(tid).await?;
            (t.profile_id, t.model, t.effort, Some(t.mode), Some(t.dir))
        } else {
            (None, None, None, None, None)
        };
        Ok(crate::project_config::resolve_defaults(
            &prefs,
            Some(&project),
            tp,
            tm,
            te,
            tmode,
            tdir,
        ))
    }

    pub async fn detect_dev_servers(
        &self,
        task_id: Uuid,
    ) -> Result<Vec<crate::dev_server::DevServerInfo>> {
        let history = self.terminal_history(task_id).await?;
        Ok(crate::dev_server::detect_local_urls(&history, "terminal"))
    }

    async fn imported_sessions_map(&self) -> Result<HashMap<String, Uuid>> {
        Ok(self
            .inner
            .store
            .setting(crate::imports::IMPORTED_MAP_KEY)
            .await?
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default())
    }

    pub async fn scan_external_sessions(
        &self,
        workspace_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<crate::imports::ExternalSessionSummary>> {
        let profiles = self.inner.store.profiles().await?;
        let imported = self.imported_sessions_map().await?;
        let ws_path = if let Some(id) = workspace_id {
            Some(self.inner.store.workspace(id).await?.path)
        } else {
            None
        };
        Ok(tokio::task::spawn_blocking(move || {
            crate::imports::scan_external_sessions(&profiles, &imported, ws_path.as_deref(), limit)
        })
        .await?)
    }

    pub async fn preview_external_session(
        &self,
        path: String,
    ) -> Result<crate::imports::ExternalSessionDetail> {
        let profiles = self.inner.store.profiles().await?;
        let imported = self.imported_sessions_map().await?;
        tokio::task::spawn_blocking(move || {
            crate::imports::preview_external_session(Path::new(&path), &profiles, &imported)
        })
        .await?
    }

    pub async fn import_external_session(
        &self,
        workspace_id: Uuid,
        path: String,
        profile_id: Uuid,
        model: String,
    ) -> Result<Task> {
        let _ = self.inner.store.workspace(workspace_id).await?;
        let _ = self.inner.store.profile(profile_id).await?;
        let detail = self.preview_external_session(path).await?;
        let mut imported = self.imported_sessions_map().await?;
        ensure!(
            !imported.contains_key(&detail.summary.source_id),
            "该外部会话已导入过"
        );
        let task = crate::imports::new_imported_task(&detail, profile_id, &model);
        let saved = self.inner.store.import_task(workspace_id, task).await?;
        imported.insert(detail.summary.source_id, saved.id);
        self.inner
            .store
            .save_setting(
                crate::imports::IMPORTED_MAP_KEY,
                &serde_json::to_value(&imported)?,
            )
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
            task_id: saved.id,
        });
        Ok(saved)
    }

    pub async fn provider_diagnostics(
        &self,
    ) -> Result<Vec<crate::diagnostics::ProviderDiagnostic>> {
        let data_dir = self.inner.data_dir.clone();
        Ok(
            tokio::task::spawn_blocking(move || crate::diagnostics::probe_providers(&data_dir))
                .await?,
        )
    }

    pub async fn host_diagnostics(&self) -> Result<crate::diagnostics::HostDiagnostics> {
        let running_turns = self.inner.turns.lock().await.len();
        let active_terminals = self.inner.terminals.lock().await.len();
        let data_dir = self.inner.data_dir.clone();
        Ok(tokio::task::spawn_blocking(move || {
            crate::diagnostics::collect_host_diagnostics(&data_dir, running_turns, active_terminals)
        })
        .await?)
    }

    pub async fn storage_report(&self) -> Result<crate::diagnostics::StorageReport> {
        let db_path = self.inner.data_dir.join("sonnet.db");
        let wal_path = self.inner.data_dir.join("sonnet.db-wal");
        let db_bytes = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        let wal_bytes = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        let (attachment_count, attachment_bytes, old_attachments) =
            self.inner.store.attachment_stats().await?;
        let referenced_attachments = self.inner.store.referenced_attachment_ids().await?;
        let orphan_attachments = old_attachments
            .iter()
            .filter(|(id, _)| !referenced_attachments.contains(id))
            .count();

        let workspaces = self.inner.store.workspaces().await?;
        let mut referenced_refs = self.inner.store.referenced_snapshots().await?;
        let mut task_count = 0usize;
        let mut live_task_count = 0usize;
        let mut closed_task_count = 0usize;
        for ws in &workspaces {
            for t in &ws.tasks {
                task_count += 1;
                if t.state.is_live() {
                    live_task_count += 1;
                } else if t.state == TaskState::Closed {
                    closed_task_count += 1;
                }
                for turn in &t.turns {
                    if let Some(ref r) = turn.snapshot_ref {
                        referenced_refs.insert(r.clone());
                    }
                    if let Some(ref r) = turn.end_snapshot_ref {
                        referenced_refs.insert(r.clone());
                    }
                }
            }
        }
        let tracked_paths: HashSet<PathBuf> = self
            .inner
            .worktrees
            .lock()
            .await
            .values()
            .map(|wt| wt.path.canonicalize().unwrap_or_else(|_| wt.path.clone()))
            .collect();
        let ws_meta: Vec<(Uuid, String, PathBuf)> = workspaces
            .into_iter()
            .map(|w| (w.id, w.name, w.path))
            .collect();
        let ws_items = tokio::task::spawn_blocking(move || {
            ws_meta
                .into_iter()
                .map(|(id, name, path)| {
                    crate::diagnostics::inspect_workspace_storage(
                        id,
                        name,
                        &path,
                        &tracked_paths,
                        &referenced_refs,
                    )
                })
                .collect()
        })
        .await?;

        Ok(crate::diagnostics::StorageReport {
            data_dir: self.inner.data_dir.display().to_string(),
            db_bytes,
            wal_bytes,
            attachment_count,
            attachment_bytes,
            orphan_attachments,
            task_count,
            live_task_count,
            closed_task_count,
            workspaces: ws_items,
        })
    }

    pub async fn cleanup_storage(
        &self,
        options: crate::diagnostics::CleanupOptions,
    ) -> Result<crate::diagnostics::CleanupResult> {
        let _guard = self.inner.git_mutations.lock().await;
        let report = self.storage_report().await?;
        let mut removed_checkpoints = 0usize;
        let mut removed_worktrees = 0usize;
        let mut removed_attachments = 0usize;
        let mut reclaimed_bytes_estimate = 0u64;
        let mut warnings = Vec::new();

        if options.remove_orphan_checkpoints {
            let jobs: Vec<(PathBuf, Vec<String>)> = report
                .workspaces
                .iter()
                .map(|w| (PathBuf::from(&w.path), w.orphan_checkpoints.clone()))
                .collect();
            for (root, refs) in jobs {
                for r in refs {
                    if options.dry_run {
                        removed_checkpoints += 1;
                    } else {
                        let root_c = root.clone();
                        let r_c = r.clone();
                        match tokio::task::spawn_blocking(move || {
                            crate::diagnostics::delete_checkpoint_ref(&root_c, &r_c)
                        })
                        .await?
                        {
                            Ok(()) => removed_checkpoints += 1,
                            Err(err) => warnings.push(format!("删除快照失败 ({r}): {err}")),
                        }
                    }
                }
            }
        }

        if options.remove_orphan_worktrees {
            let live_paths: HashSet<PathBuf> = self
                .inner
                .worktrees
                .lock()
                .await
                .values()
                .map(|wt| wt.path.canonicalize().unwrap_or_else(|_| wt.path.clone()))
                .collect();
            for ws in &report.workspaces {
                let wt_container = PathBuf::from(&ws.path)
                    .join(".ade-worktrees")
                    .canonicalize()
                    .ok();
                for orphan in &ws.orphan_worktrees {
                    let p = PathBuf::from(orphan);
                    let Ok(canon) = p.canonicalize() else {
                        continue;
                    };
                    if live_paths.contains(&canon) {
                        continue;
                    }
                    let valid_child = wt_container
                        .as_ref()
                        .is_some_and(|base| canon.parent() == Some(base.as_path()));
                    if !valid_child {
                        warnings.push(format!("跳过非受管工作树目录: {orphan}"));
                        continue;
                    }
                    let bytes = tokio::task::spawn_blocking({
                        let p = canon.clone();
                        move || crate::diagnostics::dir_size_bytes(&p)
                    })
                    .await
                    .unwrap_or(0);
                    if options.dry_run {
                        removed_worktrees += 1;
                        reclaimed_bytes_estimate = reclaimed_bytes_estimate.saturating_add(bytes);
                    } else {
                        match tokio::fs::remove_dir_all(&canon).await {
                            Ok(()) => {
                                removed_worktrees += 1;
                                reclaimed_bytes_estimate =
                                    reclaimed_bytes_estimate.saturating_add(bytes);
                            }
                            Err(err) => {
                                warnings.push(format!("删除孤立工作树失败 ({orphan}): {err}"))
                            }
                        }
                    }
                }
            }
        }

        if options.remove_orphan_attachments {
            let (_, _, old_items) = self.inner.store.attachment_stats().await?;
            let referenced = self.inner.store.referenced_attachment_ids().await?;
            let orphan_ids: Vec<(Uuid, u64)> = old_items
                .into_iter()
                .filter(|(id, _)| !referenced.contains(id))
                .collect();
            if options.dry_run {
                removed_attachments = orphan_ids.len();
                for (_, bytes) in orphan_ids {
                    reclaimed_bytes_estimate = reclaimed_bytes_estimate.saturating_add(bytes);
                }
            } else {
                let ids: Vec<Uuid> = orphan_ids.into_iter().map(|(id, _)| id).collect();
                let (cnt, bytes) = self.inner.store.delete_attachments(&ids).await?;
                removed_attachments = cnt;
                reclaimed_bytes_estimate = reclaimed_bytes_estimate.saturating_add(bytes);
            }
        }

        Ok(crate::diagnostics::CleanupResult {
            dry_run: options.dry_run,
            removed_checkpoints,
            removed_worktrees,
            removed_attachments,
            reclaimed_bytes_estimate,
            warnings,
        })
    }

    pub async fn vacuum_database(&self) -> Result<crate::diagnostics::DatabaseMaintenanceResult> {
        let db_path = self.inner.data_dir.join("sonnet.db");
        let db_bytes_before = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        let (integrity_ok, integrity_message) = self.inner.store.vacuum_and_check().await?;
        let db_bytes_after = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        Ok(crate::diagnostics::DatabaseMaintenanceResult {
            integrity_ok,
            integrity_message,
            db_bytes_before,
            db_bytes_after,
        })
    }

    pub async fn check_updates(
        &self,
        app_version: String,
    ) -> Result<crate::diagnostics::UpdateCheckReport> {
        let providers = self.provider_diagnostics().await?;
        Ok(crate::diagnostics::UpdateCheckReport {
            app_version,
            update_channel: "unconfigured".into(),
            checked_at: Utc::now(),
            note: "未配置远程更新源；当前仅检测本机 CLI 版本与安装来源，不会修改系统共享 CLI。"
                .into(),
            providers,
        })
    }

    pub async fn export_diagnostics_report(
        &self,
        app_version: String,
    ) -> Result<crate::diagnostics::DiagnosticsExport> {
        let generated_at = Utc::now();
        let host = self.host_diagnostics().await?;
        let providers = self.provider_diagnostics().await?;
        let storage = self.storage_report().await?;
        let profiles = self.inner.store.profiles().await?.len();
        let payload = serde_json::json!({
            "app_version": app_version,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "generated_at": generated_at,
            "profiles_count": profiles,
            "host": host,
            "providers": providers,
            "storage": storage,
        });
        let raw = serde_json::to_string_pretty(&payload)?;
        Ok(crate::diagnostics::DiagnosticsExport {
            generated_at,
            report_json: crate::diagnostics::redact_secrets(&raw),
        })
    }
}

fn verify_worktree_path(project: &Path, worktree: &Worktree) -> Result<PathBuf> {
    ensure!(
        project.canonicalize()? == worktree.project.canonicalize()?,
        "工作树属于其他项目"
    );
    worktree.verified_path().context("独立工作树不可用")
}

#[cfg(test)]
#[path = "native_tests.rs"]
mod native_tests;
#[cfg(test)]
mod tests {
    use super::*;
    use ade_core::{Comment, Turn};
    use tempfile::TempDir;

    fn git_cmd(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .expect("git must run");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    pub(super) fn init_repo(dir: &Path) {
        git_cmd(dir, &["init", "-b", "main"]);
        git_cmd(dir, &["config", "user.name", "Test"]);
        git_cmd(dir, &["config", "user.email", "test@sonnet.invalid"]);
        git_cmd(dir, &["config", "core.autocrlf", "false"]);
        fs::write(dir.join("a.txt"), "base\n").unwrap();
        git_cmd(dir, &["add", "."]);
        git_cmd(dir, &["commit", "-m", "init"]);
    }

    #[test]
    fn utf8_chunk_decoder_handles_split_cjk_and_emoji() {
        let sample = "你好🚀世界".as_bytes();
        let mut pending = Vec::new();
        let mut rebuilt = String::new();
        for b in sample {
            rebuilt.push_str(&decode_utf8_chunk(&mut pending, &[*b]));
        }
        assert!(pending.is_empty());
        assert_eq!(rebuilt, "你好🚀世界");

        let mut bad = Vec::new();
        assert_eq!(decode_utf8_chunk(&mut bad, &[0xE4, 0xBD]), "");
        assert_eq!(decode_utf8_chunk(&mut bad, &[0xA0, b'x']), "你x");
        assert_eq!(decode_utf8_chunk(&mut bad, &[0xFF, b'a']), "\u{FFFD}a");
    }

    #[test]
    fn count_diff_lines_counts_plus_minus_inside_hunks() {
        let diff = "\
diff --git a/x.txt b/x.txt
--- a/x.txt
+++ b/x.txt
@@ -1,2 +1,2 @@
---old header-like content
+++new header-like content
";
        assert_eq!(count_diff_lines(diff), (1, 1));
    }

    #[test]
    fn walk_files_matches_beyond_500_sorted() {
        let dir = TempDir::new().unwrap();
        for i in 0..550 {
            fs::write(dir.path().join(format!("a_{i:04}.txt")), "x").unwrap();
        }
        fs::write(dir.path().join("zzz_target.rs"), "fn f() {}").unwrap();
        let hits = walk_files(dir.path(), "zzz_target").unwrap();
        assert_eq!(hits, vec!["zzz_target.rs".to_owned()]);
    }

    #[tokio::test]
    async fn preferences_validation_and_profile_crud() {
        let data = TempDir::new().unwrap();
        let svc = DesktopService::open(data.path().to_path_buf(), None)
            .await
            .unwrap();
        let legacy = serde_json::json!({ "theme": "light", "texture": 9, "editor": "Cursor" });
        svc.inner
            .store
            .save_setting(PREFERENCES_KEY, &legacy)
            .await
            .unwrap();
        let mut prefs = svc.desktop_snapshot().await.unwrap().preferences;
        assert!(matches!(prefs.theme, crate::Theme::Light));
        assert_eq!(prefs.editor, "Cursor");
        assert_eq!(prefs.compact_percent, 85);
        assert!(!prefs.compact_idle);
        prefs.compact_percent = 101;
        assert!(svc.save_preferences(prefs.clone()).await.is_err());
        prefs.compact_percent = 70;
        prefs.compact_idle = true;
        svc.save_preferences(prefs.clone()).await.unwrap();
        let saved = svc
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await
            .unwrap()
            .unwrap();
        assert!(saved.get("texture").is_none());
        assert_eq!(saved["theme"], "light");
        assert_eq!(saved["compact_percent"], 70);
        assert_eq!(saved["compact_idle"], true);
        prefs.editor.clear();
        assert!(svc.save_preferences(prefs.clone()).await.is_err());
        prefs.editor = "Cursor".into();
        prefs.quiet_start = Some("22:00".into());
        assert!(svc.save_preferences(prefs.clone()).await.is_err());
        prefs.quiet_end = Some("22:00".into());
        assert!(svc.save_preferences(prefs.clone()).await.is_err());
        prefs.quiet_end = Some("08:00".into());
        svc.save_preferences(prefs).await.unwrap();

        let mut profile = svc
            .add_profile(Provider::Codex, "Work".into(), vec!["m1".into()])
            .await
            .unwrap();
        profile.label = "Work 2".into();
        svc.update_profile(profile.clone()).await.unwrap();
        assert_eq!(
            svc.desktop_snapshot().await.unwrap().profiles[0].label,
            "Work 2"
        );
        let mut wrong_provider = profile.clone();
        wrong_provider.provider = Provider::Pi;
        assert!(svc.update_profile(wrong_provider).await.is_err());
        svc.delete_profile(profile.id).await.unwrap();
        assert!(svc.desktop_snapshot().await.unwrap().profiles.is_empty());
    }

    #[tokio::test]
    async fn native_session_id_is_scoped_to_profile() {
        let p1 = Uuid::new_v4();
        let p2 = Uuid::new_v4();
        let mk_turn = |profile_id, native: Option<&str>| Turn {
            id: Uuid::new_v4(),
            prompt: "hi".into(),
            refs: vec![],
            profile_id,
            model: "m".into(),
            effort: None,
            time: Utc::now(),
            state: TaskState::Done,
            steps: vec![],
            reply: String::new(),
            command: None,
            planned_file: None,
            changed_files: vec![],
            elapsed: 0,
            denied: false,
            error: None,
            approval: None,
            pending_approvals: Vec::new(),
            proposed_plan: None,
            native_session_id: native.map(str::to_owned),
            snapshot_ref: None,
            end_snapshot_ref: None,
        };
        let task = Task {
            id: Uuid::new_v4(),
            updated_at: Utc::now(),
            title: "t".into(),
            branch: String::new(),
            dir: TaskDir::Current,
            state: TaskState::Run,
            profile_id: Some(p2),
            model: Some("m".into()),
            effort: None,
            mode: ApprovalMode::Auto,
            group: ade_core::TaskGroup::Today,
            unread: false,
            settled: false,
            parent_turn_id: None,
            parent_id: None,
            kind: TaskKind::Root,
            elapsed: 0,
            started_at: None,
            context_usage: None,
            has_earlier: None,
            turns: vec![mk_turn(p1, Some("pi-sid")), mk_turn(p2, None)],
            files: vec![],
            log: vec![],
            draft: String::new(),
            refs: vec![],
            queue: vec![],
            commit_draft: String::new(),
            terminal: vec![],
        };
        assert_eq!(native_session_id_for_turn(&task, &task.turns[1]), None);
        let (wire, count) = build_handoff_prompt(&task, &task.turns[1], handoff_budget_bytes(None));
        assert_eq!(count, 1);
        assert!(wire.contains("上下文交接"));
        assert!(wire.contains("hi"));

        // Returning to p1 after p2's turn hands off only p2's unseen delta turn.
        let mut back = task.clone();
        back.turns.push(mk_turn(p1, None));
        let (delta_wire, delta_count) = build_handoff_prompt(
            &back,
            back.turns.last().unwrap(),
            handoff_budget_bytes(None),
        );
        assert_eq!(delta_count, 1);
        assert!(delta_wire.contains("上次发言之后新增"));

        // Default send_mode is Steer even on legacy JSON without send_mode.
        let legacy: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(legacy.send_mode, crate::SendMode::Steer);
    }

    #[tokio::test]
    async fn handoff_budget_summary_and_missing_attachment_degrade() -> Result<()> {
        assert_eq!(handoff_budget_bytes(None), 24_000);
        assert_eq!(handoff_budget_bytes(Some(8_000)), 16_000);
        assert_eq!(handoff_budget_bytes(Some(64_000)), 48_000);
        assert_eq!(handoff_budget_bytes(Some(200_000)), 96_000);

        let data = TempDir::new()?;
        let svc = DesktopService::open(data.path().to_path_buf(), None).await?;
        let p_a = svc
            .add_profile(Provider::Codex, "A".into(), vec!["m-a".into()])
            .await?;
        svc.inner
            .store
            .save_setting(
                &format!("account_models:{}", p_a.id),
                &serde_json::json!([{
                    "id": "m-a",
                    "label": "Model A",
                    "efforts": ["medium"],
                    "input_types": ["text"],
                    "service_tiers": [],
                    "default_effort": "medium",
                    "context_window": 128_000
                }]),
            )
            .await?;
        assert_eq!(svc.model_context_window(p_a.id, "m-a").await, Some(128_000));
        assert_eq!(svc.model_context_window(p_a.id, "missing").await, None);

        let saved_id = Uuid::new_v4();
        let missing_id = Uuid::new_v4();
        svc.inner
            .store
            .attach(saved_id, "notes.txt", b"important constraint alpha")
            .await?;

        let p_b = Uuid::new_v4();
        let p_c = Uuid::new_v4();
        let mk_file = |name: String| FileChange {
            path: PathBuf::from(name),
            kind: ChangeKind::M,
            plus: 1,
            minus: 0,
            hunks: vec![],
            selected: true,
            reviewed: false,
            comments: vec![],
        };
        let mk_turn =
            |profile_id: Uuid, model: &str, native: Option<&str>, prompt: &str, reply: &str| Turn {
                id: Uuid::new_v4(),
                prompt: prompt.into(),
                refs: vec![],
                profile_id,
                model: model.into(),
                effort: None,
                time: Utc::now(),
                state: TaskState::Done,
                steps: vec![],
                reply: reply.into(),
                command: None,
                planned_file: None,
                changed_files: vec![],
                elapsed: 0,
                denied: false,
                error: None,
                approval: None,
                pending_approvals: Vec::new(),
                proposed_plan: None,
                native_session_id: native.map(str::to_owned),
                snapshot_ref: None,
                end_snapshot_ref: None,
            };

        let mut t0 = mk_turn(p_a.id, "m-a", Some("sid-a"), "initial goal", "started");
        t0.changed_files = vec![mk_file("old.rs".into())];
        let mut t1 = mk_turn(p_b, "m-b", Some("sid-b"), "step b", "done b");
        t1.refs = vec![
            ade_core::Reference::Attachment {
                id: saved_id,
                name: "notes.txt".into(),
            },
            ade_core::Reference::Attachment {
                id: missing_id,
                name: "gone.txt".into(),
            },
            ade_core::Reference::File {
                path: PathBuf::from("legacy.rs"),
            },
        ];
        t1.changed_files = (0..35).map(|i| mk_file(format!("f{i:02}.rs"))).collect();
        t1.proposed_plan = Some("keep schema stable".into());
        let mut t2 = mk_turn(p_c, "m-c", Some("sid-c"), "step c", "done c");
        t2.refs = vec![ade_core::Reference::Attachment {
            id: saved_id,
            name: "notes.txt".into(),
        }];
        t2.changed_files = vec![mk_file("f34.rs".into()), mk_file("newest.rs".into())];
        t2.error = Some("transient timeout".into());
        let t_compact = mk_turn(p_c, "m-c", Some("sid-c"), "/compact", "");
        let t_next = mk_turn(p_a.id, "m-a", None, "continue", "");

        let task = Task {
            id: Uuid::new_v4(),
            updated_at: Utc::now(),
            title: "t".into(),
            branch: "main".into(),
            dir: TaskDir::Current,
            state: TaskState::Run,
            profile_id: Some(p_a.id),
            model: Some("m-a".into()),
            effort: None,
            mode: ApprovalMode::Auto,
            group: ade_core::TaskGroup::Today,
            unread: false,
            settled: false,
            parent_turn_id: None,
            parent_id: None,
            kind: TaskKind::Root,
            elapsed: 0,
            started_at: None,
            context_usage: None,
            has_earlier: None,
            turns: vec![t0, t1, t2, t_compact, t_next],
            files: vec![],
            log: vec![],
            draft: String::new(),
            refs: vec![],
            queue: vec![],
            commit_draft: String::new(),
            terminal: vec![],
        };

        let budget = handoff_budget_bytes(svc.model_context_window(p_a.id, "m-a").await);
        let (wire, count) = build_handoff_prompt(&task, task.turns.last().unwrap(), budget);
        assert_eq!(count, 2);
        assert!(wire.contains("<handoff_summary>"));
        assert!(wire.contains("newest.rs"));
        assert!(wire.contains("等共 36 个文件"));
        assert!(wire.contains("keep schema stable"));
        assert!(wire.contains("transient timeout"));
        assert!(!wire.contains("old.rs"));

        let material = svc.handoff_material(&task, count, budget).await?;
        assert_eq!(material.matches("important constraint alpha").count(), 1);
        assert!(material.contains("历史附件已缺失或无法读取"));
        assert!(material.contains("legacy.rs"));

        svc.shutdown().await;
        Ok(())
    }

    #[tokio::test]
    async fn missing_worktree_errors_and_review_allows_untracked_or_uncommitted_files() {
        let data = TempDir::new().unwrap();
        let repo = TempDir::new().unwrap();
        init_repo(repo.path());
        let svc = DesktopService::open(data.path().to_path_buf(), None)
            .await
            .unwrap();
        let ws = svc
            .open_workspace(repo.path().to_string_lossy().into_owned())
            .await
            .unwrap();
        let task = svc.create_task(ws.id).await.unwrap();

        // Missing worktree directory must fail instead of falling back to main.
        let wt: Worktree = serde_json::from_value(serde_json::json!({
            "project": repo.path(),
            "path": repo.path().join(".ade-worktrees/missing"),
            "branch": "sonnet/task-missing",
            "owner": "o",
        }))
        .unwrap();
        svc.inner.worktrees.lock().await.insert(task.id, wt);
        assert!(svc.git_changes(task.id).await.is_err());
        svc.inner.worktrees.lock().await.remove(&task.id);

        // TaskEdit::Review works even when task.files was empty.
        let cur_task = svc.create_task(ws.id).await.unwrap();
        let profile = svc
            .add_profile(Provider::Codex, "P".into(), vec!["m".into()])
            .await
            .unwrap();
        svc.edit_task(
            cur_task.id,
            TaskEdit::Options {
                profile_id: Some(profile.id),
                model: Some("m".into()),
                effort: None,
                mode: ApprovalMode::Auto,
                dir: TaskDir::Current,
            },
        )
        .await
        .unwrap();
        fs::write(repo.path().join("a.txt"), "edited\n").unwrap();
        svc.edit_task(
            cur_task.id,
            TaskEdit::Review {
                path: "a.txt".into(),
                reviewed: true,
                comments: vec![Comment {
                    line: 1,
                    old_line: Some(1),
                    new_line: Some(1),
                    context: "+edited".into(),
                    revision: "worktree".into(),
                    text: "looks good".into(),
                    time: Utc::now(),
                    sent_at: None,
                }],
            },
        )
        .await
        .unwrap();
        let loaded = svc.get_task(cur_task.id).await.unwrap();
        assert_eq!(loaded.files.len(), 1);
        assert!(loaded.files[0].reviewed);

        // git_commit refreshes task.files, task.log, and workspace.history.
        let sha = svc
            .git_commit(cur_task.id, vec!["a.txt".into()], "commit a".into())
            .await
            .unwrap();
        let after = svc.get_task(cur_task.id).await.unwrap();
        assert!(after.files.is_empty());
        assert_eq!(after.log[0].sha, sha);
        let ws_after = svc.inner.store.workspace(ws.id).await.unwrap();
        assert_eq!(ws_after.history[0].sha, sha);
    }

    #[tokio::test]
    async fn historical_diff_fork_and_rollback_use_turn_checkpoints() -> Result<()> {
        let data = TempDir::new()?;
        let repo = TempDir::new()?;
        init_repo(repo.path());
        let svc = DesktopService::open(data.path().to_path_buf(), None).await?;
        let ws = svc
            .open_workspace(repo.path().to_string_lossy().into_owned())
            .await?;
        let profile = svc
            .add_profile(Provider::Codex, "P".into(), vec!["m".into()])
            .await?;
        let task = svc.create_task(ws.id).await?;
        let store = &svc.inner.store;
        let file = repo.path().join("a.txt");
        let mut turns = Vec::new();
        for (prompt, content) in [("第一轮", "one\n"), ("第二轮", "two\n")] {
            let SendOutcome::Start { task: running } = store
                .send(SendInput {
                    task_id: task.id,
                    prompt: prompt.into(),
                    refs: Vec::new(),
                    profile_id: profile.id,
                    model: "m".into(),
                    effort: None,
                    mode: ApprovalMode::Auto,
                    dir: TaskDir::Current,
                    conflict: None,
                })
                .await?
            else {
                bail!("测试轮次未启动");
            };
            let turn = running.turns.last().unwrap().id;
            let before = git::checkpoint(repo.path())?;
            store
                .snapshot(task.id, turn, before.reference.clone())
                .await?;
            fs::write(&file, content)?;
            let changes = collect_turn_changes(repo.path(), Some(&before))?;
            store
                .finish_with_changes(
                    task.id,
                    turn,
                    Finish::Done {
                        files: Vec::new(),
                        changed_files: Vec::new(),
                    },
                    false,
                    false,
                    changes,
                )
                .await?;
            turns.push(turn);
        }
        let outside = repo.path().join("local.txt");
        fs::write(&outside, "local\n")?;
        let previous = svc
            .git_diff(task.id, "a.txt".into(), Some(turns[0]))
            .await?;
        assert!(previous.contains("-base\n") && previous.contains("+one\n"));
        let current = svc.git_diff(task.id, "a.txt".into(), None).await?;
        assert!(current.contains("+two\n"));
        let session = svc
            .git_review_diff(task.id, GitReviewScope::Session, "a.txt".into(), false)
            .await?;
        assert!(session.contains("-base\n") && session.contains("+two\n"));
        let endpoints = GitReviewScope::Checkpoints {
            from_turn: turns[0],
            to_turn: turns[1],
        };
        assert_eq!(
            svc.git_review_diff(task.id, endpoints, "a.txt".into(), false)
                .await?,
            previous
        );
        let head = git::discover(repo.path())?.head.unwrap();
        let commit = svc
            .git_review_files(task.id, GitReviewScope::Commit { commit: head })
            .await?;
        assert_eq!(commit.len(), 1);
        assert_eq!(commit[0].plus, 1);
        let preview = svc
            .rollback_preview(task.id, turns[1], Some("files".into()))
            .await?;
        assert_eq!(preview.rounds, 1);
        assert_eq!(preview.files, vec!["a.txt", "local.txt"]);
        fs::write(&outside, "changed after preview\n")?;
        assert!(svc
            .rollback_confirmed(
                task.id,
                turns[1],
                Some("files".into()),
                Some(preview.revision)
            )
            .await
            .is_err());
        fs::write(&outside, "local\n")?;

        let fork = svc
            .rollback_turn(task.id, turns[1], Some("fork".into()))
            .await?;
        let (_, _, fork_root) = svc.task_root(fork.id).await?;
        assert_eq!(fs::read_to_string(fork_root.join("a.txt"))?, "one\n");
        assert!(!fork_root.join("local.txt").exists());
        assert_eq!(fs::read_to_string(&file)?, "two\n");
        assert_eq!(fs::read_to_string(&outside)?, "local\n");
        assert_eq!(fork.turns.len(), 1);
        assert_eq!(fork.draft, "第二轮");
        assert_ne!(fork.turns[0].id, turns[0]);
        assert_eq!(
            svc.git_diff(fork.id, "a.txt".into(), Some(fork.turns[0].id))
                .await?,
            previous
        );
        let inherited = svc
            .rollback_turn(fork.id, fork.turns[0].id, Some("files".into()))
            .await?;
        assert!(inherited.turns.is_empty());
        assert_eq!(fs::read_to_string(fork_root.join("a.txt"))?, "base\n");
        assert_eq!(fs::read_to_string(&file)?, "two\n");

        let rewound = svc
            .rollback_turn(task.id, turns[1], Some("conversation".into()))
            .await?;
        assert_eq!(rewound.turns.len(), 1);
        assert_eq!(rewound.draft, "第二轮");
        assert_eq!(fs::read_to_string(&file)?, "two\n");
        assert!(svc
            .git_diff(task.id, "a.txt".into(), Some(turns[1]))
            .await
            .is_err());
        assert_eq!(
            svc.git_diff(task.id, "a.txt".into(), Some(turns[0]))
                .await?,
            previous
        );
        let restored = svc
            .rollback_turn(task.id, turns[0], Some("files".into()))
            .await?;
        assert!(restored.turns.is_empty());
        assert_eq!(restored.draft, "第一轮");
        assert_eq!(fs::read_to_string(&file)?, "base\n");
        assert!(!outside.exists());
        Ok(())
    }

    #[tokio::test]
    async fn approval_without_live_turn_rejects_allow_and_allows_deny() {
        let data = TempDir::new().unwrap();
        let repo = TempDir::new().unwrap();
        init_repo(repo.path());
        let svc = DesktopService::open(data.path().to_path_buf(), None)
            .await
            .unwrap();
        let ws = svc
            .open_workspace(repo.path().to_string_lossy().into_owned())
            .await
            .unwrap();
        let profile = svc
            .add_profile(Provider::Codex, "P".into(), vec!["m".into()])
            .await
            .unwrap();
        let task = svc.create_task(ws.id).await.unwrap();
        let SendOutcome::Start { task: started } = svc
            .inner
            .store
            .send(SendInput {
                task_id: task.id,
                prompt: "do".into(),
                refs: vec![],
                profile_id: profile.id,
                model: "m".into(),
                effort: None,
                mode: ApprovalMode::Ask,
                dir: TaskDir::Current,
                conflict: None,
            })
            .await
            .unwrap()
        else {
            panic!("expected Start");
        };
        let turn_id = started.turns[0].id;
        svc.inner
            .store
            .request_approval(
                task.id,
                turn_id,
                ApprovalRequest {
                    id: "r1".into(),
                    title: "cmd".into(),
                    details: "{}".into(),
                    questions: None,
                    can_remember: false,
                },
            )
            .await
            .unwrap();
        assert!(svc
            .decide_approval(task.id, turn_id, "r1".into(), ApprovalDecision::AllowOnce)
            .await
            .is_err());
        svc.decide_approval(task.id, turn_id, "r1".into(), ApprovalDecision::Deny)
            .await
            .unwrap();
        let ended = svc.get_task(task.id).await.unwrap();
        assert_eq!(ended.state, TaskState::Stop);
        assert!(ended.turns[0].denied);
    }

    #[test]
    fn non_git_detection_uses_git_error_not_directory_name() {
        let not_repo = anyhow::anyhow!("fatal: not a git repository").context("git rev-parse");
        assert!(is_non_git_error(&not_repo));
        let denied =
            anyhow::anyhow!("access denied").context("git rev-parse (not a git repository)");
        assert!(!is_non_git_error(&denied));
    }

    #[tokio::test]
    async fn usage_persists_and_non_git_degrades_cleanly() {
        let data = TempDir::new().unwrap();
        let plain = TempDir::new().unwrap();
        let svc = DesktopService::open(data.path().to_path_buf(), None)
            .await
            .unwrap();
        let ws = svc
            .open_workspace(plain.path().to_string_lossy().into_owned())
            .await
            .unwrap();
        let profile = svc
            .add_profile(Provider::Codex, "P".into(), vec!["m".into()])
            .await
            .unwrap();
        let task = svc.create_task(ws.id).await.unwrap();
        assert!(is_repo_without_worktree_support(plain.path()));
        let sample = UsageSample {
            id: None,
            task_id: task.id,
            turn_id: Uuid::new_v4(),
            profile_id: profile.id,
            model: "m".into(),
            ts: Utc::now(),
            tokens_cache_write: Some(11),
            tokens_reasoning: Some(9),
            tokens_in: 100,
            tokens_cached: 20,
            tokens_out: 30,
            speed: ade_core::Speed::Standard,
        };
        svc.inner.store.record_usage(&sample).await.unwrap();
        let list = svc.list_usage(None, Some(profile.id)).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].tokens_in, 100);
        assert_eq!(list[0].tokens_out, 30);
        assert_eq!(list[0].tokens_cache_write, Some(11));
        assert_eq!(list[0].tokens_reasoning, Some(9));
        assert!(svc
            .inner
            .store
            .record_usage(&sample)
            .await
            .unwrap()
            .is_none());
        assert!(serde_json::to_value(&list[0])
            .unwrap()
            .get("cost_usd")
            .is_none());
    }

    #[tokio::test]
    async fn p3_project_config_dev_server_storage_and_diagnostics() {
        let data = TempDir::new().unwrap();
        let repo = TempDir::new().unwrap();
        init_repo(repo.path());
        let svc = DesktopService::open(data.path().to_path_buf(), None)
            .await
            .unwrap();
        let ws = svc
            .open_workspace(repo.path().to_string_lossy().into_owned())
            .await
            .unwrap();
        let profile = svc
            .add_profile(Provider::Codex, "Work".into(), vec!["gpt-6".into()])
            .await
            .unwrap();

        let mut env_vars = BTreeMap::new();
        env_vars.insert("MY_SECRET_TOKEN".into(), "sk-proj-supersecret999".into());
        let cfg = svc
            .save_workspace_config(
                ws.id,
                crate::project_config::WorkspaceConfigInput {
                    display_name: Some("Demo Workspace".into()),
                    default_profile_id: Some(profile.id),
                    default_model: Some("gpt-6".into()),
                    default_effort: Some("high".into()),
                    default_mode: Some(ApprovalMode::Plan),
                    default_dir: Some(TaskDir::Current),
                    default_base_branch: Some("main".into()),
                    env_vars: Some(env_vars),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert_eq!(cfg.env_keys, vec!["MY_SECRET_TOKEN"]);
        assert!(!serde_json::to_string(&cfg)
            .unwrap()
            .contains("sk-proj-supersecret999"));

        let task = svc.create_task(ws.id).await.unwrap();
        assert_eq!(task.profile_id, Some(profile.id));
        assert_eq!(task.model.as_deref(), Some("gpt-6"));
        assert_eq!(task.effort.as_deref(), Some("high"));
        assert_eq!(task.mode, ApprovalMode::Plan);
        assert_eq!(task.dir, TaskDir::Current);

        let resolved = svc
            .resolved_workspace_defaults(ws.id, Some(task.id))
            .await
            .unwrap();
        assert_eq!(resolved.mode, ApprovalMode::Plan);
        assert_eq!(resolved.dir, TaskDir::Current);

        svc.inner
            .store
            .save_setting(
                &format!("terminal_hist:{}", task.id),
                &serde_json::Value::String("ready \x1b[36mhttp://localhost:5173/\x1b[0m".into()),
            )
            .await
            .unwrap();
        let servers = svc.detect_dev_servers(task.id).await.unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].port, 5173);

        // Orphan worktree + checkpoint cleanup
        let orphan_wt = repo.path().join(".ade-worktrees").join("orphan-wt");
        fs::create_dir_all(&orphan_wt).unwrap();
        fs::write(orphan_wt.join("tmp.bin"), vec![1u8; 128]).unwrap();
        let orphan_ref = "refs/sonnet/checkpoints/orphan-test";
        let head = git::discover(repo.path()).unwrap().head.unwrap();
        git_cmd(repo.path(), &["update-ref", orphan_ref, &head]);

        let report = svc.storage_report().await.unwrap();
        assert_eq!(report.task_count, 1);
        assert_eq!(report.workspaces[0].orphan_worktrees.len(), 1);
        assert_eq!(report.workspaces[0].orphan_checkpoints, vec![orphan_ref]);

        let dry = svc
            .cleanup_storage(crate::diagnostics::CleanupOptions {
                dry_run: true,
                remove_orphan_checkpoints: true,
                remove_orphan_worktrees: true,
                remove_orphan_attachments: true,
            })
            .await
            .unwrap();
        assert!(dry.dry_run);
        assert_eq!(dry.removed_checkpoints, 1);
        assert_eq!(dry.removed_worktrees, 1);
        assert!(orphan_wt.is_dir());

        let real = svc
            .cleanup_storage(crate::diagnostics::CleanupOptions {
                dry_run: false,
                remove_orphan_checkpoints: true,
                remove_orphan_worktrees: true,
                remove_orphan_attachments: true,
            })
            .await
            .unwrap();
        assert_eq!(real.removed_checkpoints, 1);
        assert_eq!(real.removed_worktrees, 1);
        assert!(!orphan_wt.exists());

        let maint = svc.vacuum_database().await.unwrap();
        assert!(maint.integrity_ok);
        assert_eq!(maint.integrity_message, "ok");

        let export = svc.export_diagnostics_report("0.1.0".into()).await.unwrap();
        assert!(!export.report_json.contains("sk-proj-supersecret999"));
        let upd = svc.check_updates("0.1.0".into()).await.unwrap();
        assert_eq!(upd.app_version, "0.1.0");
        assert_eq!(upd.update_channel, "unconfigured");
    }
}

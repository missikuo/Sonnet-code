use crate::{
    DesktopSnapshot, DiscardStatus, GitChange, GitCommit, MergePreview, Preferences, SendResult,
    TaskEdit, TerminalOutputEvent, WorkspaceEdit, EVENT_NAME, TERMINAL_EVENT_NAME,
};
use ade_core::{
    git::{self, MergePlan, Worktree},
    providers::{Mode, Protocol, ProviderKind, SessionConfig, UsageScope},
    runtime::{Cancellation, Cli, CommandSpec, PtySize, Terminal},
    sessions::{Finish, SendOutcome, SessionStore},
    strip_verbatim, ApprovalDecision, ApprovalMode, ApprovalRequest, AuthStrategy, ChangeKind,
    Commit, CoreEvent, FileChange, Provider, ProviderProfile, SendInput, Speed, Task, TaskDir,
    TaskKind, TaskState, ToolCall, UsageSample, Workspace,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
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
        prompt: String,
        reply: oneshot::Sender<Result<()>>,
    },
    Approve {
        request_id: String,
        decision: ApprovalDecision,
        reply: oneshot::Sender<Result<()>>,
    },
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

struct Inner {
    store: SessionStore,
    data_dir: PathBuf,
    app: Option<AppHandle>,
    active: Mutex<ActiveView>,
    turns: Mutex<HashMap<Uuid, RunningTurn>>,
    terminals: Mutex<HashMap<Uuid, TerminalEntry>>,
    discards: Mutex<HashMap<Uuid, DiscardEntry>>,
    merges: Mutex<HashMap<Uuid, (Uuid, MergePlan)>>,
    worktrees: Mutex<HashMap<Uuid, Worktree>>,
    task_options: Mutex<HashMap<Uuid, PendingTaskOptions>>,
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
        Provider::ClaudeCode => ProviderKind::ClaudeCode,
        Provider::Antigravity => ProviderKind::Antigravity,
    }
}

fn protocol_mode(mode: ApprovalMode) -> Mode {
    match mode {
        ApprovalMode::Auto => Mode::Auto,
        ApprovalMode::Ask => Mode::Ask,
        ApprovalMode::ReadOnly => Mode::ReadOnly,
    }
}

fn detect_providers() -> Vec<Provider> {
    [Provider::ClaudeCode, Provider::Codex, Provider::Antigravity]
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

fn collect_file_changes(root: &Path) -> Vec<FileChange> {
    let Ok(changes) = git::changes(root) else {
        return Vec::new();
    };
    changes
        .into_iter()
        .map(|c| {
            let kind = if c.index == '?' || c.index == 'A' || c.worktree == 'A' {
                ChangeKind::A
            } else if c.index == 'D' || c.worktree == 'D' {
                ChangeKind::D
            } else {
                ChangeKind::M
            };
            let diff_text = truncate_diff(git::diff(root, &c.path).unwrap_or_default());
            let (plus, minus) = count_diff_lines(&diff_text);
            let hunks = if diff_text.is_empty() {
                Vec::new()
            } else {
                vec![diff_text]
            };
            FileChange {
                path: PathBuf::from(c.path),
                kind,
                plus,
                minus,
                hunks,
                selected: true,
                reviewed: false,
                comments: Vec::new(),
            }
        })
        .collect()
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

fn resolve_safe_file(root: &Path, rel: &str) -> Result<PathBuf> {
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

fn login_hint(profile: &ProviderProfile) -> String {
    let home = profile.isolated_home.display();
    match profile.provider {
        Provider::ClaudeCode => format!(
            "请在独立终端设置 USERPROFILE/HOME/APPDATA/LOCALAPPDATA/CLAUDE_CONFIG_DIR={home} 后运行 claude login"
        ),
        Provider::Codex => format!(
            "请在独立终端设置 USERPROFILE/HOME/APPDATA/LOCALAPPDATA/CODEX_HOME={home} 后运行 codex login"
        ),
        Provider::Antigravity => format!(
            "请在独立终端设置 USERPROFILE/HOME/APPDATA/LOCALAPPDATA/GEMINI_HOME={home} 后运行 agy login"
        ),
    }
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

fn build_tool_call(kind: &str, detail: &Value) -> ToolCall {
    let id = detail["id"]
        .as_str()
        .or_else(|| detail["itemId"].as_str())
        .or_else(|| detail["toolCallId"].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let name = detail["name"]
        .as_str()
        .or_else(|| detail["title"].as_str())
        .or_else(|| detail["type"].as_str())
        .unwrap_or(kind)
        .to_owned();
    let input = serde_json::to_string(detail).unwrap_or_default();
    let output = detail
        .get("output")
        .or_else(|| detail.get("result"))
        .map(|v| serde_json::to_string(v).unwrap_or_default());
    ToolCall {
        id,
        name,
        input,
        output,
    }
}

fn format_approval(id: &Value, kind: &str, detail: &Value) -> ApprovalRequest {
    let id_str = match id {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let title = detail["command"]
        .as_str()
        .or_else(|| detail["title"].as_str())
        .map(|s| format!("{kind}: {s}"))
        .unwrap_or_else(|| kind.to_owned());
    let details = serde_json::to_string_pretty(detail).unwrap_or_default();
    ApprovalRequest {
        id: id_str,
        title,
        details,
    }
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
        .find(|t| t.profile_id == turn.profile_id && t.native_session_id.is_some())
        .and_then(|t| t.native_session_id.clone())
}

const MAX_HANDOFF_BYTES: usize = 24_000;

fn build_handoff_prompt(task: &Task, turn: &ade_core::Turn) -> (String, usize) {
    if task.turns.len() <= 1 {
        return (turn.prompt.clone(), 0);
    }
    let prior = &task.turns[..task.turns.len() - 1];
    let start_idx = prior
        .iter()
        .rposition(|t| t.profile_id == turn.profile_id && t.native_session_id.is_some())
        .map_or(0, |idx| idx + 1);
    let unseen = &prior[start_idx..];
    if unseen.is_empty() {
        return (turn.prompt.clone(), 0);
    }
    let mut chunks: Vec<String> = Vec::new();
    let mut used_bytes = 0usize;
    let mut count = 0usize;
    for prev in unseen.iter().rev() {
        let mut entry = format!("### 轮次 · {}\n用户：{}\n", prev.model, prev.prompt.trim());
        if !prev.reply.trim().is_empty() {
            entry.push_str(&format!("助手：{}\n", prev.reply.trim()));
        }
        if !prev.changed_files.is_empty() {
            let paths: Vec<String> = prev
                .changed_files
                .iter()
                .take(8)
                .map(|f| normalize_rel_str(&f.path))
                .collect();
            entry.push_str(&format!("变更文件：{}\n", paths.join(", ")));
        }
        if used_bytes + entry.len() > MAX_HANDOFF_BYTES && count > 0 {
            break;
        }
        used_bytes += entry.len();
        count += 1;
        chunks.push(entry);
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
    let wire = format!(
        "{header}{}\n---\n\n以下是用户的最新指令：\n{}",
        chunks.join("\n"),
        turn.prompt
    );
    (wire, count)
}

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
        Ok(Self {
            inner: Arc::new(Inner {
                store,
                data_dir,
                app,
                active: Mutex::new(ActiveView::default()),
                turns: Mutex::new(HashMap::new()),
                terminals: Mutex::new(HashMap::new()),
                discards: Mutex::new(HashMap::new()),
                merges: Mutex::new(HashMap::new()),
                worktrees: Mutex::new(worktrees),
                task_options: Mutex::new(task_options),
            }),
        })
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
        let map = self.inner.worktrees.lock().await.clone();
        self.inner
            .store
            .save_setting(WORKTREES_KEY, &serde_json::to_value(map)?)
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
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let ws = self.inner.store.workspace(ws_id).await?;
        let task = self.inner.store.task(task_id).await?;
        let root = if task.dir == TaskDir::Tree {
            let entry = self.inner.worktrees.lock().await.get(&task_id).cloned();
            match entry {
                Some(wt) if wt.path.is_dir() => wt.path,
                Some(_) => bail!("该会话的独立工作树目录不存在或已被移除"),
                None if task.turns.is_empty() && task.state == TaskState::Draft => ws.path.clone(),
                None => {
                    let probe = ws.path.clone();
                    let no_wt = tokio::task::spawn_blocking(move || {
                        is_repo_without_worktree_support(&probe)
                    })
                    .await
                    .unwrap_or(false);
                    if no_wt {
                        ws.path.clone()
                    } else {
                        bail!("该会话的独立工作树不存在或已被移除")
                    }
                }
            }
        } else {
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
        let mut workspaces = self.inner.store.workspaces().await?;
        for ws in &mut workspaces {
            for task in &mut ws.tasks {
                self.apply_pending_options(task).await;
            }
        }
        let profiles = self.inner.store.profiles().await?;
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
            limits: Vec::new(),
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

    pub async fn login_profile(&self, profile_id: Uuid) -> Result<()> {
        let profile = self.inner.store.profile(profile_id).await?;
        fs::create_dir_all(&profile.isolated_home).context("无法创建隔离账号目录")?;
        if provider_kind(profile.provider).executable().is_err() {
            bail!(
                "未检测到 {:?} CLI；安装后{}",
                profile.provider,
                login_hint(&profile)
            );
        }
        bail!(
            "为避免读取系统默认凭据，暂不自动弹出登录流程。{}",
            login_hint(&profile)
        )
    }

    pub async fn update_profile(&self, profile: ProviderProfile) -> Result<ProviderProfile> {
        let existing = self.inner.store.profile(profile.id).await?;
        ensure!(
            existing.provider == profile.provider,
            "不能更改已有账号的提供方类型"
        );
        self.inner.store.save_profile(&profile).await?;
        Ok(profile)
    }

    pub async fn delete_profile(&self, profile_id: Uuid) -> Result<()> {
        self.inner.store.delete_profile(profile_id).await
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
        let task = self.inner.store.create_task(workspace_id).await?;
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
        let task = self
            .inner
            .store
            .create_child_task(parent_id, kind, title)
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
            TaskEdit::UpdateQueued { entry } => {
                self.inner.store.edit_queue(task_id, entry).await?;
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
                let wanted = path.replace('\\', "/");
                let has_entry = self
                    .inner
                    .store
                    .task(task_id)
                    .await?
                    .files
                    .iter()
                    .any(|f| normalize_rel_str(&f.path) == wanted);
                let fallback_entry = if !has_entry {
                    let (_, _, root) = self.task_root(task_id).await?;
                    let target = wanted.clone();
                    tokio::task::spawn_blocking(move || {
                        let changes = git::changes(&root)?;
                        let Some(change) = changes.into_iter().find(|c| c.path == target) else {
                            return Ok::<_, anyhow::Error>(None);
                        };
                        let kind =
                            if change.index == '?' || change.index == 'A' || change.worktree == 'A'
                            {
                                ChangeKind::A
                            } else if change.index == 'D' || change.worktree == 'D' {
                                ChangeKind::D
                            } else {
                                ChangeKind::M
                            };
                        let diff_text =
                            truncate_diff(git::diff(&root, &target).unwrap_or_default());
                        let (plus, minus) = count_diff_lines(&diff_text);
                        let hunks = if diff_text.is_empty() {
                            Vec::new()
                        } else {
                            vec![diff_text]
                        };
                        Ok(Some(FileChange {
                            path: PathBuf::from(target),
                            kind,
                            plus,
                            minus,
                            hunks,
                            selected: true,
                            reviewed: false,
                            comments: Vec::new(),
                        }))
                    })
                    .await??
                } else {
                    None
                };
                self.inner
                    .store
                    .update_task(task_id, |t| {
                        if let Some(entry) = t
                            .files
                            .iter_mut()
                            .find(|f| normalize_rel_str(&f.path) == wanted)
                        {
                            entry.reviewed = reviewed;
                            entry.comments = comments;
                            Ok(())
                        } else if let Some(mut entry) = fallback_entry {
                            entry.reviewed = reviewed;
                            entry.comments = comments;
                            t.files.push(entry);
                            Ok(())
                        } else {
                            bail!("变更文件不存在")
                        }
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
        let task_id = input.task_id;
        if let Some(entry) = self.inner.discards.lock().await.remove(&task_id) {
            let wt = entry.discard.undo();
            self.inner.worktrees.lock().await.insert(task_id, wt);
            let _ = self.persist_worktrees().await;
        }
        let send_mode = self
            .inner
            .store
            .setting(PREFERENCES_KEY)
            .await?
            .and_then(|v| serde_json::from_value::<Preferences>(v).ok())
            .map_or(crate::SendMode::Steer, |p| p.send_mode);
        if send_mode == crate::SendMode::Steer {
            if let Ok(live_task) = self.inner.store.task(task_id).await {
                if live_task.state == TaskState::Run {
                    let ctrl = self
                        .inner
                        .turns
                        .lock()
                        .await
                        .get(&task_id)
                        .map(|t| t.control.clone());
                    if let Some(tx) = ctrl {
                        if live_task.profile_id == Some(input.profile_id)
                            && live_task.model.as_deref() == Some(input.model.as_str())
                        {
                            let (reply_tx, reply_rx) = oneshot::channel();
                            if tx
                                .send(TurnControl::Steer {
                                    prompt: input.prompt.clone(),
                                    reply: reply_tx,
                                })
                                .is_ok()
                            {
                                if let Ok(Ok(())) = reply_rx.await {
                                    let _ = self
                                        .inner
                                        .store
                                        .save_draft(task_id, String::new(), Vec::new())
                                        .await;
                                    if let Ok(ws_id) = self.inner.store.workspace_id(task_id).await
                                    {
                                        self.emit_delta(CoreEvent::TaskChanged {
                                            workspace_id: ws_id,
                                            task_id,
                                        });
                                    }
                                    return Ok(SendResult::Steered { task_id });
                                }
                            }
                            let queued = self.inner.store.enqueue_front_for_steer(input).await?;
                            let _ = tx.send(TurnControl::StopAndAdvance);
                            if let Ok(ws_id) = self.inner.store.workspace_id(queued.id).await {
                                self.emit_delta(CoreEvent::TaskChanged {
                                    workspace_id: ws_id,
                                    task_id: queued.id,
                                });
                            }
                            return Ok(SendResult::Steered { task_id: queued.id });
                        }
                    }
                }
            }
        }
        let outcome = self.inner.store.send(input).await?;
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

    fn spawn_turn(&self, task: Task) {
        let service = self.clone();
        tokio::spawn(async move {
            let task_id = task.id;
            let Some(turn) = task.turns.last().cloned() else {
                return;
            };
            let turn_id = turn.id;
            if let Err(err) = service.run_turn(task, turn).await {
                service.inner.turns.lock().await.remove(&task_id);
                let already_ended = service
                    .inner
                    .store
                    .task(task_id)
                    .await
                    .is_ok_and(|t| !t.state.is_live());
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

    async fn run_turn(&self, task: Task, turn: ade_core::Turn) -> Result<()> {
        let task_id = task.id;
        let turn_id = turn.id;
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let ws = self.inner.store.workspace(ws_id).await?;

        let cwd = if task.dir == TaskDir::Tree {
            let existing = self.inner.worktrees.lock().await.get(&task_id).cloned();
            let wt = match existing {
                Some(wt) if wt.path.is_dir() => Some(wt),
                Some(_) => bail!("该会话的独立工作树目录不存在或已被移除"),
                None => {
                    let project = ws.path.clone();
                    let id = task_id.to_string();
                    let probe_result = tokio::task::spawn_blocking(move || {
                        if is_repo_without_worktree_support(&project) {
                            return Ok::<_, anyhow::Error>(None);
                        }
                        match git::create_worktree(&project, &id, false) {
                            Ok(wt) => Ok(Some(wt)),
                            Err(err) if is_non_git_error(&err) => Ok(None),
                            Err(err) => Err(err),
                        }
                    })
                    .await??;
                    if let Some(created) = probe_result {
                        self.inner
                            .worktrees
                            .lock()
                            .await
                            .insert(task_id, created.clone());
                        self.persist_worktrees().await?;
                        Some(created)
                    } else {
                        self.record_notice(
                            task_id,
                            turn_id,
                            "当前目录不是已初始化提交的 Git 仓库，已回退到项目目录运行",
                        )
                        .await;
                        None
                    }
                }
            };
            wt.map_or_else(|| ws.path.clone(), |wt| wt.path)
        } else {
            ws.path.clone()
        };
        let cwd = strip_verbatim(cwd);

        let cp_cwd = cwd.clone();
        let cp_result = tokio::task::spawn_blocking(move || match git::discover(&cp_cwd) {
            Ok(repo) if repo.branch.is_some() && repo.head.is_some() => {
                git::checkpoint(&cp_cwd).map(Some)
            }
            Ok(_) => Ok(None),
            Err(err) if is_non_git_error(&err) => Ok(None),
            Err(err) => Err(err),
        })
        .await?;
        match cp_result {
            Ok(Some(cp)) => {
                self.inner
                    .store
                    .snapshot(task_id, turn_id, cp.reference)
                    .await?;
            }
            Ok(None) => {}
            Err(err) => {
                self.record_notice(task_id, turn_id, &format!("已跳过本轮转折点快照: {err}"))
                    .await;
            }
        }

        let profile = self.inner.store.profile(turn.profile_id).await?;
        let native_session_id = native_session_id_for_turn(&task, &turn);
        let (wire_prompt, handoff_count) = build_handoff_prompt(&task, &turn);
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

        let mut protocol = Protocol::new(cfg)?;
        let Cli {
            mut session,
            mut stdin,
            stdout,
            stderr,
        } = Cli::spawn(&cmd)?;
        let cancellation = session.cancellation();
        let (control_tx, mut control_rx) = mpsc::unbounded_channel();
        self.inner.turns.lock().await.insert(
            task_id,
            RunningTurn {
                turn_id,
                cancellation: cancellation.clone(),
                control: control_tx,
            },
        );

        let mut stdout_lines = BufReader::new(stdout).lines();
        let mut stderr_lines = BufReader::new(stderr).lines();
        let mut stderr_buf = String::new();
        let mut pending_approvals: HashMap<String, Value> = HashMap::new();
        let mut stop_requested = false;
        let mut steer_requested = false;
        let mut kill_scheduled = false;
        let mut deny_transition: Option<ade_core::sessions::Transition> = None;
        let mut last_thread_usage: (u64, u64, u64) = (0, 0, 0);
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
                line = stdout_lines.next_line(), if stdout_open => {
                    match line {
                        Ok(Some(line)) if !line.trim().is_empty() => {
                            let effects = protocol.receive_line(&line)?;
                            for effect in effects {
                                match effect {
                                    ade_core::providers::Effect::Send(val) => {
                                        stdin.send(&val).await?;
                                    }
                                    ade_core::providers::Effect::Ready => {
                                        for e in protocol.prompt(&wire_prompt)? {
                                            if let ade_core::providers::Effect::Send(v) = e {
                                                stdin.send(&v).await?;
                                            }
                                        }
                                    }
                                    ade_core::providers::Effect::NativeSessionId(id) => {
                                        self.inner.store.native_session(task_id, turn_id, id).await?;
                                    }
                                    ade_core::providers::Effect::TextDelta(text) => {
                                        self.inner.store.append_text(task_id, turn_id, &text).await?;
                                        self.emit_delta(CoreEvent::TextDelta { task_id, turn_id, text });
                                    }
                                    ade_core::providers::Effect::Step { kind, detail } => {
                                        let call = build_tool_call(&kind, &detail);
                                        self.inner.store.tool_call(task_id, turn_id, call.clone()).await?;
                                        self.emit_delta(CoreEvent::ToolCall { task_id, turn_id, call });
                                    }
                                    ade_core::providers::Effect::Approval { id, kind, detail } => {
                                        let request = format_approval(&id, &kind, &detail);
                                        if self.inner.store.request_approval(task_id, turn_id, request.clone()).await? {
                                            pending_approvals.insert(request.id.clone(), id);
                                            self.emit_delta(CoreEvent::ApprovalRequested { task_id, turn_id, request });
                                            self.emit_delta(CoreEvent::StateChanged { task_id, state: TaskState::Ask });
                                            self.emit_delta(CoreEvent::TaskChanged { workspace_id: ws_id, task_id });
                                        }
                                    }
                                    ade_core::providers::Effect::ApprovalCancelled(id) => {
                                        let key = match &id {
                                            Value::String(s) => s.clone(),
                                            other => other.to_string(),
                                        };
                                        pending_approvals.remove(&key);
                                    }
                                    ade_core::providers::Effect::Usage { scope, input, cached, output, cost_usd } => {
                                        let (d_in, d_cached, d_out) = match scope {
                                            UsageScope::Turn => (input, cached, output),
                                            UsageScope::ThreadTotal => {
                                                let delta = (
                                                    input.saturating_sub(last_thread_usage.0),
                                                    cached.saturating_sub(last_thread_usage.1),
                                                    output.saturating_sub(last_thread_usage.2),
                                                );
                                                last_thread_usage = (
                                                    last_thread_usage.0.max(input),
                                                    last_thread_usage.1.max(cached),
                                                    last_thread_usage.2.max(output),
                                                );
                                                delta
                                            }
                                        };
                                        if d_in == 0 && d_cached == 0 && d_out == 0 && cost_usd.is_none() {
                                            continue;
                                        }
                                        let sample = UsageSample {
                                            task_id,
                                            turn_id,
                                            profile_id: turn.profile_id,
                                            model: turn.model.clone(),
                                            ts: Utc::now(),
                                            cost_usd,
                                            tokens_in: d_in.min(u32::MAX as u64) as u32,
                                            tokens_cached: d_cached.min(u32::MAX as u64) as u32,
                                            tokens_out: d_out.min(u32::MAX as u64) as u32,
                                            speed: Speed::Standard,
                                        };
                                        let _ = self.inner.store.record_usage(&sample).await;
                                        self.emit_delta(CoreEvent::Usage { sample });
                                    }
                                    ade_core::providers::Effect::Notice(msg) => {
                                        self.record_notice(task_id, turn_id, msg).await;
                                    }
                                    ade_core::providers::Effect::Quota(_) => {}
                                    ade_core::providers::Effect::Failed(reason) => {
                                        finished = Some(Finish::Failed(reason.into()));
                                        cancellation.cancel();
                                    }
                                    ade_core::providers::Effect::Completed => {
                                        let scan_root = cwd.clone();
                                        let files = tokio::task::spawn_blocking(move || collect_file_changes(&scan_root)).await.unwrap_or_default();
                                        finished = Some(Finish::Done {
                                            changed_files: files.clone(),
                                            files,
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
                                } else if !stderr_buf.trim().is_empty() {
                                    Finish::Failed(stderr_buf.trim().to_owned())
                                } else {
                                    Finish::Failed("CLI 进程提前退出".into())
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
                        Some(TurnControl::Stop) => {
                            stop_requested = true;
                            if let Ok(effects) = protocol.interrupt() {
                                for e in effects {
                                    if let ade_core::providers::Effect::Send(v) = e {
                                        let _ = stdin.send(&v).await;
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
                        Some(TurnControl::StopAndAdvance) => {
                            stop_requested = true;
                            steer_requested = true;
                            if let Ok(effects) = protocol.interrupt() {
                                for e in effects {
                                    if let ade_core::providers::Effect::Send(v) = e {
                                        let _ = stdin.send(&v).await;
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
                        Some(TurnControl::Steer { prompt, reply }) => {
                            match protocol.steer(&prompt) {
                                Ok(effects) => {
                                    let mut send_err = None;
                                    for e in effects {
                                        if let ade_core::providers::Effect::Send(v) = e {
                                            if let Err(err) = stdin.send(&v).await {
                                                send_err = Some(err);
                                                break;
                                            }
                                        }
                                    }
                                    if let Some(err) = send_err {
                                        let _ = reply.send(Err(err));
                                    } else {
                                        self.record_notice(
                                            task_id,
                                            turn_id,
                                            &format!("已插话：{prompt}"),
                                        )
                                        .await;
                                        let _ = reply.send(Ok(()));
                                    }
                                }
                                Err(err) => {
                                    let _ = reply.send(Err(err));
                                }
                            }
                        }
                        Some(TurnControl::Approve { request_id, decision, reply }) => {
                            let Some(raw_id) = pending_approvals.remove(&request_id) else {
                                let _ = reply.send(Err(anyhow!("审批请求已失效或已处理")));
                                continue;
                            };
                            let allow = decision != ApprovalDecision::Deny;
                            if allow {
                                match self
                                    .inner
                                    .store
                                    .approve(task_id, turn_id, &request_id, decision)
                                    .await
                                {
                                    Ok(_) => {
                                        let mut send_err = None;
                                        if let Ok(effects) = protocol.decide(&raw_id, true) {
                                            for e in effects {
                                                if let ade_core::providers::Effect::Send(v) = e {
                                                    if let Err(err) = stdin.send(&v).await {
                                                        send_err = Some(err);
                                                        break;
                                                    }
                                                }
                                            }
                                        }
                                        self.emit_delta(CoreEvent::StateChanged {
                                            task_id,
                                            state: TaskState::Run,
                                        });
                                        self.emit_delta(CoreEvent::TaskChanged {
                                            workspace_id: ws_id,
                                            task_id,
                                        });
                                        if let Some(err) = send_err {
                                            finished = Some(Finish::Failed(format!(
                                                "发送审批响应失败: {err}"
                                            )));
                                            cancellation.cancel();
                                            let _ = reply.send(Err(anyhow!("发送审批响应失败: {err}")));
                                        } else {
                                            let _ = reply.send(Ok(()));
                                        }
                                    }
                                    Err(err) => {
                                        let _ = reply.send(Err(err));
                                    }
                                }
                            } else {
                                stop_requested = true;
                                if let Ok(effects) = protocol.decide(&raw_id, false) {
                                    for e in effects {
                                        if let ade_core::providers::Effect::Send(v) = e {
                                            let _ = stdin.send(&v).await;
                                        }
                                    }
                                }
                                match self
                                    .inner
                                    .store
                                    .approve(task_id, turn_id, &request_id, decision)
                                    .await
                                {
                                    Ok(transition) => {
                                        deny_transition = Some(transition);
                                        let _ = reply.send(Ok(()));
                                    }
                                    Err(err) => {
                                        let _ = reply.send(Err(err));
                                    }
                                }
                                if !kill_scheduled {
                                    kill_scheduled = true;
                                    let cancel_clone = cancellation.clone();
                                    tokio::spawn(async move {
                                        sleep(Duration::from_secs(2)).await;
                                        cancel_clone.cancel();
                                    });
                                }
                            }
                        }
                        None => {}
                    }
                }
                code = session.wait(), if process_exit.is_none() => {
                    process_exit = Some(code);
                    if !stdout_open || deny_transition.is_some() {
                        finished = Some(if stop_requested {
                            Finish::Stopped
                        } else if !stderr_buf.trim().is_empty() {
                            Finish::Failed(stderr_buf.trim().to_owned())
                        } else {
                            Finish::Failed("CLI 进程提前退出".into())
                        });
                    }
                }
            }
        }

        cancellation.cancel();
        self.inner.turns.lock().await.remove(&task_id);

        if let Some(transition) = deny_transition {
            self.emit_delta(CoreEvent::StateChanged {
                task_id,
                state: TaskState::Stop,
            });
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id: ws_id,
                task_id,
            });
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
            return Ok(());
        }

        let result = finished.unwrap_or(Finish::Stopped);
        let final_state = match &result {
            Finish::Done { .. } => TaskState::Done,
            Finish::Stopped => TaskState::Stop,
            Finish::Failed(_) => TaskState::Failed,
        };
        let files_for_events = match &result {
            Finish::Done { files, .. } => files.clone(),
            _ => Vec::new(),
        };
        let unread = self.is_unread(task_id).await;
        let transition = self
            .inner
            .store
            .finish_with_steer(task_id, turn_id, result, unread, steer_requested)
            .await?;

        for f in files_for_events {
            self.emit_delta(CoreEvent::DiffSummary {
                task_id,
                path: f.path,
                change: f.kind,
                plus: f.plus,
                minus: f.minus,
            });
        }
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: final_state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id,
        });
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
                decision,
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

    pub async fn rollback_turn(&self, task_id: Uuid, turn_id: Uuid) -> Result<()> {
        let (ws, task, root) = self.task_root(task_id).await?;
        ensure!(!task.state.is_live(), "请先停止会话后再回滚");
        let snapshot_ref = task
            .turns
            .iter()
            .find(|t| t.id == turn_id)
            .and_then(|t| t.snapshot_ref.clone())
            .context("找不到转折点")?;
        let restore_root = root.clone();
        tokio::task::spawn_blocking(move || {
            let cp = git::load_checkpoint(&restore_root, &snapshot_ref)?;
            git::restore(&restore_root, &cp)?;
            Ok::<_, anyhow::Error>(())
        })
        .await??;
        let updated = self.inner.store.rollback(task_id, turn_id).await?;
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: updated.state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        Ok(())
    }

    pub async fn list_files(&self, task_id: Uuid, query: String) -> Result<Vec<String>> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || walk_files(&root, &query)).await?
    }

    pub async fn read_file(&self, task_id: Uuid, path: String) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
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
        let (_, _, root) = self.task_root(task_id).await?;
        let canonical = strip_verbatim(root.canonicalize().context("工作区目录不可访问")?);
        match target.as_str() {
            "folder" => {
                let mut cmd = Command::new("explorer.exe");
                cmd.arg(&canonical);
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
                let candidates: &[&str] = match editor.trim().to_ascii_lowercase().as_str() {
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
                cmd.arg(&canonical).spawn().context("无法打开编辑器")?;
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

    pub async fn git_diff(&self, task_id: Uuid, path: String) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::diff(&root, &path)).await?
    }

    pub async fn git_commit(
        &self,
        task_id: Uuid,
        paths: Vec<String>,
        message: String,
    ) -> Result<String> {
        let (ws, _, root) = self.task_root(task_id).await?;
        let commit_root = root.clone();
        let committed_paths = paths.clone();
        let commit_msg = message.clone();
        let (sha, remaining_files) = tokio::task::spawn_blocking(move || {
            let sha = git::commit_selected(&commit_root, &paths, &message)?;
            let remaining = collect_file_changes(&commit_root);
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
        Ok(sha)
    }

    pub async fn git_merge_prepare(&self, task_id: Uuid) -> Result<MergePreview> {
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
        self.inner
            .merges
            .lock()
            .await
            .insert(plan_id, (task_id, plan));
        Ok(preview)
    }

    pub async fn git_merge(&self, plan_id: Uuid) -> Result<String> {
        let (task_id, plan) = self
            .inner
            .merges
            .lock()
            .await
            .remove(&plan_id)
            .context("合并预览已失效，请重新准备")?;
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

    pub async fn terminal_open(&self, task_id: Uuid, cols: u16, rows: u16) -> Result<Uuid> {
        ensure!(cols > 0 && rows > 0, "终端尺寸必须大于 0");
        let (_, _, root) = self.task_root(task_id).await?;
        let size = PtySize {
            cols,
            rows,
            ..Default::default()
        };
        let mut terminal = Terminal::powershell(root, size)?;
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
        let service = self.clone();
        let handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name(format!("sonnet-pty-{terminal_id}"))
            .spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending_utf8 = Vec::new();
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => {
                            if !pending_utf8.is_empty() {
                                let tail = decode_utf8_chunk(&mut pending_utf8, &[]);
                                let data = if pending_utf8.is_empty() {
                                    tail
                                } else {
                                    format!("{tail}\u{FFFD}")
                                };
                                if !data.is_empty() {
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
                let s = service.clone();
                handle.spawn(async move {
                    s.inner.terminals.lock().await.remove(&terminal_id);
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
}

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

    fn init_repo(dir: &Path) {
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
        wrong_provider.provider = Provider::ClaudeCode;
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
            native_session_id: native.map(str::to_owned),
            snapshot_ref: None,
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
            parent_id: None,
            kind: TaskKind::Root,
            elapsed: 0,
            started_at: None,
            turns: vec![mk_turn(p1, Some("claude-sid")), mk_turn(p2, None)],
            files: vec![],
            log: vec![],
            draft: String::new(),
            refs: vec![],
            queue: vec![],
            commit_draft: String::new(),
            terminal: vec![],
        };
        assert_eq!(native_session_id_for_turn(&task, &task.turns[1]), None);
        let (wire, count) = build_handoff_prompt(&task, &task.turns[1]);
        assert_eq!(count, 1);
        assert!(wire.contains("上下文交接"));
        assert!(wire.contains("hi"));

        // Returning to p1 after p2's turn hands off only p2's unseen delta turn.
        let mut back = task.clone();
        back.turns.push(mk_turn(p1, None));
        let (delta_wire, delta_count) = build_handoff_prompt(&back, back.turns.last().unwrap());
        assert_eq!(delta_count, 1);
        assert!(delta_wire.contains("上次发言之后新增"));

        // Default send_mode is Steer even on legacy JSON without send_mode.
        let legacy: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(legacy.send_mode, crate::SendMode::Steer);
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
            task_id: task.id,
            turn_id: Uuid::new_v4(),
            profile_id: profile.id,
            model: "m".into(),
            ts: Utc::now(),
            cost_usd: Some(0.12),
            tokens_in: 100,
            tokens_cached: 20,
            tokens_out: 30,
            speed: Speed::Standard,
        };
        svc.inner.store.record_usage(&sample).await.unwrap();
        let list = svc.list_usage(None, Some(profile.id)).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].tokens_in, 100);
        assert_eq!(list[0].tokens_out, 30);
    }
}

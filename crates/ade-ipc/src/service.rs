use crate::{
    DesktopSnapshot, DiscardStatus, GitChange, GitCommit, MergePreview, Preferences, SendResult,
    TaskEdit, TerminalOutputEvent, WorkspaceEdit, EVENT_NAME, TERMINAL_EVENT_NAME,
};
use ade_core::{
    git::{self, MergePlan, Worktree},
    providers::{Mode, Protocol, ProviderKind, SessionConfig},
    runtime::{Cancellation, Cli, CommandSpec, PtySize, Terminal},
    sessions::{Finish, SendOutcome, SessionStore},
    ApprovalDecision, ApprovalMode, ApprovalRequest, AuthStrategy, ChangeKind, CoreEvent,
    FileChange, Provider, ProviderProfile, SendInput, Speed, Task, TaskDir, TaskState, ToolCall,
    UsageSample, Workspace,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::Utc;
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
    sync::{mpsc, Mutex},
    time::sleep,
};
use uuid::Uuid;

const PREFERENCES_KEY: &str = "preferences";
const WORKTREES_KEY: &str = "worktrees";
const TASK_OPTIONS_KEY: &str = "task_options";
const MAX_LIST_FILES: usize = 500;
const MAX_READ_BYTES: u64 = 1024 * 1024;
const MAX_STDERR_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingTaskOptions {
    profile_id: Option<Uuid>,
    model: Option<String>,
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
    Approve {
        request_id: String,
        decision: ApprovalDecision,
    },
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
    discards: Mutex<HashMap<Uuid, git::Discard>>,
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
    for line in diff.lines() {
        if line.starts_with("+++") || line.starts_with("---") {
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
            let diff_text = git::diff(root, &c.path).unwrap_or_default();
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
    let base = root.canonicalize().context("工作区目录不可访问")?;
    let needle = query.trim().to_ascii_lowercase();
    let mut out = Vec::new();
    let mut stack = vec![base.clone()];
    while let Some(dir) = stack.pop() {
        if out.len() >= MAX_LIST_FILES {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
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
                if let Ok(rel) = path.strip_prefix(&base) {
                    let s = rel.to_string_lossy().replace('\\', "/");
                    if needle.is_empty() || s.to_ascii_lowercase().contains(&needle) {
                        out.push(s);
                        if out.len() >= MAX_LIST_FILES {
                            break;
                        }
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
    let msg = err.to_string().to_ascii_lowercase();
    msg.contains("not a git repository") || msg.contains("不是 git 仓库")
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
        if !task.state.is_live() && task.turns.is_empty() {
            if let Some(opts) = self.inner.task_options.lock().await.get(&task.id) {
                task.profile_id = opts.profile_id;
                task.model = opts.model.clone();
                task.mode = opts.mode;
                task.dir = opts.dir;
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
            self.inner
                .worktrees
                .lock()
                .await
                .get(&task_id)
                .map(|wt| wt.path.clone())
                .filter(|p| p.is_dir())
                .unwrap_or_else(|| ws.path.clone())
        } else {
            ws.path.clone()
        };
        Ok((ws, task, root))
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

    pub async fn create_task(&self, workspace_id: Uuid) -> Result<Task> {
        let task = self.inner.store.create_task(workspace_id).await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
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
                mode,
                dir,
            } => {
                let task = self.inner.store.task(task_id).await?;
                ensure!(!task.state.is_live(), "运行或排队期间无法更改会话选项");
                self.inner.task_options.lock().await.insert(
                    task_id,
                    PendingTaskOptions {
                        profile_id,
                        model,
                        mode,
                        dir,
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
                self.inner
                    .store
                    .update_task(task_id, |t| {
                        let entry = t
                            .files
                            .iter_mut()
                            .find(|f| normalize_rel_str(&f.path) == wanted)
                            .context("变更文件不存在")?;
                        entry.reviewed = reviewed;
                        entry.comments = comments;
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
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        self.inner.store.delete_task(task_id).await?;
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
                let unread = service.is_unread(task_id).await;
                let msg = err.to_string();
                let next = service
                    .inner
                    .store
                    .finish(task_id, turn_id, Finish::Failed(msg), unread)
                    .await;
                service.inner.turns.lock().await.remove(&task_id);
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
            let existing = self
                .inner
                .worktrees
                .lock()
                .await
                .get(&task_id)
                .cloned()
                .filter(|wt| wt.path.is_dir());
            let wt = match existing {
                Some(wt) => wt,
                None => {
                    let project = ws.path.clone();
                    let id = task_id.to_string();
                    let created = tokio::task::spawn_blocking(move || {
                        git::create_worktree(&project, &id, false)
                    })
                    .await??;
                    self.inner
                        .worktrees
                        .lock()
                        .await
                        .insert(task_id, created.clone());
                    self.persist_worktrees().await?;
                    created
                }
            };
            wt.path
        } else {
            ws.path.clone()
        };

        let cp_cwd = cwd.clone();
        let cp = tokio::task::spawn_blocking(move || match git::discover(&cp_cwd) {
            Ok(repo) if repo.branch.is_some() && repo.head.is_some() => {
                git::checkpoint(&cp_cwd).map(Some)
            }
            Ok(_) => Ok(None),
            Err(err) if is_non_git_error(&err) => Ok(None),
            Err(err) => Err(err),
        })
        .await??;
        if let Some(cp) = cp {
            self.inner
                .store
                .snapshot(task_id, turn_id, cp.reference)
                .await?;
        }

        let profile = self.inner.store.profile(turn.profile_id).await?;
        let native_session_id = task
            .turns
            .iter()
            .rev()
            .skip(1)
            .find_map(|t| t.native_session_id.clone());
        let cfg = SessionConfig {
            provider: provider_kind(profile.provider),
            model: turn.model.clone(),
            cwd: cwd.clone(),
            isolated_home: profile.isolated_home.clone(),
            mode: protocol_mode(task.mode),
            native_session_id,
        };
        let launch = cfg.launch_spec()?;
        let mut cmd = CommandSpec::new(launch.exe, launch.cwd);
        cmd.args = launch.args;
        cmd.env = launch.env;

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
                                        for e in protocol.prompt(&turn.prompt)? {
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
                                    ade_core::providers::Effect::Usage { input, cached, output, cost_usd, .. } => {
                                        self.emit_delta(CoreEvent::Usage {
                                            sample: UsageSample {
                                                task_id,
                                                turn_id,
                                                profile_id: turn.profile_id,
                                                model: turn.model.clone(),
                                                ts: Utc::now(),
                                                cost_usd,
                                                tokens_in: input.min(u32::MAX as u64) as u32,
                                                tokens_cached: cached.min(u32::MAX as u64) as u32,
                                                tokens_out: output.min(u32::MAX as u64) as u32,
                                                speed: Speed::Standard,
                                            },
                                        });
                                    }
                                    ade_core::providers::Effect::Quota(_)
                                    | ade_core::providers::Effect::Notice(_) => {}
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
                            let cancel_clone = cancellation.clone();
                            tokio::spawn(async move {
                                sleep(Duration::from_secs(3)).await;
                                cancel_clone.cancel();
                            });
                        }
                        Some(TurnControl::Approve { request_id, decision }) => {
                            let Some(raw_id) = pending_approvals.remove(&request_id) else {
                                continue;
                            };
                            let allow = decision != ApprovalDecision::Deny;
                            if !allow {
                                stop_requested = true;
                            }
                            if let Ok(effects) = protocol.decide(&raw_id, allow) {
                                for e in effects {
                                    if let ade_core::providers::Effect::Send(v) = e {
                                        let _ = stdin.send(&v).await;
                                    }
                                }
                            }
                            if !allow {
                                cancellation.cancel();
                                finished = Some(Finish::Stopped);
                            }
                        }
                        None => {}
                    }
                }
                code = session.wait(), if process_exit.is_none() => {
                    process_exit = Some(code);
                    if !stdout_open {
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
            .finish(task_id, turn_id, result, unread)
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
        let ctrl = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|t| t.turn_id == turn_id)
            .map(|t| (t.control.clone(), t.cancellation.clone()));
        if let Some((tx, cancel)) = ctrl {
            let _ = tx.send(TurnControl::Stop);
            tokio::spawn(async move {
                sleep(Duration::from_secs(3)).await;
                cancel.cancel();
            });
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
        let transition = self
            .inner
            .store
            .approve(task_id, turn_id, &request_id, decision)
            .await?;
        let state = transition.task.state;
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|t| t.turn_id == turn_id)
            .map(|t| (t.control.clone(), t.cancellation.clone()));
        if let Some((tx, cancel)) = tx {
            let _ = tx.send(TurnControl::Approve {
                request_id,
                decision,
            });
            if decision == ApprovalDecision::Deny {
                cancel.cancel();
            }
        }
        self.emit_delta(CoreEvent::StateChanged { task_id, state });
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
        let canonical = root.canonicalize().context("工作区目录不可访问")?;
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
                let exe = match editor.to_ascii_lowercase().as_str() {
                    "cursor" => find_on_path("cursor.cmd").or_else(|| find_on_path("cursor.exe")),
                    _ => find_on_path("code.cmd").or_else(|| find_on_path("code.exe")),
                };
                if let Some(exe) = exe {
                    let mut cmd = Command::new(exe);
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        cmd.creation_flags(0x08000000);
                    }
                    cmd.arg(&canonical).spawn().context("无法打开编辑器")?;
                } else {
                    Command::new("explorer.exe")
                        .arg(&canonical)
                        .spawn()
                        .context("未找到编辑器且无法打开文件夹")?;
                }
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
        let sha =
            tokio::task::spawn_blocking(move || git::commit_selected(&root, &paths, &message))
                .await??;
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
        let sha = tokio::task::spawn_blocking(move || git::merge(&plan)).await??;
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
        self.inner.discards.lock().await.insert(task_id, discard);
        let service = self.clone();
        tokio::spawn(async move {
            sleep(remaining + Duration::from_millis(50)).await;
            let pending = service.inner.discards.lock().await.remove(&task_id);
            if let Some(discard) = pending {
                let res = tokio::task::spawn_blocking(move || discard.finish()).await;
                if matches!(res, Ok(Ok(_))) {
                    service.inner.worktrees.lock().await.remove(&task_id);
                    let _ = service.persist_worktrees().await;
                    if let Ok(ws_id) = service.inner.store.workspace_id(task_id).await {
                        service.emit_delta(CoreEvent::TaskChanged {
                            workspace_id: ws_id,
                            task_id,
                        });
                    }
                }
            }
        });
        Ok(DiscardStatus {
            task_id,
            remaining_ms,
        })
    }

    pub async fn git_undo_discard(&self, task_id: Uuid) -> Result<()> {
        let discard = self
            .inner
            .discards
            .lock()
            .await
            .remove(&task_id)
            .context("没有可撤销的丢弃操作")?;
        let wt = discard.undo();
        self.inner.worktrees.lock().await.insert(task_id, wt);
        self.persist_worktrees().await?;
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
        std::thread::Builder::new()
            .name(format!("sonnet-pty-{terminal_id}"))
            .spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let data = String::from_utf8_lossy(&buf[..n]).into_owned();
                    service.emit_terminal(TerminalOutputEvent {
                        terminal_id,
                        task_id,
                        data,
                        closed: false,
                    });
                }
                service.emit_terminal(TerminalOutputEvent {
                    terminal_id,
                    task_id,
                    data: String::new(),
                    closed: true,
                });
                let rt = tokio::runtime::Handle::try_current();
                if let Ok(handle) = rt {
                    let s = service.clone();
                    handle.spawn(async move {
                        s.inner.terminals.lock().await.remove(&terminal_id);
                    });
                }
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
        let t = term.lock().map_err(|_| anyhow!("终端锁已损坏"))?;
        t.resize(PtySize {
            cols,
            rows,
            ..Default::default()
        })
    }

    pub async fn terminal_close(&self, terminal_id: Uuid) -> Result<()> {
        if let Some(entry) = self.inner.terminals.lock().await.remove(&terminal_id) {
            entry.cancellation.cancel();
        }
        Ok(())
    }

    pub fn shutdown_blocking(&self) {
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

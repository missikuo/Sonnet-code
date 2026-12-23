use ade_core::{
    ApprovalMode, Automation, Comment, LimitWindow, Note, Provider, ProviderProfile, QueuedPrompt,
    Reference, TaskDir, Workspace,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SendMode {
    #[default]
    Steer,
    Queue,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(default)]
pub struct Preferences {
    pub onboarded: bool,
    pub theme: Theme,
    pub reduce_motion: bool,
    pub default_mode: ApprovalMode,
    pub worktree: bool,
    pub enter_to_send: bool,
    pub send_mode: SendMode,
    pub compact_percent: u8,
    pub compact_idle: bool,
    pub hidden_details: Vec<String>,
    pub notify_done: bool,
    pub notify_approval: bool,
    pub quiet_start: Option<String>,
    pub quiet_end: Option<String>,
    pub editor: String,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            onboarded: false,
            theme: Theme::System,
            reduce_motion: false,
            default_mode: ApprovalMode::Auto,
            worktree: true,
            enter_to_send: true,
            send_mode: SendMode::Steer,
            compact_percent: 85,
            compact_idle: false,
            hidden_details: [
                "env", "editor", "repo", "git", "server", "auto", "side", "tasks", "load",
            ]
            .map(String::from)
            .to_vec(),
            notify_done: true,
            notify_approval: true,
            quiet_start: None,
            quiet_end: None,
            editor: "VS Code".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct DesktopSnapshot {
    pub workspaces: Vec<Workspace>,
    pub profiles: Vec<ProviderProfile>,
    pub detected: Vec<Provider>,
    pub limits: Vec<LimitWindow>,
    pub preferences: Preferences,
    pub active_workspace: Option<Uuid>,
    pub active_task: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SendResult {
    Started { task_id: Uuid },
    Queued { task_id: Uuid },
    Steered { task_id: Uuid },
    Interrupted { task_id: Uuid },
    Conflict { task_id: Uuid, title: String },
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskEdit {
    Draft {
        text: String,
        refs: Vec<Reference>,
    },
    Options {
        profile_id: Option<Uuid>,
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        mode: ApprovalMode,
        dir: TaskDir,
    },
    Rename {
        title: String,
    },
    Pin {
        pinned: bool,
    },
    Read,
    Unread,
    Settle {
        settled: bool,
        unread: Option<bool>,
    },
    UpdateQueued {
        entry: QueuedPrompt,
    },
    MoveQueued {
        id: Uuid,
        position: usize,
    },
    RemoveQueued {
        id: Uuid,
    },
    CommitDraft {
        message: String,
    },
    Review {
        path: String,
        reviewed: bool,
        comments: Vec<Comment>,
    },
    ReviewSent {
        comments: Vec<ReviewReceipt>,
    },
}

#[derive(Debug, Clone, Deserialize, TS)]
pub struct ReviewReceipt {
    pub path: String,
    pub time: chrono::DateTime<chrono::Utc>,
    pub revision: String,
    pub text: String,
}

/// `Rename` 的空字符串表示恢复为文件夹名。
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkspaceEdit {
    SaveNote { note: Note },
    DeleteNote { id: Uuid },
    SaveAutomation { automation: Automation },
    DeleteAutomation { id: Uuid },
    Rename { name: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct GitChange {
    pub path: String,
    pub index: String,
    pub worktree: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct GitCommit {
    pub id: String,
    #[ts(type = "number")]
    pub timestamp: i64,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitReviewScope {
    Working,
    Turn { turn_id: Uuid },
    Session,
    Commit { commit: String },
    Checkpoints { from_turn: Uuid, to_turn: Uuid },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitFileAction {
    Stage,
    Unstage,
    Restore,
    StageHunk { header: String },
    RestoreHunk { header: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct RollbackPreview {
    pub rounds: usize,
    pub commits: usize,
    pub files: Vec<String>,
    pub branch: Option<String>,
    pub revision: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct MergePreview {
    pub plan_id: Uuid,
    pub task_id: Uuid,
    pub branch: String,
    pub source: String,
    pub main: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct DiscardStatus {
    pub task_id: Uuid,
    #[ts(type = "number")]
    pub remaining_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct TerminalOutputEvent {
    pub terminal_id: Uuid,
    pub task_id: Uuid,
    pub data: String,
    pub closed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct GitBranchRef {
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: String,
}

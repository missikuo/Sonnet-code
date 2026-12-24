use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::TS;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Codex,
    Antigravity,
    Pi,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AuthStrategy {
    IsolatedHome,
    CredentialSnapshot,
    SystemConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ProviderProfile {
    pub id: Uuid,
    pub provider: Provider,
    pub label: String,
    pub models: Vec<String>,
    pub auth_strategy: AuthStrategy,
    pub isolated_home: PathBuf,
    pub plan: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum LimitKind {
    Session,
    Weekly,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct LimitWindow {
    pub profile_id: Uuid,
    pub kind: LimitKind,
    pub remaining_pct: Option<u8>,
    pub resets_at: Option<DateTime<Utc>>,
    pub pace_pct: Option<u8>,
    pub recover_note: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub pool_id: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub label: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub source: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub checked_at: Option<DateTime<Utc>>,
    #[serde(default)]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Speed {
    Standard,
    Fast,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct UsageSample {
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub task_id: Uuid,
    pub turn_id: Uuid,
    pub profile_id: Uuid,
    pub model: String,
    pub ts: DateTime<Utc>,
    #[serde(default)]
    pub tokens_cache_write: Option<u32>,
    #[serde(default)]
    pub tokens_reasoning: Option<u32>,
    pub tokens_in: u32,
    pub tokens_cached: u32,
    pub tokens_out: u32,
    pub speed: Speed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ContextUsage {
    pub used_tokens: u32,
    pub window_tokens: u32,
    pub turn_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    Draft,
    Run,
    Ask,
    Wait,
    Done,
    Stop,
    Failed,
    Paused,
    Closed,
}

impl TaskState {
    pub fn is_live(self) -> bool {
        matches!(self, Self::Run | Self::Ask | Self::Wait)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TaskKind {
    #[default]
    Root,
    Side,
    Subagent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TaskDir {
    Current,
    Tree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub enum ApprovalMode {
    Auto,
    Ask,
    ReadOnly,
    Plan,
    /// 完全访问：不审批、不设沙箱、可联网，只应在可信环境中使用。
    FullAccess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    AllowOnce,
    AllowSession,
    AllowAlways,
    AllowGlobal,
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ApprovalRequest {
    pub id: String,
    pub title: String,
    pub details: String,
    #[serde(default)]
    #[ts(optional)]
    pub questions: Option<Vec<InputQuestion>>,
    #[serde(default)]
    pub can_remember: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct InputOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct InputQuestion {
    pub id: String,
    pub header: String,
    pub question: String,
    pub options: Vec<InputOption>,
    pub multiple: bool,
    pub required: bool,
    pub accepts_text: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ApprovalRule {
    pub id: Uuid,
    pub workspace_id: Option<Uuid>,
    pub profile_id: Uuid,
    pub cwd: PathBuf,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ConflictChoice {
    Tree,
    Wait,
    Current,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct SendInput {
    pub task_id: Uuid,
    pub prompt: String,
    pub refs: Vec<Reference>,
    pub profile_id: Uuid,
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    pub mode: ApprovalMode,
    pub dir: TaskDir,
    pub conflict: Option<ConflictChoice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub enum TaskGroup {
    #[serde(rename = "已置顶")]
    Pinned,
    #[serde(rename = "今天")]
    Today,
    #[serde(rename = "昨天")]
    Yesterday,
    #[serde(rename = "更早")]
    Earlier,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reference {
    Note { id: Uuid },
    Attachment { id: Uuid, name: String },
    File { path: PathBuf },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct QueuedPrompt {
    pub id: Uuid,
    pub prompt: String,
    pub refs: Vec<Reference>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Task {
    pub id: Uuid,
    pub updated_at: DateTime<Utc>,
    pub title: String,
    pub branch: String,
    pub dir: TaskDir,
    pub state: TaskState,
    pub profile_id: Option<Uuid>,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    pub mode: ApprovalMode,
    pub group: TaskGroup,
    pub unread: bool,
    #[serde(default)]
    pub settled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent_turn_id: Option<Uuid>,
    #[serde(default)]
    pub parent_id: Option<Uuid>,
    #[serde(default)]
    pub kind: TaskKind,
    pub elapsed: u32,
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    #[ts(optional)]
    pub context_usage: Option<ContextUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub has_earlier: Option<bool>,
    pub turns: Vec<Turn>,
    pub files: Vec<FileChange>,
    pub log: Vec<Commit>,
    pub draft: String,
    pub refs: Vec<Reference>,
    pub queue: Vec<QueuedPrompt>,
    pub commit_draft: String,
    pub terminal: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ToolCall {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<String>,
    pub id: String,
    pub name: String,
    pub input: String,
    pub output: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Turn {
    pub id: Uuid,
    pub prompt: String,
    pub refs: Vec<Reference>,
    pub profile_id: Uuid,
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    pub time: DateTime<Utc>,
    pub state: TaskState,
    pub steps: Vec<ToolCall>,
    // 模型的推理 / 思考内容（Codex 推理摘要、ACP `agent_thought_chunk`、Pi `thinking_delta`）。
    // 只保存提供方真实下发的文本；提供方不下发时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reasoning: Option<String>,
    // 推理流实际持续的毫秒数：每段连续推理从第一个推理增量计到下一个非推理输出，累加。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reasoning_ms: Option<u32>,
    pub reply: String,
    pub command: Option<String>,
    pub planned_file: Option<PathBuf>,
    pub changed_files: Vec<FileChange>,
    pub elapsed: u32,
    pub denied: bool,
    pub error: Option<String>,
    pub approval: Option<ApprovalRequest>,
    #[serde(default)]
    pub pending_approvals: Vec<ApprovalRequest>,
    #[serde(default)]
    #[ts(optional)]
    pub proposed_plan: Option<String>,
    pub native_session_id: Option<String>,
    pub snapshot_ref: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub end_snapshot_ref: Option<String>,
}

// 对助手回复的本地评价（赞 / 踩），只保存在本机会话库，不上报给提供方。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum TurnFeedback {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
pub enum ChangeKind {
    M,
    A,
    D,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct FileChange {
    pub path: PathBuf,
    pub kind: ChangeKind,
    pub plus: u32,
    pub minus: u32,
    pub hunks: Vec<String>,
    pub selected: bool,
    pub reviewed: bool,
    pub comments: Vec<Comment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Comment {
    pub line: u32,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub context: String,
    pub revision: String,
    pub text: String,
    pub time: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sent_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Commit {
    pub sha: String,
    pub message: String,
    pub time: DateTime<Utc>,
    pub files: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Note {
    pub id: Uuid,
    pub title: String,
    pub body_md: String,
    pub edited_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Daily0900,
    Daily1800,
    AfterCommit,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Automation {
    pub id: Uuid,
    pub profile_id: Uuid,
    pub model: String,
    pub mode: ApprovalMode,
    pub title: String,
    pub trigger: Trigger,
    pub prompt: String,
    pub enabled: bool,
    pub last_run: Option<DateTime<Utc>>,
    pub runs: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct Workspace {
    pub id: Uuid,
    pub name: String,
    pub path: PathBuf,
    pub tasks: Vec<Task>,
    pub notes: Vec<Note>,
    pub automations: Vec<Automation>,
    pub history: Vec<Commit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CoreEvent {
    TaskChanged {
        workspace_id: Uuid,
        task_id: Uuid,
    },
    TaskRemoved {
        workspace_id: Uuid,
        task_id: Uuid,
    },
    ApprovalRequested {
        task_id: Uuid,
        turn_id: Uuid,
        request: ApprovalRequest,
    },
    TextDelta {
        offset: usize,
        task_id: Uuid,
        turn_id: Uuid,
        text: String,
    },
    ReasoningDelta {
        offset: usize,
        task_id: Uuid,
        turn_id: Uuid,
        text: String,
        reasoning_ms: u32,
    },
    ToolCall {
        task_id: Uuid,
        turn_id: Uuid,
        call: ToolCall,
    },
    StateChanged {
        task_id: Uuid,
        state: TaskState,
    },
    DiffSummary {
        task_id: Uuid,
        path: PathBuf,
        change: ChangeKind,
        plus: u32,
        minus: u32,
    },
    QuotaSnapshot {
        window: LimitWindow,
    },
    Usage {
        sample: UsageSample,
    },
}

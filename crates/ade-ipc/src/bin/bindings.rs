use ade_core::*;
use ade_ipc::{
    CleanupOptions, CleanupResult, ContentMatch, DatabaseMaintenanceResult, DesktopSnapshot,
    DevServerInfo, DiagnosticsExport, DiscardStatus, ExternalSessionDetail, ExternalSessionMessage,
    ExternalSessionSummary, FileEntry, FileRange, GitBranchRef, GitChange, GitCommit,
    GitFileAction, GitReviewScope, HostDiagnostics, McpServerInfo, MergePreview, Preferences,
    ProjectScriptInfo, ProviderDiagnostic, PullRequestCheck, PullRequestDetail, PullRequestSummary,
    ResolvedWorkspaceDefaults, ReviewReceipt, RollbackPreview, RuntimeInfo, SendMode, SendResult,
    SkillInfo, SlashCommandInfo, StorageReport, TaskEdit, TerminalOutputEvent, Theme,
    UpdateCheckReport, WorkspaceConfig, WorkspaceConfigInput, WorkspaceEdit, WorkspaceStorageItem,
    EVENT_NAME, TERMINAL_EVENT_NAME,
};
use std::{env, fs, path::Path};
use ts_rs::TS;

fn main() -> std::io::Result<()> {
    let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/ipc/generated.ts");
    let mut output = format!(
        "export const EVENT_NAME = {EVENT_NAME:?} as const;\nexport const TERMINAL_EVENT_NAME = {TERMINAL_EVENT_NAME:?} as const;\n"
    );
    macro_rules! export {
        ($($ty:ty),* $(,)?) => {$(
            output.push_str(&format!("export {}\n", <$ty>::decl()));
        )*};
    }
    export!(
        RuntimeInfo,
        Provider,
        AuthStrategy,
        ProviderProfile,
        LimitKind,
        LimitWindow,
        Speed,
        UsageSample,
        ContextUsage,
        TaskState,
        TaskKind,
        TaskDir,
        ApprovalMode,
        ApprovalDecision,
        ApprovalRequest,
        ApprovalRule,
        InputOption,
        InputQuestion,
        ConflictChoice,
        SendInput,
        TaskGroup,
        Reference,
        QueuedPrompt,
        Task,
        ToolCall,
        Turn,
        TurnFeedback,
        ChangeKind,
        FileChange,
        Comment,
        Commit,
        Note,
        Trigger,
        Automation,
        Workspace,
        Theme,
        SendMode,
        Preferences,
        DesktopSnapshot,
        SendResult,
        TaskEdit,
        ReviewReceipt,
        WorkspaceEdit,
        GitChange,
        GitBranchRef,
        GitCommit,
        GitReviewScope,
        GitFileAction,
        RollbackPreview,
        MergePreview,
        DiscardStatus,
        ProjectScriptInfo,
        SearchHit,
        PullRequestSummary,
        PullRequestCheck,
        PullRequestDetail,
        FileEntry,
        ContentMatch,
        FileRange,
        McpServerInfo,
        SkillInfo,
        SlashCommandInfo,
        WorkspaceConfig,
        WorkspaceConfigInput,
        ResolvedWorkspaceDefaults,
        DevServerInfo,
        ExternalSessionSummary,
        ExternalSessionMessage,
        ExternalSessionDetail,
        ProviderDiagnostic,
        HostDiagnostics,
        WorkspaceStorageItem,
        StorageReport,
        CleanupOptions,
        CleanupResult,
        DatabaseMaintenanceResult,
        UpdateCheckReport,
        DiagnosticsExport,
        TerminalOutputEvent,
        CoreEvent,
    );
    if env::args().nth(1).as_deref() == Some("--check") {
        if fs::read_to_string(&target)?.replace("\r\n", "\n") != output {
            return Err(std::io::Error::other("请运行 pnpm bindings 更新 IPC 类型"));
        }
    } else {
        fs::create_dir_all(target.parent().unwrap())?;
        fs::write(target, output)?;
    }
    Ok(())
}

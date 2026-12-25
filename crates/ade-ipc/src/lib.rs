mod contracts;
mod dev_server;
mod diagnostics;
mod files;
mod github;
mod imports;
mod notify;
mod project_config;
mod scripts;
mod service;
mod tools;

use ade_core::CoreEvent;
pub use contracts::*;
pub use dev_server::DevServerInfo;
pub use diagnostics::{
    CleanupOptions, CleanupResult, DatabaseMaintenanceResult, DiagnosticsExport, HostDiagnostics,
    ProviderDiagnostic, StorageReport, UpdateCheckReport, WorkspaceStorageItem,
};
pub use files::{ContentMatch, FileEntry, FileRange};
pub use github::{PullRequestCheck, PullRequestDetail, PullRequestSummary};
pub use imports::{ExternalSessionDetail, ExternalSessionMessage, ExternalSessionSummary};
pub use project_config::{ResolvedWorkspaceDefaults, WorkspaceConfig, WorkspaceConfigInput};
pub use scripts::ProjectScriptInfo;
use serde::Serialize;
pub use service::accounts;
pub use service::{default_data_dir, DesktopService};
use tauri::{AppHandle, Emitter};
pub use tools::{McpServerInfo, SkillInfo, SlashCommandInfo};
use ts_rs::TS;

pub const EVENT_NAME: &str = "ade:delta";
pub const TERMINAL_EVENT_NAME: &str = "ade:terminal";

#[derive(Debug, Serialize, TS)]
pub struct RuntimeInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
}

fn err(error: anyhow::Error) -> String {
    error.to_string()
}

pub mod commands {
    use super::{
        err, ContentMatch, DesktopService, DesktopSnapshot, DiscardStatus, FileEntry, FileRange,
        GitBranchRef, GitChange, GitCommit, McpServerInfo, MergePreview, Preferences,
        ProjectScriptInfo, PullRequestDetail, PullRequestSummary, RuntimeInfo, SendResult,
        SkillInfo, SlashCommandInfo, TaskEdit, WorkspaceEdit,
    };
    use ade_core::{
        ApprovalDecision, ApprovalRule, LimitWindow, Provider, ProviderProfile, SearchHit,
        SendInput, Task, TaskKind, UsageSample, Workspace,
    };
    use tauri::{AppHandle, State};
    use uuid::Uuid;

    #[tauri::command]
    pub fn runtime_info(app: AppHandle) -> RuntimeInfo {
        RuntimeInfo {
            version: app.package_info().version.to_string(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
        }
    }

    #[tauri::command]
    pub async fn desktop_snapshot(
        service: State<'_, DesktopService>,
    ) -> Result<DesktopSnapshot, String> {
        service.desktop_snapshot().await.map_err(err)
    }

    #[tauri::command]
    pub async fn set_active(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
        task_id: Option<Uuid>,
        visible: bool,
    ) -> Result<(), String> {
        service
            .set_active(workspace_id, task_id, visible)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn save_preferences(
        service: State<'_, DesktopService>,
        preferences: Preferences,
    ) -> Result<(), String> {
        service.save_preferences(preferences).await.map_err(err)
    }

    #[tauri::command]
    pub async fn open_workspace(
        service: State<'_, DesktopService>,
        path: String,
    ) -> Result<Workspace, String> {
        service.open_workspace(path).await.map_err(err)
    }

    #[tauri::command]
    pub async fn edit_workspace(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
        edit: WorkspaceEdit,
    ) -> Result<(), String> {
        service
            .edit_workspace(workspace_id, edit)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn remove_workspace(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
    ) -> Result<(), String> {
        service.remove_workspace(workspace_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn add_profile(
        service: State<'_, DesktopService>,
        provider: Provider,
        label: String,
        models: Vec<String>,
    ) -> Result<ProviderProfile, String> {
        service
            .add_profile(provider, label, models)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn update_profile(
        service: State<'_, DesktopService>,
        profile: ProviderProfile,
    ) -> Result<ProviderProfile, String> {
        service.update_profile(profile).await.map_err(err)
    }

    #[tauri::command]
    pub async fn delete_profile(
        service: State<'_, DesktopService>,
        profile_id: Uuid,
    ) -> Result<(), String> {
        service.delete_profile(profile_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn list_usage(
        service: State<'_, DesktopService>,
        since: Option<String>,
        profile_id: Option<Uuid>,
    ) -> Result<Vec<UsageSample>, String> {
        service.list_usage(since, profile_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn refresh_usage_limits(
        service: State<'_, DesktopService>,
    ) -> Result<Vec<LimitWindow>, String> {
        service.refresh_usage_limits().await.map_err(err)
    }

    #[tauri::command]
    pub async fn create_task(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
    ) -> Result<Task, String> {
        service.create_task(workspace_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn create_child_task(
        service: State<'_, DesktopService>,
        parent_id: Uuid,
        kind: TaskKind,
        title: Option<String>,
        anchor: Option<Uuid>,
    ) -> Result<Task, String> {
        service
            .child_at(parent_id, kind, title, anchor)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn stage_excerpt(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        name: String,
        text: String,
    ) -> Result<ade_core::Reference, String> {
        service
            .stage_excerpt(task_id, name, text)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn stage_attachment(
        service: State<'_, DesktopService>,
        name: String,
        content: String,
    ) -> Result<ade_core::Reference, String> {
        service.stage_attachment(name, content).await.map_err(err)
    }

    #[tauri::command]
    pub async fn task_window(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        count: usize,
    ) -> Result<Task, String> {
        service.task_window(task_id, count).await.map_err(err)
    }

    #[tauri::command]
    pub async fn get_task(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Task, String> {
        service.get_task(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn edit_task(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        edit: TaskEdit,
    ) -> Result<(), String> {
        service.edit_task(task_id, edit).await.map_err(err)
    }

    #[tauri::command]
    pub async fn delete_task(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<(), String> {
        service.delete_task(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn undo_delete(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Task, String> {
        service.undo_delete(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn send_prompt(
        service: State<'_, DesktopService>,
        input: SendInput,
        message_id: Option<Uuid>,
        delivery: Option<String>,
    ) -> Result<SendResult, String> {
        service
            .send_with_id(
                input,
                message_id.unwrap_or_else(Uuid::new_v4),
                delivery.as_deref(),
            )
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn stop_turn(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
    ) -> Result<(), String> {
        service.stop_turn(task_id, turn_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn cancel_waiting_turn(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
    ) -> Result<(), String> {
        service
            .cancel_waiting_turn(task_id, turn_id)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn decide_approval(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        decision: ApprovalDecision,
    ) -> Result<(), String> {
        service
            .decide_approval(task_id, turn_id, request_id, decision)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn answer_user_input(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        answers: Option<std::collections::BTreeMap<String, Vec<String>>>,
    ) -> Result<(), String> {
        service
            .answer_user_input(task_id, turn_id, request_id, answers)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn approval_rules(
        service: State<'_, DesktopService>,
    ) -> Result<Vec<ApprovalRule>, String> {
        service.approval_rules().await.map_err(err)
    }

    #[tauri::command]
    pub async fn set_turn_feedback(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
        value: Option<ade_core::TurnFeedback>,
    ) -> Result<(), String> {
        service
            .set_turn_feedback(task_id, turn_id, value)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn turn_feedback(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<std::collections::HashMap<Uuid, ade_core::TurnFeedback>, String> {
        service.turn_feedback(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn remove_approval_rule(
        service: State<'_, DesktopService>,
        id: Uuid,
    ) -> Result<(), String> {
        service.remove_approval_rule(id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn execute_plan(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
    ) -> Result<SendResult, String> {
        service.execute_plan(task_id, turn_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn rollback_turn(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
        revision: Option<String>,
    ) -> Result<Task, String> {
        service
            .rollback_confirmed(task_id, turn_id, mode, revision)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn rollback_preview(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
    ) -> Result<crate::RollbackPreview, String> {
        service
            .rollback_preview(task_id, turn_id, mode)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn list_files(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        query: String,
    ) -> Result<Vec<String>, String> {
        service.list_files(task_id, query).await.map_err(err)
    }

    #[tauri::command]
    pub async fn read_file(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        path: String,
    ) -> Result<String, String> {
        service.read_file(task_id, path).await.map_err(err)
    }

    #[tauri::command]
    pub async fn open_external(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        target: String,
        path: Option<String>,
        line: Option<u32>,
    ) -> Result<(), String> {
        service
            .open_external_at(task_id, target, path, line)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn git_changes(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<GitChange>, String> {
        service.git_changes(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_diff(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        path: String,
        turn_id: Option<Uuid>,
    ) -> Result<String, String> {
        service.git_diff(task_id, path, turn_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_review_files(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        scope: crate::GitReviewScope,
    ) -> Result<Vec<ade_core::FileChange>, String> {
        service.git_review_files(task_id, scope).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_review_diff(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        scope: crate::GitReviewScope,
        path: String,
        ignore_whitespace: bool,
    ) -> Result<String, String> {
        service
            .git_review_diff(task_id, scope, path, ignore_whitespace)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn git_file_action(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        path: String,
        expected_preview: String,
        action: crate::GitFileAction,
    ) -> Result<Task, String> {
        service
            .git_file_action(task_id, path, expected_preview, action)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn git_refresh(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Task, String> {
        service.git_refresh(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_commit(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        paths: Vec<String>,
        message: String,
    ) -> Result<String, String> {
        service
            .git_commit(task_id, paths, message)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn git_merge_prepare(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<MergePreview, String> {
        service.git_merge_prepare(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_merge(
        service: State<'_, DesktopService>,
        plan_id: Uuid,
    ) -> Result<String, String> {
        service.git_merge(plan_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_discard(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<DiscardStatus, String> {
        service.git_discard(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_undo_discard(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<(), String> {
        service.git_undo_discard(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_history(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        limit: Option<usize>,
    ) -> Result<Vec<GitCommit>, String> {
        service.git_history(task_id, limit).await.map_err(err)
    }

    #[tauri::command]
    pub async fn terminal_open(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        cols: u16,
        rows: u16,
        shell: Option<String>,
    ) -> Result<Uuid, String> {
        service
            .terminal_open_shell(task_id, cols, rows, shell)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn terminal_write(
        service: State<'_, DesktopService>,
        terminal_id: Uuid,
        data: String,
    ) -> Result<(), String> {
        service.terminal_write(terminal_id, data).await.map_err(err)
    }

    #[tauri::command]
    pub async fn terminal_resize(
        service: State<'_, DesktopService>,
        terminal_id: Uuid,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        service
            .terminal_resize(terminal_id, cols, rows)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn terminal_close(
        service: State<'_, DesktopService>,
        terminal_id: Uuid,
    ) -> Result<(), String> {
        service.terminal_close(terminal_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_worktree_base(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        base: Option<String>,
    ) -> Result<Option<String>, String> {
        service.git_worktree_base(task_id, base).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_refs(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<GitBranchRef>, String> {
        service.git_refs(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_switch_branch(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        name: String,
        create: bool,
        base: Option<String>,
    ) -> Result<String, String> {
        service
            .git_switch_branch(task_id, name, create, base)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn git_fetch(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        remote: Option<String>,
    ) -> Result<String, String> {
        service.git_fetch(task_id, remote).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_pull(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<String, String> {
        service.git_pull(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_push(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        set_upstream: bool,
    ) -> Result<String, String> {
        service.git_push(task_id, set_upstream).await.map_err(err)
    }

    #[tauri::command]
    pub async fn git_restore_worktree(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<String, String> {
        service.git_restore_worktree(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn project_scripts(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<ProjectScriptInfo>, String> {
        service.project_scripts(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn global_search(
        service: State<'_, DesktopService>,
        query: String,
        workspace_id: Option<Uuid>,
        include_settled: Option<bool>,
        limit: Option<usize>,
    ) -> Result<Vec<SearchHit>, String> {
        service
            .global_search(
                query,
                workspace_id,
                include_settled.unwrap_or(false),
                limit.unwrap_or(40),
            )
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn gh_list_prs(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        state: Option<String>,
        limit: Option<usize>,
    ) -> Result<Vec<PullRequestSummary>, String> {
        service
            .gh_list_prs(
                task_id,
                state.unwrap_or_else(|| "open".into()),
                limit.unwrap_or(30),
            )
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn gh_pr_detail(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        number: u32,
    ) -> Result<PullRequestDetail, String> {
        service.gh_pr_detail(task_id, number).await.map_err(err)
    }

    #[tauri::command]
    pub async fn gh_pr_diff(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        number: u32,
    ) -> Result<String, String> {
        service.gh_pr_diff(task_id, number).await.map_err(err)
    }

    #[tauri::command]
    pub async fn gh_create_pr(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        title: String,
        body: String,
        base: Option<String>,
        draft: Option<bool>,
    ) -> Result<String, String> {
        service
            .gh_create_pr(task_id, title, body, base, draft.unwrap_or(false))
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn gh_pr_comment(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        number: u32,
        body: String,
    ) -> Result<(), String> {
        service
            .gh_pr_comment(task_id, number, body)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn list_dir_entries(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        rel_dir: String,
    ) -> Result<Vec<FileEntry>, String> {
        service
            .list_dir_entries(task_id, rel_dir)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn search_file_contents(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        query: String,
        limit: Option<usize>,
    ) -> Result<Vec<ContentMatch>, String> {
        service
            .search_file_contents(task_id, query, limit.unwrap_or(80))
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn read_file_range(
        service: State<'_, DesktopService>,
        task_id: Uuid,
        path: String,
        start_line: usize,
        line_count: usize,
    ) -> Result<FileRange, String> {
        service
            .read_file_range(task_id, path, start_line, line_count)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub fn terminal_shells() -> Vec<String> {
        ade_core::runtime::available_shells()
    }

    #[tauri::command]
    pub async fn terminal_history(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<String, String> {
        service.terminal_history(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn mcp_servers(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<McpServerInfo>, String> {
        service.mcp_servers(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn list_skills(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<SkillInfo>, String> {
        service.list_skills(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn slash_commands(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<SlashCommandInfo>, String> {
        service.slash_commands(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn workspace_config(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
    ) -> Result<crate::WorkspaceConfig, String> {
        service.workspace_config(workspace_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn save_workspace_config(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
        input: crate::WorkspaceConfigInput,
    ) -> Result<crate::WorkspaceConfig, String> {
        service
            .save_workspace_config(workspace_id, input)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn resolved_workspace_defaults(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
        task_id: Option<Uuid>,
    ) -> Result<crate::ResolvedWorkspaceDefaults, String> {
        service
            .resolved_workspace_defaults(workspace_id, task_id)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn detect_dev_servers(
        service: State<'_, DesktopService>,
        task_id: Uuid,
    ) -> Result<Vec<crate::DevServerInfo>, String> {
        service.detect_dev_servers(task_id).await.map_err(err)
    }

    #[tauri::command]
    pub async fn scan_external_sessions(
        service: State<'_, DesktopService>,
        workspace_id: Option<Uuid>,
        limit: Option<usize>,
    ) -> Result<Vec<crate::ExternalSessionSummary>, String> {
        service
            .scan_external_sessions(workspace_id, limit.unwrap_or(60))
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn preview_external_session(
        service: State<'_, DesktopService>,
        path: String,
    ) -> Result<crate::ExternalSessionDetail, String> {
        service.preview_external_session(path).await.map_err(err)
    }

    #[tauri::command]
    pub async fn import_external_session(
        service: State<'_, DesktopService>,
        workspace_id: Uuid,
        path: String,
        profile_id: Uuid,
        model: String,
    ) -> Result<Task, String> {
        service
            .import_external_session(workspace_id, path, profile_id, model)
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn provider_diagnostics(
        service: State<'_, DesktopService>,
    ) -> Result<Vec<crate::ProviderDiagnostic>, String> {
        service.provider_diagnostics().await.map_err(err)
    }

    #[tauri::command]
    pub async fn host_diagnostics(
        service: State<'_, DesktopService>,
    ) -> Result<crate::HostDiagnostics, String> {
        service.host_diagnostics().await.map_err(err)
    }

    #[tauri::command]
    pub async fn storage_report(
        service: State<'_, DesktopService>,
    ) -> Result<crate::StorageReport, String> {
        service.storage_report().await.map_err(err)
    }

    #[tauri::command]
    pub async fn cleanup_storage(
        service: State<'_, DesktopService>,
        options: crate::CleanupOptions,
    ) -> Result<crate::CleanupResult, String> {
        service.cleanup_storage(options).await.map_err(err)
    }

    #[tauri::command]
    pub async fn vacuum_database(
        service: State<'_, DesktopService>,
    ) -> Result<crate::DatabaseMaintenanceResult, String> {
        service.vacuum_database().await.map_err(err)
    }

    #[tauri::command]
    pub async fn check_updates(
        app: AppHandle,
        service: State<'_, DesktopService>,
    ) -> Result<crate::UpdateCheckReport, String> {
        service
            .check_updates(app.package_info().version.to_string())
            .await
            .map_err(err)
    }

    #[tauri::command]
    pub async fn export_diagnostics_report(
        app: AppHandle,
        service: State<'_, DesktopService>,
    ) -> Result<crate::DiagnosticsExport, String> {
        service
            .export_diagnostics_report(app.package_info().version.to_string())
            .await
            .map_err(err)
    }
}

pub fn emit_delta(app: &AppHandle, delta: &CoreEvent) -> tauri::Result<()> {
    app.emit_to("main", EVENT_NAME, delta)
}

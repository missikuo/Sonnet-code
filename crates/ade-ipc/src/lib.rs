mod contracts;
mod service;

use ade_core::CoreEvent;
pub use contracts::*;
use serde::Serialize;
pub use service::accounts;
pub use service::{default_data_dir, DesktopService};
use tauri::{AppHandle, Emitter};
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
        err, DesktopService, DesktopSnapshot, DiscardStatus, GitChange, GitCommit, MergePreview,
        Preferences, RuntimeInfo, SendResult, TaskEdit, WorkspaceEdit,
    };
    use ade_core::{
        ApprovalDecision, ApprovalRule, LimitWindow, Provider, ProviderProfile, SendInput, Task,
        TaskKind, UsageSample, Workspace,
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
    ) -> Result<(), String> {
        service.open_external(task_id, target).await.map_err(err)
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
    ) -> Result<Uuid, String> {
        service
            .terminal_open(task_id, cols, rows)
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
}

pub fn emit_delta(app: &AppHandle, delta: &CoreEvent) -> tauri::Result<()> {
    app.emit_to("main", EVENT_NAME, delta)
}

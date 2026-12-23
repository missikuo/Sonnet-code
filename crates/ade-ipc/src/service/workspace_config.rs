//! 工作区配置与扩展：项目脚本、MCP/Skills/斜杠命令、dev server 探测、外部会话导入。

use super::*;

impl DesktopService {
    pub async fn project_scripts(&self, task_id: Uuid) -> Result<Vec<crate::ProjectScriptInfo>> {
        let (_, _, root) = self.task_root(task_id).await?;
        Ok(tokio::task::spawn_blocking(move || crate::scripts::detect_scripts(&root)).await?)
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

    pub async fn workspace_config(
        &self,
        workspace_id: Uuid,
    ) -> Result<crate::project_config::WorkspaceConfig> {
        let ws = self.inner.store.workspace_info(workspace_id).await?;
        let key = crate::project_config::settings_key(workspace_id);
        let stored: Option<crate::project_config::StoredWorkspaceConfig> = self
            .inner
            .store
            .setting(&key)
            .await?
            .and_then(|v| serde_json::from_value(v).ok());
        let mut summary = stored.unwrap_or_default().public_summary(workspace_id);
        summary.detected_base_branch = detect_base_branch(ws.path).await;
        Ok(summary)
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
        let mut summary = updated.public_summary(workspace_id);
        let path = self.inner.store.workspace_info(workspace_id).await?.path;
        summary.detected_base_branch = detect_base_branch(path).await;
        Ok(summary)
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

    pub(super) async fn imported_sessions_map(&self) -> Result<HashMap<String, Uuid>> {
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
        let profile = self.inner.store.profile(profile_id).await?;
        // 导入读取完整会话（含推理），不受预览条数上限影响。
        let profiles = self.inner.store.profiles().await?;
        let imported_now = self.imported_sessions_map().await?;
        let detail = tokio::task::spawn_blocking(move || {
            crate::imports::load_external_session(Path::new(&path), &profiles, &imported_now)
        })
        .await??;
        ensure!(
            profile.provider == detail.summary.provider,
            "所选账号的提供方与会话来源不一致，请换一个同提供方的账号"
        );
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
}

/// 仓库默认分支；不是 Git 仓库或探测失败时返回 None（只用于展示）。
async fn detect_base_branch(path: std::path::PathBuf) -> Option<String> {
    tokio::task::spawn_blocking(move || ade_core::git::default_branch(&path).ok())
        .await
        .ok()
        .flatten()
}

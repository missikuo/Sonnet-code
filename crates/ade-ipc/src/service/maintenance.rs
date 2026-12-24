//! 诊断与维护：提供方/主机诊断、存储报告与清理、VACUUM、更新检查、诊断导出。

use super::*;

impl DesktopService {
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

        // 已移除的项目也要算进引用：它的快照可能和仍登记的项目在同一个仓库里，
        // 不算进去就会被当成孤立快照清掉。只是不再单独列出、也不清理它的目录。
        let all = self.inner.store.workspaces_with_removed().await?;
        let mut referenced_refs = self.inner.store.referenced_snapshots().await?;
        let mut task_count = 0usize;
        let mut live_task_count = 0usize;
        let mut closed_task_count = 0usize;
        for (ws, _) in &all {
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
        let ws_meta: Vec<(Uuid, String, PathBuf)> = all
            .into_iter()
            .filter(|(_, removed)| !removed)
            .map(|(w, _)| (w.id, w.name, w.path))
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
            update_channel: "github-releases".into(),
            checked_at: Utc::now(),
            note: "应用更新来自 GitHub Release，在「设置 → 关于」检查；这里只检测本机 CLI 版本与安装来源，不会修改系统共享 CLI。"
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

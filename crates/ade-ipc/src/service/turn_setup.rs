//! run_turn 开跑前的准备：选定运行目录、记录本轮开始前的转折点。

use super::*;

impl DesktopService {
    /// 决定这一轮在哪个目录运行：
    /// 旁聊沿用父任务的目录；独立工作树已有则校验、没有则创建；
    /// 否则在项目主目录运行（排队分支先准备好）。
    pub(super) async fn prepare_turn_cwd(&self, task: &Task, ws: &Workspace) -> Result<PathBuf> {
        let task_id = task.id;
        let cwd = if task.kind == TaskKind::Side {
            self.resolve_task_root(task_id, false).await?.2
        } else if task.dir == TaskDir::Tree {
            let existing = self.inner.worktrees.lock().await.get(&task_id).cloned();
            let project = ws.path.clone();
            if let Some(wt) = existing {
                tokio::task::spawn_blocking(move || verify_worktree_path(&project, &wt)).await??
            } else {
                let base = self.git_worktree_base(task_id, None).await?;
                let created = tokio::task::spawn_blocking(move || {
                    match base {
                        Some(base) => {
                            git::create_worktree_from(&project, &task_id.to_string(), &base)
                        }
                        None => git::create_worktree(&project, &task_id.to_string(), false),
                    }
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
        Ok(strip_verbatim(cwd))
    }

    /// 记录本轮开始前的转折点（供回滚和本轮 diff 使用）。
    /// 不是 git 仓库或快照失败时降级为 `None`，失败会在轮次里留下提示，不阻塞运行。
    /// 若当前分支与任务记录不一致，顺带更新任务分支并通知前端。
    pub(super) async fn capture_turn_checkpoint(
        &self,
        task: &mut Task,
        turn_id: Uuid,
        ws_id: Uuid,
        cwd: &Path,
    ) -> Result<Option<git::Checkpoint>> {
        let task_id = task.id;
        let prior_snapshot = task.turns.last().and_then(|t| t.snapshot_ref.clone());
        let cp_cwd = cwd.to_path_buf();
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
        Ok(before)
    }
}

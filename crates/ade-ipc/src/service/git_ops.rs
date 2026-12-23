//! Git 操作：变更、审阅 diff、提交、合并、丢弃与撤销、分支、fetch/pull/push。

use super::*;

impl DesktopService {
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

    pub async fn git_diff(
        &self,
        task_id: Uuid,
        path: String,
        turn_id: Option<Uuid>,
    ) -> Result<String> {
        if let Some(turn_id) = turn_id {
            let task = self.inner.store.task(task_id).await?;
            let turn = task
                .turns
                .iter()
                .find(|turn| turn.id == turn_id)
                .context("轮次已不存在")?;
            let file = turn
                .changed_files
                .iter()
                .find(|file| normalize_rel_str(&file.path) == path)
                .context("文件不在本轮变更列表")?;
            if let (Some(from), Some(to)) = (&turn.snapshot_ref, &turn.end_snapshot_ref) {
                let before = from.clone();
                let after = to.clone();
                let ws_id = self.inner.store.workspace_id(task_id).await?;
                let root = self.inner.store.workspace(ws_id).await?.path;
                return tokio::task::spawn_blocking(move || {
                    let from = git::load_checkpoint(&root, &before)?;
                    let to = git::load_checkpoint(&root, &after)?;
                    git::checkpoint_diff(&root, &from, &to, &path)
                })
                .await?;
            }
            return Ok(file.hunks.join("\n"));
        }
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::diff(&root, &path)).await?
    }

    pub(super) async fn git_review_range(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
    ) -> Result<(PathBuf, String, String)> {
        let task = self.inner.store.task(task_id).await?;
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let root = self.inner.store.workspace_info(ws_id).await?.path;
        let turn_checkpoint = |id: &Uuid, end: bool| {
            task.turns
                .iter()
                .find(|turn| &turn.id == id)
                .and_then(|turn| {
                    if end {
                        turn.end_snapshot_ref.as_ref()
                    } else {
                        turn.snapshot_ref.as_ref()
                    }
                })
                .cloned()
                .context("找不到该轮转折点")
        };
        let (from, to) = match scope {
            GitReviewScope::Turn { turn_id } => (
                turn_checkpoint(&turn_id, false)?,
                turn_checkpoint(&turn_id, true)?,
            ),
            GitReviewScope::Session => {
                let start = task
                    .turns
                    .iter()
                    .find_map(|turn| turn.snapshot_ref.clone())
                    .context("没有起始转折点")?;
                let end = task
                    .turns
                    .iter()
                    .rev()
                    .find_map(|turn| turn.end_snapshot_ref.clone())
                    .context("没有已结束的转折点")?;
                (start, end)
            }
            GitReviewScope::Checkpoints { from_turn, to_turn } => (
                turn_checkpoint(&from_turn, false)?,
                turn_checkpoint(&to_turn, false)?,
            ),
            GitReviewScope::Commit { commit } => {
                return tokio::task::spawn_blocking(move || {
                    let (from, to) = git::commit_range(&root, &commit)?;
                    Ok((root, from, to))
                })
                .await?
            }
            GitReviewScope::Working => bail!("当前工作区没有历史范围"),
        };
        tokio::task::spawn_blocking(move || {
            let from = git::load_checkpoint(&root, &from)?;
            let to = git::load_checkpoint(&root, &to)?;
            Ok((root, from.files_tree, to.files_tree))
        })
        .await?
    }

    pub async fn git_review_files(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
    ) -> Result<Vec<FileChange>> {
        if matches!(&scope, GitReviewScope::Working) {
            return Ok(self.git_refresh(task_id).await?.files);
        }
        if let GitReviewScope::Turn { turn_id } = &scope {
            let task = self.inner.store.task(task_id).await?;
            let turn = task
                .turns
                .into_iter()
                .find(|turn| turn.id == *turn_id)
                .context("轮次已不存在")?;
            if turn.snapshot_ref.is_none() || turn.end_snapshot_ref.is_none() {
                return Ok(turn.changed_files);
            }
        }
        let (root, from, to) = self.git_review_range(task_id, scope).await?;
        tokio::task::spawn_blocking(move || {
            git::range_changes(&root, &from, &to)?
                .into_iter()
                .map(|change| {
                    let patch = git::range_diff(&root, &from, &to, &change, false)?;
                    Ok(summarize_change(change, patch))
                })
                .collect()
        })
        .await?
    }

    pub async fn git_review_diff(
        &self,
        task_id: Uuid,
        scope: GitReviewScope,
        path: String,
        ignore_whitespace: bool,
    ) -> Result<String> {
        match &scope {
            GitReviewScope::Working => {
                let (_, _, root) = self.task_root(task_id).await?;
                return tokio::task::spawn_blocking(move || {
                    git::diff_with_whitespace(&root, &path, ignore_whitespace)
                })
                .await?;
            }
            GitReviewScope::Turn { turn_id } if !ignore_whitespace => {
                return self.git_diff(task_id, path, Some(*turn_id)).await
            }
            _ => {}
        }
        let (root, from, to) = self.git_review_range(task_id, scope).await?;
        tokio::task::spawn_blocking(move || {
            let change = git::range_changes(&root, &from, &to)?
                .into_iter()
                .find(|change| change.path == path)
                .context("文件不在该比较范围内")?;
            git::range_diff(&root, &from, &to, &change, ignore_whitespace)
        })
        .await?
    }

    pub async fn git_refresh(&self, task_id: Uuid) -> Result<Task> {
        let _guard = self.inner.git_mutations.lock().await;
        self.refresh_git_files(task_id).await
    }

    pub(super) async fn refresh_git_files(&self, task_id: Uuid) -> Result<Task> {
        let (ws, _, root) = self.task_root(task_id).await?;
        let mut files = tokio::task::spawn_blocking(move || collect_file_changes(&root)).await??;
        let task = self
            .inner
            .store
            .update_task(task_id, |task| {
                retain_review(&mut files, &task.files);
                task.files = files;
                Ok(())
            })
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        Ok(task)
    }

    pub async fn git_file_action(
        &self,
        task_id: Uuid,
        path: String,
        expected_preview: String,
        action: GitFileAction,
    ) -> Result<Task> {
        let _guard = self.inner.git_mutations.lock().await;
        let (_, task, root) = self.task_root(task_id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "会话运行中或已归档"
        );
        if task.dir == TaskDir::Current {
            self.ensure_idle_project(task_id).await?;
        }
        tokio::task::spawn_blocking(move || -> Result<()> {
            let repository = git::discover(&root)?;
            let change = git::changes(&root)?
                .into_iter()
                .find(|change| change.path == path)
                .context("文件已不在变更列表")?;
            let patch = git::worktree_diff(&root, repository.head.as_deref(), &change)?;
            ensure!(
                truncate_diff(patch.clone()) == expected_preview,
                "文件差异已变化，请刷新后重试"
            );
            match action {
                GitFileAction::Stage => git::stage_file(&root, &change, true),
                GitFileAction::Unstage => git::stage_file(&root, &change, false),
                GitFileAction::Restore => git::restore_file(&root, &change),
                GitFileAction::StageHunk { header } => {
                    git::apply_worktree_hunk(&root, &change, &patch, &header, true)
                }
                GitFileAction::RestoreHunk { header } => {
                    git::apply_worktree_hunk(&root, &change, &patch, &header, false)
                }
            }
        })
        .await??;
        self.refresh_git_files(task_id).await
    }

    pub async fn git_commit(
        &self,
        task_id: Uuid,
        paths: Vec<String>,
        message: String,
    ) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (ws, _, root) = self.task_root(task_id).await?;
        let commit_root = root.clone();
        let committed_paths = paths.clone();
        let commit_msg = message.clone();
        let (sha, remaining_files) = tokio::task::spawn_blocking(move || {
            let sha = git::commit_selected(&commit_root, &paths, &message)?;
            let remaining =
                collect_file_changes(&commit_root).context("提交已完成，刷新 Git 失败")?;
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
                let mut remaining_files = remaining_files;
                retain_review(&mut remaining_files, &t.files);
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
        if self.inner.app.is_some() {
            let service = self.clone();
            let ws_id = ws.id;
            tokio::spawn(async move {
                let _ = service.trigger_commit_automations(ws_id).await;
            });
        }
        Ok(sha)
    }

    pub async fn git_merge_prepare(&self, task_id: Uuid) -> Result<MergePreview> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        self.ensure_idle_project(task_id).await?;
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
        let mut merges = self.inner.merges.lock().await;
        merges.retain(|_, (id, _)| *id != task_id);
        merges.insert(plan_id, (task_id, plan));
        Ok(preview)
    }

    pub async fn git_merge(&self, plan_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (task_id, plan) = self
            .inner
            .merges
            .lock()
            .await
            .remove(&plan_id)
            .context("合并预览已失效，请重新准备")?;
        self.ensure_idle_worktree(task_id).await?;
        self.ensure_idle_project(task_id).await?;
        self.inner.discards.lock().await.remove(&task_id);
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
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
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
            let _guard = service.inner.git_mutations.lock().await;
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
            if service.ensure_idle_worktree(task_id).await.is_err() {
                return;
            }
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
        let _guard = self.inner.git_mutations.lock().await;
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

    pub(super) async fn ensure_idle_worktree(&self, task_id: Uuid) -> Result<()> {
        let task = self.inner.store.task_window(task_id, 0).await?;
        ensure!(
            task.dir == TaskDir::Tree && !task.state.is_live() && task.state != TaskState::Closed,
            "仅可处理未运行且未归档的独立工作树"
        );
        Ok(())
    }

    pub(super) async fn ensure_idle_project(&self, task_id: Uuid) -> Result<()> {
        let workspace = self.inner.store.workspace_id(task_id).await?;
        ensure!(
            !self.inner.store.current_directory_busy(workspace).await?,
            "项目目录还有会话正在运行"
        );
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

    pub async fn git_worktree_base(
        &self,
        task_id: Uuid,
        base: Option<String>,
    ) -> Result<Option<String>> {
        let key = format!("worktree_base:{task_id}");
        let workspace = self.inner.store.workspace_id(task_id).await?;
        if let Some(name) = base {
            let _guard = self.inner.git_mutations.lock().await;
            let task = self.inner.store.task_window(task_id, 1).await?;
            ensure!(
                task.state == TaskState::Draft
                    && task.turns.is_empty()
                    && task.kind != TaskKind::Side
                    && !self.inner.worktrees.lock().await.contains_key(&task_id),
                "此会话已绑定工作目录"
            );
            if !name.is_empty() {
                ensure!(
                    self.git_refs(task_id).await?.iter().any(|r| {
                        let ns = if r.remote { "remotes" } else { "heads" };
                        name == format!("refs/{ns}/{}", r.name)
                    }),
                    "基准分支不存在"
                );
            }
            self.inner
                .store
                .save_setting(&key, &serde_json::json!(name))
                .await?;
        }
        if let Some(value) = self.inner.store.setting(&key).await? {
            return Ok(value
                .as_str()
                .filter(|name| !name.is_empty())
                .map(str::to_owned));
        }
        Ok(self.workspace_config(workspace).await?.default_base_branch)
    }

    pub async fn git_refs(&self, task_id: Uuid) -> Result<Vec<GitBranchRef>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || {
            Ok(git::list_refs(&root)?
                .into_iter()
                .map(|r| GitBranchRef {
                    name: r.name,
                    remote: r.remote,
                    current: r.current,
                    upstream: r.upstream,
                    ahead: r.ahead,
                    behind: r.behind,
                    last_commit: r.last_commit,
                })
                .collect())
        })
        .await?
    }

    pub async fn git_switch_branch(
        &self,
        task_id: Uuid,
        name: String,
        create: bool,
        base: Option<String>,
    ) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (ws, task, root) = self.task_root(task_id).await?;
        ensure!(
            task.dir == TaskDir::Current
                && task.kind == TaskKind::Root
                && !task.state.is_live()
                && task.state != TaskState::Closed,
            "仅空闲的本地会话可切换分支，独立工作树请新建会话"
        );
        self.ensure_idle_project(task_id).await?;
        let branch = tokio::task::spawn_blocking(move || {
            git::switch_branch(&root, &name, create, base.as_deref())
        })
        .await??;
        self.inner
            .store
            .update_task(task_id, |t| {
                t.branch = branch.clone();
                Ok(())
            })
            .await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws.id,
            task_id,
        });
        Ok(branch)
    }

    pub async fn git_fetch(&self, task_id: Uuid, remote: Option<String>) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::fetch_remote(&root, remote.as_deref())).await?
    }

    pub async fn git_pull(&self, task_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        self.ensure_idle_worktree(task_id).await?;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::pull_branch(&root)).await?
    }

    pub async fn git_push(&self, task_id: Uuid, set_upstream: bool) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || git::push_branch(&root, set_upstream)).await?
    }

    pub async fn git_restore_worktree(&self, task_id: Uuid) -> Result<String> {
        let _guard = self.inner.git_mutations.lock().await;
        let (ws, task, _) = self.resolve_task_root(task_id, false).await?;
        ensure!(task.dir == TaskDir::Tree, "当前会话未使用独立工作树");
        let project = ws.path.clone();
        let branch = task.branch.clone();
        let restored =
            tokio::task::spawn_blocking(move || git::restore_worktree(&project, &branch)).await??;
        let path = restored.path.display().to_string();
        self.inner.worktrees.lock().await.insert(task_id, restored);
        self.persist_worktrees().await?;
        Ok(path)
    }
}

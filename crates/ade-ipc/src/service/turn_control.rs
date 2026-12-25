//! 运行中轮次的控制：停止、审批、用户输入、计划执行与转折点回滚。

use super::*;

impl DesktopService {
    pub async fn stop_turn(&self, task_id: Uuid, turn_id: Uuid) -> Result<()> {
        // Keep the process registration and the pre-launch stop mutually exclusive.
        let running = self.inner.turns.lock().await;
        if let Some(turn) = running.get(&task_id).filter(|t| t.turn_id == turn_id) {
            turn.control
                .send(TurnControl::Stop)
                .map_err(|_| anyhow!("运行轮次已结束"))?;
            return Ok(());
        }
        let unread = self.is_unread(task_id).await;
        let transition = self
            .inner
            .store
            .finish(task_id, turn_id, Finish::Stopped, unread)
            .await?;
        drop(running);
        self.publish_stopped_turn(transition).await;
        Ok(())
    }

    pub async fn cancel_waiting_turn(&self, task_id: Uuid, turn_id: Uuid) -> Result<()> {
        let unread = self.is_unread(task_id).await;
        let transition = self
            .inner
            .store
            .cancel_waiting_turn(task_id, turn_id, unread)
            .await?;
        self.publish_stopped_turn(transition).await;
        Ok(())
    }

    async fn publish_stopped_turn(&self, transition: ade_core::sessions::Transition) {
        let task_id = transition.task.id;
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
    }

    pub(super) fn emit_request_state(&self, workspace_id: Uuid, task_id: Uuid, state: TaskState) {
        self.emit_delta(CoreEvent::StateChanged { task_id, state });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
            task_id,
        });
    }

    pub async fn approval_rules(&self) -> Result<Vec<ApprovalRule>> {
        self.inner.store.approval_rules().await
    }

    pub async fn set_turn_feedback(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        value: Option<ade_core::TurnFeedback>,
    ) -> Result<()> {
        self.inner
            .store
            .set_turn_feedback(task_id, turn_id, value)
            .await
    }

    pub async fn turn_feedback(
        &self,
        task_id: Uuid,
    ) -> Result<HashMap<Uuid, ade_core::TurnFeedback>> {
        Ok(self
            .inner
            .store
            .turn_feedback(task_id)
            .await?
            .into_iter()
            .collect())
    }

    pub async fn remove_approval_rule(&self, id: Uuid) -> Result<()> {
        self.inner.store.remove_approval_rule(id).await
    }

    pub async fn execute_plan(&self, task_id: Uuid, turn_id: Uuid) -> Result<SendResult> {
        let _execution = self.inner.git_mutations.lock().await;
        let task = self.task_window(task_id, 1).await?;
        let turn = task
            .turns
            .last()
            .filter(|turn| {
                turn.id == turn_id && turn.state == TaskState::Done && task.state == TaskState::Done
            })
            .context("计划已失效或已有后续轮次")?;
        let plan = turn
            .proposed_plan
            .as_deref()
            .context("该轮次没有可执行的计划")?;
        ensure!(task.kind != TaskKind::Side, "请在主会话执行计划");
        ensure_task_profile(&task, turn.profile_id)?;
        self.account_profile(turn.profile_id).await?;
        let outcome = self
            .inner
            .store
            .send(SendInput {
                task_id,
                prompt: format!("请按已批准的计划实施。遇到需要确认的决定时先询问。\n\n{plan}"),
                refs: Vec::new(),
                profile_id: turn.profile_id,
                model: turn.model.clone(),
                effort: turn.effort.clone(),
                mode: ApprovalMode::Ask,
                dir: task.dir,
                conflict: None,
            })
            .await?;
        self.publish_send_outcome(task_id, outcome).await
    }

    pub async fn answer_user_input(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        answers: Option<BTreeMap<String, Vec<String>>>,
    ) -> Result<()> {
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|turn| turn.turn_id == turn_id)
            .map(|turn| turn.control.clone())
            .context("追问所对应的轮次已结束")?;
        let (reply, result) = oneshot::channel();
        tx.send(TurnControl::Approve {
            request_id,
            answer: RequestAnswer::Input(answers),
            reply,
        })
        .map_err(|_| anyhow!("追问所对应的轮次已结束"))?;
        result.await.context("追问所对应的轮次已结束")?
    }

    pub async fn decide_approval(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        request_id: String,
        decision: ApprovalDecision,
    ) -> Result<()> {
        let tx = self
            .inner
            .turns
            .lock()
            .await
            .get(&task_id)
            .filter(|t| t.turn_id == turn_id)
            .map(|t| t.control.clone());
        if let Some(tx) = tx {
            let (reply_tx, reply_rx) = oneshot::channel();
            tx.send(TurnControl::Approve {
                request_id,
                answer: RequestAnswer::Approval(decision),
                reply: reply_tx,
            })
            .map_err(|_| anyhow!("运行轮次已结束，无法处理审批"))?;
            return reply_rx
                .await
                .map_err(|_| anyhow!("运行轮次已结束，无法确认审批结果"))?;
        }
        ensure!(
            decision == ApprovalDecision::Deny,
            "运行进程已不在活跃状态，无法继续执行，请拒绝或重新发送"
        );
        let transition = self
            .inner
            .store
            .approve(task_id, turn_id, &request_id, decision)
            .await?;
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: transition.task.state,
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

    pub async fn rollback_preview(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
    ) -> Result<RollbackPreview> {
        let mode = mode.as_deref().unwrap_or("files");
        ensure!(
            matches!(mode, "files" | "conversation" | "fork"),
            "无效的回滚方式"
        );
        let task = self.inner.store.task(task_id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "当前会话无法回滚"
        );
        let index = task
            .turns
            .iter()
            .position(|turn| turn.id == turn_id)
            .context("找不到转折点")?;
        let mut preview = RollbackPreview {
            rounds: task.turns.len() - index,
            commits: 0,
            files: Vec::new(),
            branch: None,
            revision: task.turns.last().unwrap().id.to_string(),
        };
        if mode == "conversation" {
            return Ok(preview);
        }
        let reference = task.turns[index]
            .snapshot_ref
            .clone()
            .context("找不到文件转折点")?;
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            let target = git::load_checkpoint(&root, &reference)?;
            let state = git::inspect_workspace(&root)?;
            let mut files: Vec<_> =
                git::range_changes(&root, &state.files_tree, &target.files_tree)?
                    .into_iter()
                    .map(|change| change.path)
                    .collect();
            files.extend(
                git::range_changes(&root, &state.index_tree, &target.index_tree)?
                    .into_iter()
                    .map(|change| change.path),
            );
            files.sort();
            files.dedup();
            if let (Some(from), Some(to)) = (
                target.repository.head.as_deref(),
                state.repository.head.as_deref(),
            ) {
                preview.commits = git::commits_since(&root, from, to)?;
            }
            preview.files = files;
            preview.revision = serde_json::to_string(&(&preview.revision, &state))?;
            preview.branch = state.repository.branch;
            Ok(preview)
        })
        .await?
    }

    pub async fn rollback_turn(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
    ) -> Result<Task> {
        self.rollback_confirmed(task_id, turn_id, mode, None).await
    }

    pub async fn rollback_confirmed(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        mode: Option<String>,
        revision: Option<String>,
    ) -> Result<Task> {
        let mode = mode.as_deref().unwrap_or("files");
        ensure!(
            matches!(mode, "files" | "conversation" | "fork"),
            "无效的回滚方式"
        );
        let _guard = self.inner.git_mutations.lock().await;
        if let Some(revision) = revision {
            let current = self
                .rollback_preview(task_id, turn_id, Some(mode.into()))
                .await?;
            ensure!(
                current.revision == revision,
                "工作区或对话已变化，请重新预览回滚"
            );
        }
        let ws_id = self.inner.store.workspace_id(task_id).await?;
        let updated = if mode == "conversation" {
            self.inner
                .store
                .prepare_rollback(task_id, turn_id, false, None)
                .await?
                .commit()
                .await?
        } else {
            let (ws, _, root) = self.task_root(task_id).await?;
            let task = self.inner.store.task(task_id).await?;
            let snapshot_ref = task
                .turns
                .iter()
                .find(|turn| turn.id == turn_id)
                .and_then(|turn| turn.snapshot_ref.clone())
                .context("找不到文件转折点")?;
            if mode == "fork" {
                let id = Uuid::new_v4();
                let mut trees = self.inner.worktrees.lock().await;
                let mut pending = self
                    .inner
                    .store
                    .prepare_rollback(task_id, turn_id, true, Some(id))
                    .await?;
                let tree = tokio::task::spawn_blocking(move || {
                    let checkpoint = git::load_checkpoint(&root, &snapshot_ref)?;
                    git::fork_worktree(&ws.path, &id.to_string(), &root, &checkpoint)
                })
                .await??;
                let mut next_trees = trees.clone();
                next_trees.insert(id, tree.clone());
                let publish = async {
                    pending
                        .set_worktrees(WORKTREES_KEY, &serde_json::to_string(&next_trees)?)
                        .await?;
                    pending.commit().await
                }
                .await;
                let updated = publish.with_context(|| {
                    format!("未能保存分叉会话，工作树保留于 {}", tree.path.display())
                })?;
                *trees = next_trees;
                updated
            } else {
                let worktree = if task.dir == TaskDir::Tree {
                    Some(self.require_worktree(task_id).await?)
                } else {
                    None
                };
                let pending = self
                    .inner
                    .store
                    .prepare_rollback(task_id, turn_id, true, None)
                    .await?;
                let restore_root = root.clone();
                let backup = tokio::task::spawn_blocking(move || {
                    let checkpoint = git::load_checkpoint(&restore_root, &snapshot_ref)?;
                    if checkpoint.repository.root != git::discover(&restore_root)?.root {
                        let tree = worktree.context("转折点属于其他工作树")?;
                        git::restore_inherited(&tree, &checkpoint)
                    } else {
                        git::restore(&restore_root, &checkpoint)
                    }
                })
                .await??;
                match pending.commit().await {
                    Ok(task) => task,
                    Err(error) => {
                        if let Err(recovery) =
                            tokio::task::spawn_blocking(move || git::restore(&root, &backup))
                                .await?
                        {
                            return Err(error.context(format!(
                                "无法保存对话回滚，恢复工作区失败: {recovery:#}"
                            )));
                        }
                        return Err(error.context("无法保存对话回滚，工作区已恢复到操作前"));
                    }
                }
            }
        };
        if mode != "fork" {
            self.inner.discards.lock().await.remove(&task_id);
        }
        self.emit_delta(CoreEvent::StateChanged {
            task_id: updated.id,
            state: updated.state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id: updated.id,
        });
        Ok(updated)
    }
}

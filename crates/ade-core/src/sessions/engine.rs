use super::*;
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SendOutcome {
    Start { task: Task },
    Queued { task: Task },
    Waiting { task: Task },
    Conflict { task: Task },
}

#[derive(Debug)]
pub enum Finish {
    Done {
        files: Vec<FileChange>,
        changed_files: Vec<FileChange>,
    },
    Stopped,
    Failed(String),
}

pub struct TurnChanges {
    pub files: Vec<FileChange>,
    pub changed_files: Vec<FileChange>,
    pub end_snapshot_ref: Option<String>,
}

pub fn retain_review(files: &mut [FileChange], previous: &[FileChange]) {
    let previous: std::collections::HashMap<_, _> =
        previous.iter().map(|file| (&file.path, file)).collect();
    for file in files {
        if let Some(old) = previous.get(&file.path) {
            file.reviewed = old.reviewed && file.hunks == old.hunks;
            file.comments.clone_from(&old.comments);
            file.selected = old.selected;
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Transition {
    pub task: Task,
    pub start: Option<Task>,
}

pub struct PendingRollback {
    tx: sqlx::Transaction<'static, sqlx::Sqlite>,
    task: Task,
}

impl PendingRollback {
    pub async fn set_worktrees(&mut self, key: &str, data: &str) -> Result<()> {
        sqlx::query("INSERT INTO session_settings(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data")
            .bind(key)
            .bind(data)
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    pub async fn commit(self) -> Result<Task> {
        self.tx.commit().await?;
        Ok(self.task)
    }
}

impl SessionStore {
    pub async fn current_directory_busy(&self, workspace: Uuid) -> Result<bool> {
        Ok(busy(&mut *self.pool.acquire().await?, workspace)
            .await?
            .is_some())
    }

    pub(super) async fn recover(db: &mut Db) -> Result<()> {
        let rows: Vec<String> = sqlx::query_scalar("SELECT data FROM session_tasks WHERE deleted=0 AND json_extract(data,'$.state') IN ('run','ask','wait')").fetch_all(&mut *db).await?;
        for data in rows {
            let mut task: Task = from_str(&data)?;
            let reason = ledger::recover_task(db, &mut task).await?;
            end(&mut task, TaskState::Paused, Some(reason))?;
            save_head(db, &mut task).await?;
        }
        Ok(())
    }

    pub async fn send(&self, input: SendInput) -> Result<SendOutcome> {
        self.send_once(input, Uuid::new_v4()).await
    }
    pub async fn send_once(&self, input: SendInput, message_id: Uuid) -> Result<SendOutcome> {
        self.send_checked(input, message_id, None).await
    }

    pub async fn compact_idle(&self, input: SendInput, last_turn: Uuid) -> Result<SendOutcome> {
        ensure!(
            input.prompt == "/compact" && input.refs.is_empty() && input.conflict.is_none(),
            "空闲压缩参数无效"
        );
        self.send_checked(input, Uuid::new_v4(), Some(last_turn))
            .await
    }

    async fn send_checked(
        &self,
        input: SendInput,
        message_id: Uuid,
        idle_turn: Option<Uuid>,
    ) -> Result<SendOutcome> {
        validate_prompt(&input.prompt, &input.refs)?;
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, input.task_id).await?;
        let profile = load_profile(&mut tx, input.profile_id).await?;
        if let Some(id) = idle_turn {
            ensure!(
                profile.provider == Provider::Codex
                    && task.kind == TaskKind::Root
                    && task.state == TaskState::Done
                    && !task.settled
                    && task.queue.is_empty()
                    && task.draft.is_empty()
                    && task.refs.is_empty()
                    && task.model.as_ref() == Some(&input.model)
                    && task.profile_id == Some(input.profile_id)
                    && task.mode == input.mode
                    && task.dir == input.dir
                    && task.effort == input.effort
                    && task.turns.last().is_some_and(|turn| turn.id == id
                        && turn.native_session_id.is_some()
                        && turn.proposed_plan.is_none()),
                "会话已变化，取消空闲压缩"
            );
        }
        let raw: Option<String> =
            sqlx::query_scalar("SELECT data FROM session_settings WHERE key=?")
                .bind(format!("account_models:{}", profile.id))
                .fetch_optional(&mut *tx)
                .await?;
        let catalog: Option<Value> = raw.as_deref().map(from_str).transpose()?;
        let discovered = catalog
            .as_ref()
            .and_then(|v| v.as_array())
            .and_then(|items| items.iter().find(|m| m["id"] == input.model));
        if let (Some(m), Some(effort)) = (discovered, &input.effort) {
            if let Some(allowed) = m["efforts"].as_array().filter(|a| !a.is_empty()) {
                ensure!(
                    allowed.iter().any(|value| value == effort),
                    "当前模型不支持所选推理力度，请重新选择"
                );
            }
        }
        ensure!(
            !input.model.trim().is_empty()
                && (profile.models.is_empty()
                    || profile.models.contains(&input.model)
                    || discovered.is_some()),
            "账号不支持所选模型"
        );
        ledger::claim(&mut tx, task.id, message_id, "send").await?;
        let message = QueuedPrompt {
            id: message_id,
            prompt: input.prompt,
            refs: input.refs,
        };
        if task.state.is_live() {
            ensure!(
                task.profile_id == Some(input.profile_id)
                    && task.model.as_ref() == Some(&input.model),
                "运行或排队期间无法切换账号或模型"
            );
            task.queue.push(message);
            task.draft.clear();
            task.refs.clear();
            save(&mut tx, &mut task).await?;
            tx.commit().await?;
            return Ok(SendOutcome::Queued { task });
        }
        let archived = task.state == TaskState::Closed;
        let old_id = task.id;
        if archived {
            task = draft();
        }
        let first = task.turns.is_empty();
        if first {
            task.dir = if task.kind == TaskKind::Subagent {
                TaskDir::Tree
            } else {
                input.dir
            };
        }
        let mut wait = false;
        if task.kind == TaskKind::Side {
            task.dir = TaskDir::Current;
            let (_, parent) = load_head(&mut tx, task.parent_id.context("旁聊缺少父会话")?).await?;
            task.branch = parent.branch;
        } else if task.dir == TaskDir::Current {
            let conflict = busy(&mut tx, ws).await?;
            match input.conflict {
                Some(ConflictChoice::Tree) => {
                    task.dir = TaskDir::Tree;
                    task.branch.clear();
                }
                Some(ConflictChoice::Wait) => {
                    wait = conflict.is_some();
                    task.branch = format!("task/queued-{}", task.id);
                }
                Some(ConflictChoice::Current) => (),
                None => {
                    if let Some(task) = conflict {
                        return Ok(SendOutcome::Conflict { task });
                    }
                }
            }
        }
        if archived {
            let (_, mut old) = load(&mut tx, old_id).await?;
            old.draft.clear();
            old.refs.clear();
            save(&mut tx, &mut old).await?;
            insert(&mut tx, ws, &task).await?;
        }
        if first && !message.prompt.trim().is_empty() {
            task.title = message.prompt.trim().chars().take(24).collect();
        }
        if task.dir == TaskDir::Tree && task.branch.is_empty() {
            task.branch = format!("sonnet/task-{}", task.id);
        }
        task.profile_id = Some(input.profile_id);
        task.model = Some(input.model);
        task.effort = input.effort;
        task.mode = if task.kind == TaskKind::Side {
            if profile.provider == Provider::Codex {
                ApprovalMode::ReadOnly
            } else {
                ApprovalMode::Ask
            }
        } else {
            input.mode
        };
        task.draft.clear();
        task.refs.clear();
        add_turn(&mut task, message, wait)?;
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(if wait {
            SendOutcome::Waiting { task }
        } else {
            SendOutcome::Start { task }
        })
    }

    pub async fn enqueue_front_for_steer(&self, input: SendInput) -> Result<Task> {
        self.interrupt_and_enqueue(input, Uuid::new_v4()).await
    }
    pub async fn interrupt_and_enqueue(&self, input: SendInput, message_id: Uuid) -> Result<Task> {
        validate_prompt(&input.prompt, &input.refs)?;
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, input.task_id).await?;
        let profile = load_profile(&mut tx, input.profile_id).await?;
        ensure!(
            !input.model.trim().is_empty()
                && (profile.models.is_empty() || profile.models.contains(&input.model)),
            "账号不支持所选模型"
        );
        ensure!(task.state == TaskState::Run, "仅运行中的会话可立即插话");
        ensure!(
            task.profile_id == Some(input.profile_id) && task.model.as_ref() == Some(&input.model),
            "运行期间不能切换账号或模型"
        );
        ledger::claim(&mut tx, task.id, message_id, "interrupt").await?;
        let message = QueuedPrompt {
            id: message_id,
            prompt: input.prompt,
            refs: input.refs,
        };
        task.queue.insert(0, message);
        task.draft.clear();
        task.refs.clear();
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(task)
    }

    pub async fn edit_queue(&self, id: Uuid, message: QueuedPrompt) -> Result<Task> {
        validate_prompt(&message.prompt, &message.refs)?;
        self.edit(id, |task| {
            let entry = task
                .queue
                .iter_mut()
                .find(|q| q.id == message.id)
                .context("排队项已失效")?;
            *entry = message;
            Ok(())
        })
        .await
    }

    pub async fn withdraw(&self, id: Uuid, message: Uuid) -> Result<QueuedPrompt> {
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        let index = task
            .queue
            .iter()
            .position(|q| q.id == message)
            .context("排队项已失效")?;
        let removed = task.queue.remove(index);
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(removed)
    }

    async fn stream(
        &self,
        id: Uuid,
        turn: Uuid,
        edit: impl FnOnce(&mut Turn) -> Result<()>,
    ) -> Result<()> {
        let mut tx = self.write().await?;
        let (_, mut task) = load_head(&mut tx, id).await?;
        check_turn(&task, turn)?;
        edit(last(&mut task)?)?;
        save_head(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn append_text(&self, id: Uuid, turn: Uuid, delta: &str) -> Result<usize> {
        let mut offset = 0;
        self.stream(id, turn, |t| {
            offset = t.reply.encode_utf16().count();
            t.reply.push_str(delta);
            Ok(())
        })
        .await?;
        Ok(offset)
    }

    /// 追加推理文本并更新推理耗时；返回追加前的 UTF-16 偏移，供前端按偏移拼接增量。
    pub async fn append_reasoning(
        &self,
        id: Uuid,
        turn: Uuid,
        delta: &str,
        reasoning_ms: u32,
    ) -> Result<usize> {
        let mut offset = 0;
        self.stream(id, turn, |t| {
            let text = t.reasoning.get_or_insert_with(String::new);
            offset = text.encode_utf16().count();
            text.push_str(delta);
            t.reasoning_ms = Some(reasoning_ms);
            Ok(())
        })
        .await?;
        Ok(offset)
    }

    pub async fn tool_call(&self, id: Uuid, turn: Uuid, call: ToolCall) -> Result<()> {
        self.stream(id, turn, |t| {
            if let Some(entry) = t.steps.iter_mut().find(|step| step.id == call.id) {
                *entry = call;
            } else {
                t.steps.push(call);
            }
            Ok(())
        })
        .await
    }

    pub async fn native_session(&self, id: Uuid, turn: Uuid, native_id: String) -> Result<()> {
        ensure!(!native_id.trim().is_empty(), "原生会话标识为空");
        self.stream(id, turn, |t| {
            t.native_session_id = Some(native_id);
            Ok(())
        })
        .await
    }

    pub async fn snapshot(&self, id: Uuid, turn: Uuid, snapshot_ref: String) -> Result<()> {
        ensure!(!snapshot_ref.trim().is_empty(), "转折点引用为空");
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        ensure!(last(&mut task)?.snapshot_ref.is_none(), "本轮已存在转折点");
        sqlx::query("INSERT INTO session_snapshots VALUES(?,?,?)")
            .bind(id)
            .bind(turn)
            .bind(to_string(&(&task.files, &task.log))?)
            .execute(&mut *tx)
            .await?;
        last(&mut task)?.snapshot_ref = Some(snapshot_ref);
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn request_approval(
        &self,
        id: Uuid,
        turn: Uuid,
        request: ApprovalRequest,
    ) -> Result<bool> {
        ensure!(!request.id.trim().is_empty(), "审批标识为空");
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        let added = sqlx::query(
            "INSERT INTO session_runtime_requests VALUES(?,?,?,?,'pending') ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(turn)
        .bind(&request.id)
        .bind(to_string(&request)?)
        .execute(&mut *tx)
        .await?;
        if added.rows_affected() == 0 {
            return Ok(false);
        }
        task.state = TaskState::Ask;
        let current = last(&mut task)?;
        current.state = TaskState::Ask;
        if current.approval.is_none() {
            current.approval = Some(request);
        } else {
            current.pending_approvals.push(request);
        }
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn proposed_plan(&self, id: Uuid, turn: Uuid, markdown: String) -> Result<()> {
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        last(&mut task)?.proposed_plan = Some(markdown);
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn resolve_request(
        &self,
        id: Uuid,
        turn: Uuid,
        request: &str,
        status: &str,
        denied: bool,
    ) -> Result<TaskState> {
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        let current = last(&mut task)?;
        if current
            .approval
            .as_ref()
            .is_some_and(|entry| entry.id == request)
        {
            current.approval = (!current.pending_approvals.is_empty())
                .then(|| current.pending_approvals.remove(0));
        } else if let Some(index) = current
            .pending_approvals
            .iter()
            .position(|entry| entry.id == request)
        {
            current.pending_approvals.remove(index);
        } else {
            anyhow::bail!("审批请求已失效");
        }
        current.denied |= denied;
        current.state = if current.approval.is_some() {
            TaskState::Ask
        } else {
            TaskState::Run
        };
        task.state = current.state;
        sqlx::query(
            "UPDATE session_runtime_requests SET status=? WHERE task=? AND turn=? AND request=?",
        )
        .bind(status)
        .bind(id)
        .bind(turn)
        .bind(request)
        .execute(&mut *tx)
        .await?;
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(task.state)
    }

    pub async fn approve(
        &self,
        id: Uuid,
        turn: Uuid,
        request: &str,
        decision: ApprovalDecision,
    ) -> Result<Transition> {
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        ensure!(
            task.state == TaskState::Ask
                && last(&mut task)?
                    .approval
                    .as_ref()
                    .is_some_and(|a| a.id == request),
            "审批请求已失效"
        );
        let denied = decision == ApprovalDecision::Deny;
        if denied {
            last(&mut task)?.denied = true;
            end(&mut task, TaskState::Stop, None)?;
        } else {
            ensure!(
                task.mode != ApprovalMode::ReadOnly || decision != ApprovalDecision::AllowSession,
                "只读模式无法切换为自动审批"
            );
            let current = last(&mut task)?;
            ensure!(
                current
                    .approval
                    .as_ref()
                    .is_some_and(|entry| entry.questions.is_none()),
                "请提交追问答案"
            );
            current.approval = (!current.pending_approvals.is_empty())
                .then(|| current.pending_approvals.remove(0));
            current.state = if current.approval.is_some() {
                TaskState::Ask
            } else {
                TaskState::Run
            };
            task.state = current.state;
        }
        sqlx::query(
            "UPDATE session_runtime_requests SET status=? WHERE task=? AND turn=? AND request=?",
        )
        .bind(if denied { "denied" } else { "allowed" })
        .bind(id)
        .bind(turn)
        .bind(request)
        .execute(&mut *tx)
        .await?;
        save(&mut tx, &mut task).await?;
        if denied {
            ledger::settle(&mut tx, turn, task.state).await?;
        }
        let start = if denied && task.dir == TaskDir::Current {
            advance(&mut tx, ws).await?
        } else {
            None
        };
        tx.commit().await?;
        Ok(Transition { task, start })
    }

    pub async fn finish(
        &self,
        id: Uuid,
        turn: Uuid,
        result: Finish,
        unread: bool,
    ) -> Result<Transition> {
        self.finish_with_steer(id, turn, result, unread, false)
            .await
    }

    pub async fn cancel_waiting_turn(
        &self,
        id: Uuid,
        turn: Uuid,
        unread: bool,
    ) -> Result<Transition> {
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, id).await?;
        let current = task.turns.last().filter(|current| current.id == turn);
        if task.state != TaskState::Wait
            || task.dir != TaskDir::Current
            || !current.is_some_and(|current| current.state == TaskState::Wait)
        {
            if current.is_some() && matches!(task.state, TaskState::Run | TaskState::Ask) {
                anyhow::bail!("该轮次已开始执行。如需中断，请使用停止按钮");
            }
            anyhow::bail!("该轮次已不在等待状态");
        }
        end(&mut task, TaskState::Stop, None)?;
        ledger::settle(&mut tx, turn, task.state).await?;
        task.unread = unread;
        save(&mut tx, &mut task).await?;
        let start = advance(&mut tx, ws).await?;
        tx.commit().await?;
        Ok(Transition { task, start })
    }

    pub async fn finish_with_steer(
        &self,
        id: Uuid,
        turn: Uuid,
        result: Finish,
        unread: bool,
        advance_on_stop: bool,
    ) -> Result<Transition> {
        self.finish_with_changes(id, turn, result, unread, advance_on_stop, None)
            .await
    }

    pub async fn finish_with_changes(
        &self,
        id: Uuid,
        turn: Uuid,
        result: Finish,
        unread: bool,
        advance_on_stop: bool,
        changes: Option<TurnChanges>,
    ) -> Result<Transition> {
        self.finish_controlled(id, turn, result, unread, advance_on_stop, changes, false)
            .await
    }
    // TODO(refactor): 参数收拢成 FinishOptions 结构体后去掉这个 allow。
    #[allow(clippy::too_many_arguments)]
    pub async fn finish_controlled(
        &self,
        id: Uuid,
        turn: Uuid,
        result: Finish,
        unread: bool,
        advance_on_stop: bool,
        changes: Option<TurnChanges>,
        hold_queue: bool,
    ) -> Result<Transition> {
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, id).await?;
        check_turn(&task, turn)?;
        match result {
            Finish::Done {
                files,
                changed_files,
            } => {
                ensure!(task.state == TaskState::Run, "请先处理审批");
                if changes.is_none() {
                    task.files = files;
                    last(&mut task)?.changed_files = changed_files;
                }
                end(&mut task, TaskState::Done, None)?;
            }
            Finish::Stopped => end(&mut task, TaskState::Stop, None)?,
            Finish::Failed(error) => end(&mut task, TaskState::Failed, Some(error))?,
        }
        if let Some(mut changes) = changes {
            retain_review(&mut changes.files, &task.files);
            task.files = changes.files;
            let turn = last(&mut task)?;
            turn.changed_files = changes.changed_files;
            turn.end_snapshot_ref = changes.end_snapshot_ref;
        }
        ledger::settle(&mut tx, turn, task.state).await?;
        task.unread = unread;
        let start = if (task.state == TaskState::Done
            || (advance_on_stop && task.state == TaskState::Stop))
            && !hold_queue
            && !task.queue.is_empty()
        {
            let next = task.queue.remove(0);
            add_turn(&mut task, next, false)?;
            save(&mut tx, &mut task).await?;
            Some(task.clone())
        } else {
            save(&mut tx, &mut task).await?;
            if task.dir == TaskDir::Current {
                advance(&mut tx, ws).await?
            } else {
                None
            }
        };
        tx.commit().await?;
        Ok(Transition { task, start })
    }

    pub async fn rollback(&self, id: Uuid, turn: Uuid) -> Result<Task> {
        self.prepare_rollback(id, turn, true, None)
            .await?
            .commit()
            .await
    }

    pub async fn prepare_rollback(
        &self,
        id: Uuid,
        turn: Uuid,
        restore_files: bool,
        fork: Option<Uuid>,
    ) -> Result<PendingRollback> {
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "当前会话无法回滚"
        );
        let index = task
            .turns
            .iter()
            .position(|t| t.id == turn && (!restore_files || t.snapshot_ref.is_some()))
            .context("找不到转折点")?;
        if restore_files {
            ensure!(
                fork.is_some() || task.dir == TaskDir::Tree || busy(&mut tx, ws).await?.is_none(),
                "项目目录还有会话正在运行"
            );
            let data: String =
                sqlx::query_scalar("SELECT data FROM session_snapshots WHERE task=? AND turn=?")
                    .bind(id)
                    .bind(turn)
                    .fetch_one(&mut *tx)
                    .await?;
            (task.files, task.log) = from_str(&data)?;
        }
        let removed = task.turns.split_off(index);
        task.context_usage = None;
        if fork.is_none() {
            sqlx::query("DELETE FROM session_turns WHERE task=?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        for turn in &mut task.turns {
            turn.native_session_id = None;
        }
        task.draft = removed[0].prompt.clone();
        task.refs = removed[0].refs.clone();
        task.queue.clear();
        if task.turns.is_empty() {
            task.state = TaskState::Draft;
            task.elapsed = 0;
            task.title = "新会话".into();
        } else {
            task.state = task.turns.last().map_or(TaskState::Draft, |t| t.state);
            task.elapsed = task.turns.last().map_or(0, |t| t.elapsed);
        }
        task.unread = false;
        task.started_at = None;
        if let Some(fork) = fork {
            task.id = fork;
            task.branch = format!("sonnet/task-{fork}");
            task.dir = TaskDir::Tree;
            task.title = format!("{} · 分叉", task.title);
            task.settled = false;
            let mut renamed = Vec::with_capacity(task.turns.len());
            for turn in &mut task.turns {
                let old_id = turn.id;
                turn.id = Uuid::new_v4();
                renamed.push((old_id, turn.id));
                if turn.snapshot_ref.is_some() {
                    sqlx::query("INSERT INTO session_snapshots(task,turn,data) SELECT ?,?,data FROM session_snapshots WHERE task=? AND turn=?")
                        .bind(fork)
                        .bind(turn.id)
                        .bind(id)
                        .bind(old_id)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            insert(&mut tx, ws, &task).await?;
            save(&mut tx, &mut task).await?;
            // 分叉保留的轮次换了新标识，评价跟着搬过去；源会话不受影响。
            for (old_id, new_id) in renamed {
                sqlx::query("INSERT INTO session_feedback(turn,task,value,updated) SELECT ?,?,value,updated FROM session_feedback WHERE task=? AND turn=?")
                    .bind(new_id)
                    .bind(fork)
                    .bind(id)
                    .bind(old_id)
                    .execute(&mut *tx)
                    .await?;
            }
            return Ok(PendingRollback { tx, task });
        }
        for t in removed {
            sqlx::query("DELETE FROM session_snapshots WHERE task=? AND turn=?")
                .bind(id)
                .bind(t.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM session_approvals WHERE task=? AND turn=?")
                .bind(id)
                .bind(t.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM session_runtime_requests WHERE task=? AND turn=?")
                .bind(id)
                .bind(t.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM session_feedback WHERE task=? AND turn=?")
                .bind(id)
                .bind(t.id)
                .execute(&mut *tx)
                .await?;
        }
        save(&mut tx, &mut task).await?;
        Ok(PendingRollback { tx, task })
    }
}

fn validate_prompt(prompt: &str, refs: &[Reference]) -> Result<()> {
    ensure!(
        !prompt.trim().is_empty() || !refs.is_empty(),
        "请先输入任务或添加引用"
    );
    Ok(())
}

fn last(task: &mut Task) -> Result<&mut Turn> {
    task.turns.last_mut().context("缺少当前轮次")
}

fn check_turn(task: &Task, turn: Uuid) -> Result<()> {
    ensure!(
        matches!(task.state, TaskState::Run | TaskState::Ask)
            && task
                .turns
                .last()
                .is_some_and(|t| t.id == turn && t.state == task.state),
        "运行轮次已失效"
    );
    Ok(())
}

fn add_turn(task: &mut Task, message: QueuedPrompt, wait: bool) -> Result<()> {
    let now = Utc::now();
    task.state = if wait {
        TaskState::Wait
    } else {
        TaskState::Run
    };
    task.started_at = (!wait).then_some(now);
    task.elapsed = 0;
    task.unread = false;
    // 沉淀只由用户手动设置；继续发消息说明会话又在进行中，移回「进行中」
    task.settled = false;
    task.turns.push(Turn {
        id: message.id,
        prompt: message.prompt,
        refs: message.refs,
        profile_id: task.profile_id.context("未选择账号")?,
        model: task.model.clone().context("未选择模型")?,
        effort: task.effort.clone(),
        time: now,
        state: task.state,
        steps: vec![],
        reasoning: None,
        reasoning_ms: None,
        reply: String::new(),
        command: None,
        planned_file: None,
        changed_files: vec![],
        elapsed: 0,
        denied: false,
        error: None,
        approval: None,
        pending_approvals: vec![],
        proposed_plan: None,
        native_session_id: None,
        snapshot_ref: None,
        end_snapshot_ref: None,
    });
    Ok(())
}

fn end(task: &mut Task, state: TaskState, error: Option<String>) -> Result<()> {
    let elapsed = task.started_at.take().map_or(0, |t| {
        (Utc::now() - t).num_seconds().clamp(0, u32::MAX as i64) as u32
    });
    task.state = state;
    task.elapsed = elapsed;
    let current = last(task)?;
    current.state = state;
    current.elapsed = elapsed;
    current.approval = None;
    current.pending_approvals.clear();
    current.error = error;
    Ok(())
}

async fn busy(db: &mut Db, ws: Uuid) -> Result<Option<Task>> {
    let data: Option<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 AND json_extract(data,'$.dir')='current' AND coalesce(json_extract(data,'$.kind'),'root')!='side' AND json_extract(data,'$.state') IN ('run','ask') ORDER BY rowid LIMIT 1").bind(ws).fetch_optional(db).await?;
    Ok(data.as_deref().map(from_str).transpose()?)
}

async fn advance(db: &mut Db, ws: Uuid) -> Result<Option<Task>> {
    if busy(db, ws).await?.is_some() {
        return Ok(None);
    }
    let data: Option<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 AND waiting IS NOT NULL ORDER BY waiting LIMIT 1").bind(ws).fetch_optional(&mut *db).await?;
    let Some(data) = data else { return Ok(None) };
    let mut task: Task = from_str(&data)?;
    ledger::hydrate(db, &mut task, None).await?;
    ensure!(
        task.state == TaskState::Wait && task.dir == TaskDir::Current,
        "目录等待状态异常"
    );
    let now = Utc::now();
    task.state = TaskState::Run;
    task.started_at = Some(now);
    let current = last(&mut task)?;
    current.state = TaskState::Run;
    current.time = now;
    save(db, &mut task).await?;
    Ok(Some(task))
}

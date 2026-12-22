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

#[derive(Debug, Serialize)]
pub struct Transition {
    pub task: Task,
    pub start: Option<Task>,
}

impl SessionStore {
    pub(super) async fn recover(db: &mut Db) -> Result<()> {
        let rows: Vec<String> = sqlx::query_scalar("SELECT data FROM session_tasks WHERE deleted=0 AND json_extract(data,'$.state') IN ('run','ask','wait')").fetch_all(&mut *db).await?;
        for data in rows {
            let mut task: Task = from_str(&data)?;
            end(
                &mut task,
                TaskState::Paused,
                Some("上次运行中断，请确认后重新执行".into()),
            )?;
            save(db, &mut task).await?;
        }
        Ok(())
    }

    pub async fn send(&self, input: SendInput) -> Result<SendOutcome> {
        validate_prompt(&input.prompt, &input.refs)?;
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, input.task_id).await?;
        let profile = load_profile(&mut tx, input.profile_id).await?;
        ensure!(
            !input.model.trim().is_empty()
                && (profile.models.is_empty() || profile.models.contains(&input.model)),
            "账号不支持所选模型"
        );
        let message = QueuedPrompt {
            id: Uuid::new_v4(),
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
            task.dir = input.dir;
        }
        let mut wait = false;
        if task.dir == TaskDir::Current {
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
        task.mode = input.mode;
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
        let message = QueuedPrompt {
            id: Uuid::new_v4(),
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
        self.edit(id, |task| {
            check_turn(task, turn)?;
            edit(last(task)?)
        })
        .await?;
        Ok(())
    }

    pub async fn append_text(&self, id: Uuid, turn: Uuid, delta: &str) -> Result<()> {
        self.stream(id, turn, |t| {
            t.reply.push_str(delta);
            Ok(())
        })
        .await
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
        let added =
            sqlx::query("INSERT INTO session_approvals VALUES(?,?,?) ON CONFLICT DO NOTHING")
                .bind(id)
                .bind(turn)
                .bind(&request.id)
                .execute(&mut *tx)
                .await?;
        if added.rows_affected() == 0 {
            return Ok(false);
        }
        ensure!(task.state == TaskState::Run, "已有审批在等待处理");
        task.state = TaskState::Ask;
        let current = last(&mut task)?;
        current.state = TaskState::Ask;
        current.approval = Some(request);
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(true)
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
            if decision == ApprovalDecision::AllowSession {
                task.mode = ApprovalMode::Auto;
            }
            task.state = TaskState::Run;
            let current = last(&mut task)?;
            current.state = TaskState::Run;
            current.approval = None;
        }
        save(&mut tx, &mut task).await?;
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

    pub async fn finish_with_steer(
        &self,
        id: Uuid,
        turn: Uuid,
        result: Finish,
        unread: bool,
        advance_on_stop: bool,
    ) -> Result<Transition> {
        let mut tx = self.write().await?;
        let (ws, mut task) = load(&mut tx, id).await?;
        if task.state == TaskState::Wait {
            ensure!(
                matches!(result, Finish::Stopped) && last(&mut task)?.id == turn,
                "等待中的会话只能取消排队"
            );
        } else {
            check_turn(&task, turn)?;
        }
        match result {
            Finish::Done {
                files,
                changed_files,
            } => {
                ensure!(task.state == TaskState::Run, "请先处理审批");
                task.files = files;
                last(&mut task)?.changed_files = changed_files;
                end(&mut task, TaskState::Done, None)?;
            }
            Finish::Stopped => end(&mut task, TaskState::Stop, None)?,
            Finish::Failed(error) => end(&mut task, TaskState::Failed, Some(error))?,
        }
        task.unread = unread;
        let start = if (task.state == TaskState::Done
            || (advance_on_stop && task.state == TaskState::Stop))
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
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        ensure!(
            !task.state.is_live() && task.state != TaskState::Closed,
            "当前会话无法回滚"
        );
        let index = task
            .turns
            .iter()
            .position(|t| t.id == turn && t.snapshot_ref.is_some())
            .context("找不到转折点")?;
        let data: String =
            sqlx::query_scalar("SELECT data FROM session_snapshots WHERE task=? AND turn=?")
                .bind(id)
                .bind(turn)
                .fetch_one(&mut *tx)
                .await?;
        (task.files, task.log) = from_str(&data)?;
        let removed = task.turns.split_off(index);
        task.draft = removed[0].prompt.clone();
        task.refs = removed[0].refs.clone();
        task.queue.clear();
        if task.turns.is_empty() {
            task.state = TaskState::Draft;
            task.elapsed = 0;
            task.title = "新会话".into();
            task.branch.clear();
        } else {
            task.state = task.turns.last().map_or(TaskState::Draft, |t| t.state);
            task.elapsed = task.turns.last().map_or(0, |t| t.elapsed);
        }
        task.unread = false;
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
        }
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(task)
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
    task.turns.push(Turn {
        id: Uuid::new_v4(),
        prompt: message.prompt,
        refs: message.refs,
        profile_id: task.profile_id.context("未选择账号")?,
        model: task.model.clone().context("未选择模型")?,
        effort: task.effort.clone(),
        time: now,
        state: task.state,
        steps: vec![],
        reply: String::new(),
        command: None,
        planned_file: None,
        changed_files: vec![],
        elapsed: 0,
        denied: false,
        error: None,
        approval: None,
        native_session_id: None,
        snapshot_ref: None,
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
    current.error = error;
    Ok(())
}

async fn busy(db: &mut Db, ws: Uuid) -> Result<Option<Task>> {
    let data: Option<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 AND json_extract(data,'$.dir')='current' AND json_extract(data,'$.state') IN ('run','ask') ORDER BY rowid LIMIT 1").bind(ws).fetch_optional(db).await?;
    Ok(data.as_deref().map(from_str).transpose()?)
}

async fn advance(db: &mut Db, ws: Uuid) -> Result<Option<Task>> {
    if busy(db, ws).await?.is_some() {
        return Ok(None);
    }
    let data: Option<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 AND waiting IS NOT NULL ORDER BY waiting LIMIT 1").bind(ws).fetch_optional(&mut *db).await?;
    let Some(data) = data else { return Ok(None) };
    let mut task: Task = from_str(&data)?;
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

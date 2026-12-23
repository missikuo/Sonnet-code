use super::*;

pub(super) async fn migrate(db: &mut Db) -> Result<()> {
    sqlx::raw_sql("
    CREATE TABLE IF NOT EXISTS session_attachments(id BLOB PRIMARY KEY,name TEXT NOT NULL,content BLOB NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_turns(task BLOB NOT NULL REFERENCES session_tasks(id), ordinal INTEGER NOT NULL, turn BLOB NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task,ordinal), UNIQUE(task,turn));
    CREATE TABLE IF NOT EXISTS session_receipts(message BLOB PRIMARY KEY,task BLOB NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,task BLOB NOT NULL,message BLOB NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS session_events_by_task ON session_events(task,seq);
    CREATE TRIGGER IF NOT EXISTS receipt_created AFTER INSERT ON session_receipts BEGIN
        INSERT INTO session_events(task,message,kind,status,created) VALUES(NEW.task,NEW.message,NEW.kind,NEW.status,NEW.updated);
    END;
    CREATE TRIGGER IF NOT EXISTS receipt_transition AFTER UPDATE ON session_receipts WHEN OLD.status!=NEW.status OR OLD.kind!=NEW.kind BEGIN
        INSERT INTO session_events(task,message,kind,status,created) VALUES(NEW.task,NEW.message,NEW.kind,NEW.status,NEW.updated);
    END;
    CREATE TABLE IF NOT EXISTS session_steers(message BLOB PRIMARY KEY, task BLOB NOT NULL, turn BLOB NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS session_steer_task ON session_steers(task,turn);
    CREATE TABLE IF NOT EXISTS session_runtime_requests(task BLOB NOT NULL,turn BLOB NOT NULL,request TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(task,turn,request));
    CREATE INDEX IF NOT EXISTS session_request_pending ON session_runtime_requests(task,turn,status);
    CREATE TABLE IF NOT EXISTS session_approval_rules(
        id BLOB PRIMARY KEY, workspace BLOB NOT NULL, profile BLOB NOT NULL,
        cwd TEXT NOT NULL, fingerprint TEXT NOT NULL, title TEXT NOT NULL,
        UNIQUE(workspace,profile,cwd,fingerprint)
    );
    ").execute(&mut *db).await?;
    let pages: Vec<String> = sqlx::query_scalar(
        "SELECT data FROM session_tasks WHERE json_array_length(data,'$.turns')>1",
    )
    .fetch_all(&mut *db)
    .await?;
    for page in pages {
        let mut task: Task = from_str(&page)?;
        archive(db, &task).await?;
        task.turns.drain(..task.turns.len() - 1);
        sqlx::query("UPDATE session_tasks SET data=? WHERE id=?")
            .bind(to_string(&task)?)
            .bind(task.id)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

pub(super) async fn archive(db: &mut Db, t: &Task) -> Result<()> {
    let n = t.turns.len().saturating_sub(1);
    sqlx::query("DELETE FROM session_turns WHERE task=? AND ordinal>=?")
        .bind(t.id)
        .bind(n as i64)
        .execute(&mut *db)
        .await?;
    let start: i64 =
        sqlx::query_scalar("SELECT coalesce(max(ordinal)+1,0) FROM session_turns WHERE task=?")
            .bind(t.id)
            .fetch_one(&mut *db)
            .await?;
    for (index, turn) in t.turns[..n].iter().enumerate().skip(start as usize) {
        sqlx::query("INSERT INTO session_turns VALUES(?,?,?,?)")
            .bind(t.id)
            .bind(index as i64)
            .bind(turn.id)
            .bind(to_string(turn)?)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

/// 清理不再对应任何轮次的赞 / 踩：会话已删除（`deleted=1`，撤销窗口随进程结束），
/// 或轮次既不在归档表也不在当前页。打开会话库时在启动事务里执行。
pub(super) async fn prune_feedback(db: &mut Db) -> Result<u64> {
    let result = sqlx::query(
        "DELETE FROM session_feedback WHERE NOT EXISTS(
            SELECT 1 FROM session_tasks s WHERE s.id=session_feedback.task AND s.deleted=0)
        OR (NOT EXISTS(SELECT 1 FROM session_turns h
                WHERE h.task=session_feedback.task AND h.turn=session_feedback.turn)
            AND NOT EXISTS(SELECT 1 FROM session_tasks s, json_each(s.data,'$.turns') AS t
                WHERE s.id=session_feedback.task
                AND lower(replace(json_extract(t.value,'$.id'),'-',''))=lower(hex(session_feedback.turn))))",
    )
    .execute(db)
    .await?;
    Ok(result.rows_affected())
}

pub(super) async fn hydrate(db: &mut Db, t: &mut Task, limit: Option<i64>) -> Result<()> {
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT data FROM session_turns WHERE task=? ORDER BY ordinal DESC LIMIT ?",
    )
    .bind(t.id)
    .bind(limit.unwrap_or(-1))
    .fetch_all(db)
    .await?;
    let mut history = rows
        .iter()
        .rev()
        .map(|row| from_str::<Turn>(row))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    history.append(&mut t.turns);
    t.turns = history;
    Ok(())
}

pub(super) async fn claim(db: &mut Db, task: Uuid, id: Uuid, kind: &str) -> Result<()> {
    let inserted = sqlx::query("INSERT OR IGNORE INTO session_receipts VALUES(?,?,?,'pending',?)")
        .bind(id)
        .bind(task)
        .bind(kind)
        .bind(Utc::now())
        .execute(db)
        .await?;
    ensure!(
        inserted.rows_affected() == 1,
        "该消息已受理，请刷新会话确认结果"
    );
    Ok(())
}

pub(super) async fn settle(db: &mut Db, turn: Uuid, state: TaskState) -> Result<()> {
    sqlx::query(
        "UPDATE session_runtime_requests SET status='expired' WHERE turn=? AND status='pending'",
    )
    .bind(turn)
    .execute(&mut *db)
    .await?;
    sqlx::query("UPDATE session_receipts SET status=?,updated=? WHERE message=?")
        .bind(format!("{state:?}"))
        .bind(Utc::now())
        .bind(turn)
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn recover_task(db: &mut Db, t: &mut Task) -> Result<String> {
    let turn = t.turns.last().context("中断的任务缺少轮次")?.id;
    let previous: Option<String> =
        sqlx::query_scalar("SELECT status FROM session_receipts WHERE message=?")
            .bind(turn)
            .fetch_optional(&mut *db)
            .await?;
    let mut reason = match (t.state, previous.as_deref()) {
        (TaskState::Wait, _) => "排队期间退出，消息尚未执行。请确认工作目录后再发送。",
        (_, Some("pending")) => "准备期间中断，尚未向模型发送指令。",
        (TaskState::Ask, _) => "审批连接已失效，请核对已有修改后继续。",
        (_, Some("accepted")) => "模型已接收上次任务，执行中断。请核对文件变更后继续。",
        _ => "上次任务投递结果不确定，请核对执行记录后继续。",
    }
    .to_owned();
    let pending: Vec<String> =
        sqlx::query_scalar("SELECT payload FROM session_steers WHERE task=? AND turn=?")
            .bind(t.id)
            .bind(turn)
            .fetch_all(&mut *db)
            .await?;
    for data in pending {
        let msg: QueuedPrompt = from_str(&data)?;
        reason.push_str(" 插话状态待确认，已保留。");
        if t.draft.is_empty() {
            t.draft = msg.prompt;
            t.refs = msg.refs;
        } else {
            t.turns.last_mut().unwrap().steps.push(ToolCall {
                status: Some("uncertain".into()),
                id: msg.id.to_string(),
                name: "待核对的插话".into(),
                input: data,
                output: None,
            });
        }
        sqlx::query("UPDATE session_receipts SET status='uncertain' WHERE message=?")
            .bind(msg.id)
            .execute(&mut *db)
            .await?;
    }
    sqlx::query("DELETE FROM session_steers WHERE task=? AND turn=?")
        .bind(t.id)
        .bind(turn)
        .execute(&mut *db)
        .await?;
    settle(db, turn, TaskState::Paused).await?;
    Ok(reason)
}

impl SessionStore {
    pub async fn approval_rules(&self) -> Result<Vec<ApprovalRule>> {
        let rows: Vec<(Uuid, Uuid, Uuid, String, String)> = sqlx::query_as(
            "SELECT id,workspace,profile,cwd,title FROM session_approval_rules ORDER BY rowid",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, workspace_id, profile_id, cwd, title)| ApprovalRule {
                id,
                workspace_id: (!workspace_id.is_nil()).then_some(workspace_id),
                profile_id,
                cwd: cwd.into(),
                title,
            })
            .collect())
    }

    pub async fn remember_approval(&self, rule: &ApprovalRule, fingerprint: &str) -> Result<()> {
        sqlx::query(
            "INSERT INTO session_approval_rules SELECT ?,?,?,?,?,? WHERE NOT EXISTS(
            SELECT 1 FROM session_approval_rules WHERE workspace=? AND profile=? AND fingerprint=?
        )",
        )
        .bind(rule.id)
        .bind(rule.workspace_id.unwrap_or_default())
        .bind(rule.profile_id)
        .bind(rule.cwd.to_str().context("工作目录无效")?)
        .bind(fingerprint)
        .bind(&rule.title)
        .bind(rule.workspace_id.unwrap_or_default())
        .bind(rule.profile_id)
        .bind(fingerprint)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn matches_approval(&self, rule: &ApprovalRule, fingerprint: &str) -> Result<bool> {
        Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM session_approval_rules WHERE (workspace=? OR workspace=?) AND profile=? AND fingerprint=?)")
            .bind(rule.workspace_id.unwrap_or_default())
            .bind(Uuid::nil())
            .bind(rule.profile_id)
            .bind(fingerprint)
            .fetch_one(&self.pool)
            .await?)
    }

    /// 设置或清除某一轮回复的赞 / 踩；轮次必须属于该会话（当前页或已归档）。
    pub async fn set_turn_feedback(
        &self,
        task: Uuid,
        turn: Uuid,
        value: Option<TurnFeedback>,
    ) -> Result<()> {
        let mut tx = self.write().await?;
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM session_turns h JOIN session_tasks s ON s.id=h.task
                    WHERE h.task=? AND h.turn=? AND s.deleted=0)
                OR EXISTS(SELECT 1 FROM session_tasks, json_each(session_tasks.data,'$.turns') AS t
                    WHERE session_tasks.id=? AND session_tasks.deleted=0
                    AND json_extract(t.value,'$.id')=?)",
        )
        .bind(task)
        .bind(turn)
        .bind(task)
        .bind(turn.to_string())
        .fetch_one(&mut *tx)
        .await?;
        ensure!(owned, "该轮次不存在或已被回滚");
        match value {
            Some(value) => {
                sqlx::query("INSERT INTO session_feedback(turn,task,value,updated) VALUES(?,?,?,?) ON CONFLICT(turn) DO UPDATE SET value=excluded.value, updated=excluded.updated")
                    .bind(turn)
                    .bind(task)
                    .bind(to_string(&value)?)
                    .bind(Utc::now())
                    .execute(&mut *tx)
                    .await?;
            }
            None => {
                sqlx::query("DELETE FROM session_feedback WHERE turn=? AND task=?")
                    .bind(turn)
                    .bind(task)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    /// 某个会话全部轮次的赞 / 踩；已删除（待撤销）的会话视为没有评价。
    pub async fn turn_feedback(&self, task: Uuid) -> Result<Vec<(Uuid, TurnFeedback)>> {
        let rows: Vec<(Uuid, String)> =
            sqlx::query_as("SELECT f.turn,f.value FROM session_feedback f JOIN session_tasks s ON s.id=f.task WHERE f.task=? AND s.deleted=0")
                .bind(task)
                .fetch_all(&self.pool)
                .await?;
        rows.into_iter()
            .map(|(turn, value)| Ok((turn, from_str(&value)?)))
            .collect()
    }

    pub async fn remove_approval_rule(&self, id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM session_approval_rules WHERE id=?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn attach(&self, id: Uuid, name: &str, data: &[u8]) -> Result<()> {
        sqlx::query("INSERT INTO session_attachments VALUES(?,?,?,?)")
            .bind(id)
            .bind(name)
            .bind(data)
            .bind(Utc::now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }
    pub async fn attachment(&self, id: Uuid) -> Result<(String, Vec<u8>)> {
        sqlx::query_as("SELECT name,content FROM session_attachments WHERE id=?")
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .context("附件不存在，请重新选择")
    }
    pub async fn task_window(&self, id: Uuid, count: usize) -> Result<Task> {
        let mut tx = self.pool.begin().await?;
        let (_, mut t) = load_head(&mut tx, id).await?;
        let count = count.max(1);
        hydrate(&mut tx, &mut t, Some(i64::try_from(count)?)).await?;
        if t.turns.len() > count {
            t.turns.remove(0);
            t.has_earlier = Some(true);
        }
        tx.commit().await?;
        Ok(t)
    }
    pub async fn child_results(&self, id: Uuid) -> Result<Vec<Task>> {
        let data:Vec<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=(SELECT workspace FROM session_tasks WHERE id=?) AND deleted=0 AND json_extract(data,'$.parent_id')=? AND json_extract(data,'$.kind')='subagent' ORDER BY json_extract(data,'$.updated_at') DESC LIMIT 12")
        .bind(id).bind(id.to_string()).fetch_all(&self.pool).await?;
        Ok(data
            .iter()
            .map(|row| from_str(row))
            .collect::<std::result::Result<Vec<_>, _>>()?)
    }
    pub async fn workspace_info(&self, id: Uuid) -> Result<Workspace> {
        metadata(&mut *self.pool.acquire().await?, id).await
    }
    pub async fn workspace_summaries(&self) -> Result<Vec<Workspace>> {
        let mut tx = self.pool.begin().await?;
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT data FROM session_workspaces WHERE removed=0 ORDER BY rowid",
        )
        .fetch_all(&mut *tx)
        .await?;
        let mut workspaces = Vec::new();
        for row in rows {
            let mut ws: Workspace = from_str(&row)?;
            let heads:Vec<String>=sqlx::query_scalar("SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 ORDER BY rowid DESC").bind(ws.id).fetch_all(&mut *tx).await?;
            for head in heads {
                ws.tasks.push(from_str(&head)?)
            }
            workspaces.push(ws);
        }
        tx.commit().await?;
        Ok(workspaces)
    }
    pub async fn awaiting_delivery(&self, turn: Uuid) -> Result<bool> {
        let status: Option<String> =
            sqlx::query_scalar("SELECT status FROM session_receipts WHERE message=?")
                .bind(turn)
                .fetch_optional(&self.pool)
                .await?;
        Ok(status.as_deref() == Some("pending"))
    }
    pub async fn mark_delivery(&self, turn: Uuid, status: &str) -> Result<()> {
        sqlx::query("UPDATE session_receipts SET status=?,updated=? WHERE message=?")
            .bind(status)
            .bind(Utc::now())
            .bind(turn)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
    pub async fn begin_steer(
        &self,
        id: Uuid,
        turn: Uuid,
        msg: &QueuedPrompt,
        promote: bool,
    ) -> Result<()> {
        let mut tx = self.write().await?;
        let (_, mut task) = load_head(&mut tx, id).await?;
        ensure!(
            task.state == TaskState::Run && task.turns.last().map(|t| t.id) == Some(turn),
            "当前轮次已结束，插话未发送"
        );
        if promote {
            let i = task
                .queue
                .iter()
                .position(|q| q.id == msg.id)
                .context("该消息已出队")?;
            ensure!(
                to_string(&task.queue[i])? == to_string(msg)?,
                "消息已修改，请重新确认"
            );
            task.queue.remove(i);
            sqlx::query("UPDATE session_receipts SET kind='steer',status='pending' WHERE task=? AND message=?")
                .bind(id).bind(msg.id).execute(&mut *tx).await?;
            save_head(&mut tx, &mut task).await?;
        } else {
            claim(&mut tx, id, msg.id, "steer").await?;
        }
        sqlx::query("INSERT INTO session_steers VALUES(?,?,?,?)")
            .bind(msg.id)
            .bind(id)
            .bind(turn)
            .bind(to_string(msg)?)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn finish_steer(
        &self,
        id: Uuid,
        turn: Uuid,
        msg: &QueuedPrompt,
        status: &str,
    ) -> Result<()> {
        let mut tx = self.write().await?;
        let (_, mut task) = load_head(&mut tx, id).await?;
        let item = task
            .turns
            .last_mut()
            .filter(|t| t.id == turn)
            .context("插话轮次已过期")?;
        item.steps.push(ToolCall {
            status: Some(status.into()),
            id: msg.id.to_string(),
            name: match status {
                "accepted" => "已插话",
                "rejected" => "插话被拒绝",
                _ => "插话投递结果待确认",
            }
            .into(),
            input: msg.prompt.clone(),
            output: if status != "accepted" && !msg.refs.is_empty() {
                Some(to_string(&msg.refs)?)
            } else {
                None
            },
        });
        if status == "accepted" && task.draft.trim() == msg.prompt.trim() {
            task.draft.clear();
            task.refs.clear();
        }
        if status != "accepted" && task.draft.is_empty() {
            task.draft = msg.prompt.clone();
            task.refs = msg.refs.clone();
        }
        sqlx::query("UPDATE session_receipts SET status=?,updated=? WHERE message=?")
            .bind(status)
            .bind(Utc::now())
            .bind(msg.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM session_steers WHERE message=?")
            .bind(msg.id)
            .execute(&mut *tx)
            .await?;
        save_head(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn move_queued(&self, id: Uuid, message: Uuid, position: usize) -> Result<()> {
        self.edit(id, |t| {
            let at = t
                .queue
                .iter()
                .position(|m| m.id == message)
                .context("消息已出队")?;
            let m = t.queue.remove(at);
            t.queue.insert(position.min(t.queue.len()), m);
            Ok(())
        })
        .await?;
        Ok(())
    }
}

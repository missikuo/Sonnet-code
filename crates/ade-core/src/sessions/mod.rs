use crate::*;
use anyhow::{ensure, Context, Result};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{from_str, to_string, Value};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode},
    Sqlite, SqliteConnection, SqlitePool, Transaction,
};
use std::{path::Path, time::Duration};
use uuid::Uuid;

mod engine;
mod ledger;
mod migrations;
mod search;
pub use engine::*;
pub use search::SearchHit;
#[cfg(test)]
mod tests;

#[derive(Clone)]
pub struct SessionStore {
    pool: SqlitePool,
    #[cfg(windows)]
    _owner: std::sync::Arc<std::fs::File>,
}

type Db = SqliteConnection;

/// session_usage LEFT JOIN session_usage_details 的一行，列顺序见 `list_usage`。
type UsageRow = (
    i64,
    Uuid,
    Uuid,
    Uuid,
    String,
    String,
    Option<u32>,
    Option<u32>,
    i64,
    i64,
    i64,
    String,
);

impl SessionStore {
    pub async fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if let Some(dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            tokio::fs::create_dir_all(dir).await?;
        }
        // 只有持有独占锁的实例可以将数据库里的运行标记为中断。
        #[cfg(windows)]
        let owner = {
            use std::os::windows::fs::OpenOptionsExt;
            let mut lock = path.as_os_str().to_owned();
            lock.push(".owner");
            std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(lock)
                .context("无法独占会话数据库，请检查其他实例和目录权限")?
        };
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(15));
        let store = Self {
            pool: SqlitePool::connect_with(options).await?,
            #[cfg(windows)]
            _owner: owner.into(),
        };
        let mut tx = store.write().await?;
        migrations::run(&mut tx).await?;
        ledger::prune_feedback(&mut tx).await?;
        Self::recover(&mut tx).await?;
        tx.commit().await?;
        Ok(store)
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    async fn write(&self) -> Result<Transaction<'static, Sqlite>> {
        Ok(self.pool.begin_with("BEGIN IMMEDIATE").await?)
    }

    pub async fn open_workspace(&self, path: impl AsRef<Path>) -> Result<Workspace> {
        let path = crate::strip_verbatim(tokio::fs::canonicalize(path).await?);
        ensure!(
            tokio::fs::metadata(&path).await?.is_dir(),
            "工作区必须是目录"
        );
        let key = path.to_str().context("工作区路径编码无效")?;
        let key = if cfg!(windows) {
            key.to_lowercase()
        } else {
            key.to_owned()
        };
        let legacy_key = format!(r"\\?\{key}");
        let mut tx = self.write().await?;
        let existing: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM session_workspaces WHERE path=? OR path=?")
                .bind(&key)
                .bind(&legacy_key)
                .fetch_optional(&mut *tx)
                .await?;
        let ws = if let Some(id) = existing {
            // 之前被「移除」过的同一文件夹：恢复登记，历史会话原样回来
            sqlx::query("UPDATE session_workspaces SET removed=0 WHERE id=?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            let mut ws = load_workspace(&mut tx, id).await?;
            let stripped = crate::strip_verbatim(ws.path.clone());
            if stripped != ws.path {
                ws.path = stripped;
                let mut meta = metadata(&mut tx, id).await?;
                meta.path = ws.path.clone();
                sqlx::query("UPDATE session_workspaces SET path=?, data=? WHERE id=?")
                    .bind(&key)
                    .bind(to_string(&meta)?)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            }
            ws
        } else {
            let ws = Workspace {
                id: Uuid::new_v4(),
                name: path
                    .file_name()
                    .unwrap_or(path.as_os_str())
                    .to_string_lossy()
                    .into(),
                path,
                tasks: vec![],
                notes: vec![],
                automations: vec![],
                history: vec![],
            };
            sqlx::query("INSERT INTO session_workspaces(id,path,data) VALUES(?,?,?)")
                .bind(ws.id)
                .bind(key)
                .bind(to_string(&ws)?)
                .execute(&mut *tx)
                .await?;
            ws
        };
        tx.commit().await?;
        Ok(ws)
    }

    pub async fn workspaces(&self) -> Result<Vec<Workspace>> {
        let mut tx = self.pool.begin().await?;
        let ids =
            sqlx::query_scalar("SELECT id FROM session_workspaces WHERE removed=0 ORDER BY rowid")
                .fetch_all(&mut *tx)
                .await?;
        let mut result = Vec::new();
        for id in ids {
            result.push(load_workspace(&mut tx, id).await?);
        }
        tx.commit().await?;
        Ok(result)
    }

    /// 所有工作区（含已移除的），第二项为是否已移除。只给需要看全量引用的维护逻辑用。
    pub async fn workspaces_with_removed(&self) -> Result<Vec<(Workspace, bool)>> {
        let mut tx = self.pool.begin().await?;
        let rows: Vec<(Uuid, bool)> =
            sqlx::query_as("SELECT id, removed<>0 FROM session_workspaces ORDER BY rowid")
                .fetch_all(&mut *tx)
                .await?;
        let mut result = Vec::new();
        for (id, removed) in rows {
            result.push((load_workspace(&mut tx, id).await?, removed));
        }
        tx.commit().await?;
        Ok(result)
    }

    /// 已移除工作区的 id（全局搜索据此过滤）。
    pub async fn removed_workspace_ids(&self) -> Result<Vec<Uuid>> {
        Ok(
            sqlx::query_scalar("SELECT id FROM session_workspaces WHERE removed<>0")
                .fetch_all(&self.pool)
                .await?,
        )
    }

    /// 移除工作区：只取消登记（`removed = 1`），不删除磁盘上的任何文件，也不删会话记录；
    /// 再次打开同一文件夹即恢复。还有会话在运行 / 待审批 / 排队时拒绝，避免后台轮次失去归属。
    pub async fn remove_workspace(&self, id: Uuid) -> Result<()> {
        let mut tx = self.write().await?;
        let _ = metadata(&mut tx, id).await?;
        let live: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_tasks WHERE workspace=? AND deleted=0
             AND json_extract(data,'$.state') IN ('run','ask','wait')",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        ensure!(
            live == 0,
            "该项目还有 {live} 个会话正在运行、待审批或排队，请先停止后再移除"
        );
        sqlx::query("UPDATE session_workspaces SET removed=1 WHERE id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// 重命名工作区；传空名称时恢复为文件夹名。返回实际生效的名称。
    pub async fn rename_workspace(&self, id: Uuid, name: &str) -> Result<String> {
        let name = name.trim();
        ensure!(
            name.chars().count() <= 120 && !name.chars().any(char::is_control),
            "项目名称不能包含控制字符或超过 120 个字符"
        );
        self.edit_metadata(id, |ws| {
            ws.name = if name.is_empty() {
                ws.path
                    .file_name()
                    .unwrap_or(ws.path.as_os_str())
                    .to_string_lossy()
                    .into()
            } else {
                name.to_owned()
            };
            Ok(ws.name.clone())
        })
        .await
    }

    pub async fn workspace(&self, id: Uuid) -> Result<Workspace> {
        let mut tx = self.pool.begin().await?;
        let ws = load_workspace(&mut tx, id).await?;
        tx.commit().await?;
        Ok(ws)
    }

    pub async fn workspace_id(&self, task: Uuid) -> Result<Uuid> {
        Ok(
            sqlx::query_scalar("SELECT workspace FROM session_tasks WHERE id=? AND deleted=0")
                .bind(task)
                .fetch_one(&self.pool)
                .await?,
        )
    }

    pub async fn task(&self, id: Uuid) -> Result<Task> {
        Ok(load(&mut *self.pool.acquire().await?, id).await?.1)
    }

    pub async fn profiles(&self) -> Result<Vec<ProviderProfile>> {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT data FROM session_profiles ORDER BY rowid")
                .fetch_all(&self.pool)
                .await?;
        rows.iter().map(|s| Ok(from_str(s)?)).collect()
    }

    pub async fn profile(&self, id: Uuid) -> Result<ProviderProfile> {
        load_profile(&mut *self.pool.acquire().await?, id).await
    }

    pub async fn save_profile(&self, profile: &ProviderProfile) -> Result<()> {
        ensure!(
            !profile.label.trim().is_empty() && !profile.isolated_home.as_os_str().is_empty(),
            "账号名称和隔离目录不能为空"
        );
        let mut tx = self.write().await?;
        check_inactive(&mut tx, profile.id).await?;
        sqlx::query("INSERT INTO session_profiles VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").bind(profile.id).bind(to_string(profile)?).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn delete_profile(&self, id: Uuid) -> Result<()> {
        let mut tx = self.write().await?;
        check_inactive(&mut tx, id).await?;
        let result = sqlx::query("DELETE FROM session_profiles WHERE id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        ensure!(result.rows_affected() == 1, "账号不存在");
        tx.commit().await?;
        Ok(())
    }

    pub async fn setting(&self, key: &str) -> Result<Option<Value>> {
        let data: Option<String> =
            sqlx::query_scalar("SELECT data FROM session_settings WHERE key=?")
                .bind(key)
                .fetch_optional(&self.pool)
                .await?;
        Ok(data.as_deref().map(from_str).transpose()?)
    }

    pub async fn save_setting(&self, key: &str, value: &Value) -> Result<()> {
        ensure!(!key.trim().is_empty(), "设置键不能为空");
        sqlx::query("INSERT INTO session_settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data").bind(key).bind(to_string(value)?).execute(&self.pool).await?;
        Ok(())
    }

    async fn edit_metadata<T>(
        &self,
        id: Uuid,
        edit: impl FnOnce(&mut Workspace) -> Result<T>,
    ) -> Result<T> {
        let mut tx = self.write().await?;
        let mut ws = metadata(&mut tx, id).await?;
        let result = edit(&mut ws)?;
        sqlx::query("UPDATE session_workspaces SET data=? WHERE id=?")
            .bind(to_string(&ws)?)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn save_note(&self, workspace: Uuid, mut note: Note) -> Result<Note> {
        note.edited_at = Utc::now();
        self.edit_metadata(workspace, |ws| {
            ws.notes.retain(|n| n.id != note.id);
            ws.notes.insert(0, note.clone());
            Ok(note)
        })
        .await
    }

    pub async fn delete_note(&self, workspace: Uuid, id: Uuid) -> Result<Note> {
        self.edit_metadata(workspace, |ws| {
            let index = ws
                .notes
                .iter()
                .position(|n| n.id == id)
                .context("笔记不存在")?;
            Ok(ws.notes.remove(index))
        })
        .await
    }

    pub async fn save_automation(&self, workspace: Uuid, automation: Automation) -> Result<()> {
        self.edit_metadata(workspace, |ws| {
            if let Some(a) = ws.automations.iter_mut().find(|a| a.id == automation.id) {
                *a = automation;
            } else {
                ws.automations.push(automation);
            }
            Ok(())
        })
        .await
    }

    pub async fn delete_automation(&self, workspace: Uuid, id: Uuid) -> Result<Automation> {
        self.edit_metadata(workspace, |ws| {
            let index = ws
                .automations
                .iter()
                .position(|a| a.id == id)
                .context("自动化不存在")?;
            Ok(ws.automations.remove(index))
        })
        .await
    }

    pub async fn create_task(&self, workspace: Uuid) -> Result<Task> {
        let mut tx = self.write().await?;
        let mut task = draft();
        let prefs: Option<String> =
            sqlx::query_scalar("SELECT data FROM session_settings WHERE key='preferences'")
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(raw) = prefs {
            let p: Value = from_str(&raw)?;
            if let Some(mode) = p.get("default_mode") {
                task.mode = serde_json::from_value(mode.clone())?
            }
            if p["worktree"] == false {
                task.dir = TaskDir::Current;
            }
        }
        insert(&mut tx, workspace, &task).await?;
        tx.commit().await?;
        Ok(task)
    }

    pub async fn create_child_task(
        &self,
        parent_id: Uuid,
        kind: TaskKind,
        title: Option<String>,
    ) -> Result<Task> {
        self.child_at(parent_id, kind, title, None).await
    }

    pub async fn child_at(
        &self,
        parent_id: Uuid,
        kind: TaskKind,
        title: Option<String>,
        anchor: Option<Uuid>,
    ) -> Result<Task> {
        ensure!(
            matches!(kind, TaskKind::Side | TaskKind::Subagent),
            "子会话类型无效"
        );
        let mut tx = self.write().await?;
        let (ws, parent) = load(&mut tx, parent_id).await?;
        ensure!(
            parent.parent_id.is_none() && parent.kind == TaskKind::Root,
            "暂不支持嵌套创建子会话"
        );
        let mut task = draft();
        ensure!(
            anchor.is_none_or(|id| parent.turns.iter().any(|t| t.id == id)),
            "父会话消息不存在"
        );
        task.parent_turn_id = anchor;
        task.parent_id = Some(parent.id);
        task.kind = kind;
        task.profile_id = parent.profile_id;
        task.model = parent.model.clone();
        task.effort = parent.effort.clone();
        task.mode = parent.mode;
        // 旁聊默认在当前目录避免争用父会话工作树；子代理使用独立工作树隔离改动。
        task.dir = if kind == TaskKind::Subagent {
            TaskDir::Tree
        } else {
            TaskDir::Current
        };
        if let Some(t) = title.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
            task.title = t;
        } else {
            task.title = if kind == TaskKind::Side {
                "新旁聊".into()
            } else {
                "新子代理任务".into()
            };
        }
        insert(&mut tx, ws, &task).await?;
        tx.commit().await?;
        Ok(task)
    }

    async fn edit(&self, id: Uuid, edit: impl FnOnce(&mut Task) -> Result<()>) -> Result<Task> {
        let mut tx = self.write().await?;
        let (_, mut task) = load(&mut tx, id).await?;
        edit(&mut task)?;
        save(&mut tx, &mut task).await?;
        tx.commit().await?;
        Ok(task)
    }

    pub async fn update_task(
        &self,
        id: Uuid,
        edit: impl FnOnce(&mut Task) -> Result<()>,
    ) -> Result<Task> {
        self.edit(id, |task| {
            let mut next = task.clone();
            edit(&mut next)?;
            if next.state == TaskState::Closed && !task.state.is_live() {
                task.state = next.state;
                task.title.clone_from(&next.title);
            }
            task.files.clone_from(&next.files);
            task.log.clone_from(&next.log);
            task.branch.clone_from(&next.branch);
            task.commit_draft.clone_from(&next.commit_draft);
            task.terminal.clone_from(&next.terminal);
            ensure!(to_string(task)? == to_string(&next)?, "禁止绕过会话状态机");
            Ok(())
        })
        .await
    }

    pub async fn save_draft(&self, id: Uuid, text: String, refs: Vec<Reference>) -> Result<Task> {
        self.edit(id, |task| {
            task.draft = text;
            task.refs = refs;
            Ok(())
        })
        .await
    }

    pub async fn rename(&self, id: Uuid, title: String) -> Result<Task> {
        ensure!(!title.trim().is_empty(), "标题不能为空");
        self.edit(id, |task| {
            task.title = title;
            Ok(())
        })
        .await
    }

    pub async fn pin(&self, id: Uuid, pinned: bool) -> Result<Task> {
        self.edit(id, |task| {
            task.group = if pinned {
                TaskGroup::Pinned
            } else {
                TaskGroup::Today
            };
            Ok(())
        })
        .await
    }

    pub async fn mark_read(&self, id: Uuid) -> Result<Task> {
        self.edit(id, |task| {
            task.unread = false;
            Ok(())
        })
        .await
    }

    /// 侧栏「标为未读」。只改未读标记，不碰沉淀状态。
    pub async fn mark_unread(&self, id: Uuid) -> Result<Task> {
        self.edit(id, |task| {
            task.unread = true;
            Ok(())
        })
        .await
    }

    pub async fn set_settled(&self, id: Uuid, settled: bool, unread: Option<bool>) -> Result<Task> {
        self.edit(id, |task| {
            task.settled = settled;
            if let Some(value) = unread {
                task.unread = value;
            }
            Ok(())
        })
        .await
    }

    /// 软删除会话，并在同一事务里物理删除它的赞/踩评价。
    /// 撤销删除只恢复会话本身，评价不会回来（产品决定）。
    pub async fn delete_task(&self, id: Uuid) -> Result<()> {
        let mut tx = self.write().await?;
        let (ws, task) = load(&mut tx, id).await?;
        ensure!(!task.state.is_live(), "请先停止会话");
        let child_live: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM session_tasks WHERE workspace=? AND deleted=0 AND json_extract(data,'$.parent_id')=? AND json_extract(data,'$.state') IN ('run','ask','wait'))",
        )
        .bind(ws)
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await?;
        ensure!(!child_live, "请先停止运行中的子会话");
        sqlx::query("UPDATE session_tasks SET deleted=1 WHERE id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM session_feedback WHERE task=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn restore_task(&self, id: Uuid) -> Result<Task> {
        let mut tx = self.write().await?;
        let result = sqlx::query("UPDATE session_tasks SET deleted=0 WHERE deleted=1 AND id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        ensure!(result.rows_affected() == 1, "找不到已删除的会话");
        let (_, task) = load(&mut tx, id).await?;
        tx.commit().await?;
        Ok(task)
    }

    pub async fn archive_task(&self, id: Uuid, suffix: &str) -> Result<Task> {
        self.edit(id, |task| {
            ensure!(!task.state.is_live(), "请先停止会话");
            task.state = TaskState::Closed;
            if !suffix.is_empty() && !task.title.ends_with(suffix) {
                task.title.push_str(suffix);
            }
            Ok(())
        })
        .await
    }

    pub async fn append_workspace_commit(&self, workspace: Uuid, commit: Commit) -> Result<()> {
        self.edit_metadata(workspace, |ws| {
            ws.history.retain(|c| c.sha != commit.sha);
            ws.history.insert(0, commit);
            ws.history.truncate(200);
            Ok(())
        })
        .await
    }

    pub async fn update_context_usage(&self, id: Uuid, usage: ContextUsage) -> Result<Task> {
        self.edit(id, |task| {
            ensure!(
                task.turns
                    .last()
                    .is_some_and(|turn| turn.id == usage.turn_id),
                "上下文统计不属于当前轮次"
            );
            task.context_usage = Some(usage);
            Ok(())
        })
        .await
    }

    pub async fn clear_context_usage(&self, id: Uuid, turn_id: Uuid) -> Result<Task> {
        self.edit(id, |task| {
            ensure!(
                task.turns.last().is_some_and(|turn| turn.id == turn_id),
                "上下文统计不属于当前轮次"
            );
            task.context_usage = None;
            Ok(())
        })
        .await
    }

    pub async fn record_usage(&self, sample: &UsageSample) -> Result<Option<UsageSample>> {
        let mut tx = self.write().await?;
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM session_usage WHERE turn=?)")
                .bind(sample.turn_id)
                .fetch_one(&mut *tx)
                .await?;
        let result = if exists {
            None
        } else {
            Self::insert_usage(&mut tx, sample).await?
        };
        tx.commit().await?;
        Ok(result)
    }

    pub async fn record_codex_usage(
        &self,
        mut sample: UsageSample,
        thread: &str,
        total: providers::TokenCounts,
        last: Option<providers::TokenCounts>,
        resumed: bool,
        first_notification: bool,
    ) -> Result<Option<UsageSample>> {
        let mut tx = self.write().await?;
        let previous: Option<String> = sqlx::query_scalar(
            "SELECT counts FROM session_usage_watermarks WHERE profile=? AND thread=?",
        )
        .bind(sample.profile_id)
        .bind(thread)
        .fetch_optional(&mut *tx)
        .await?;
        let counts = match previous {
            Some(previous) => {
                let previous = from_str(&previous)?;
                match total.delta(previous) {
                    Some(delta) => delta,
                    None if first_notification => last.unwrap_or_default(),
                    None => return Ok(None),
                }
            }
            None if resumed => last.unwrap_or_default(),
            None => total,
        };
        sqlx::query("INSERT INTO session_usage_watermarks(profile,thread,counts) VALUES(?,?,?) ON CONFLICT(profile,thread) DO UPDATE SET counts=excluded.counts")
            .bind(sample.profile_id)
            .bind(thread)
            .bind(to_string(&total)?)
            .execute(&mut *tx)
            .await?;
        sample.tokens_in = counts
            .input
            .saturating_sub(counts.cached)
            .min(u32::MAX.into()) as u32;
        sample.tokens_cached = counts.cached.min(counts.input).min(u32::MAX.into()) as u32;
        sample.tokens_out = counts.output.min(u32::MAX.into()) as u32;
        sample.tokens_cache_write = counts
            .written
            .map(|n| n.min(sample.tokens_in.into()) as u32);
        sample.tokens_reasoning = counts
            .reasoning
            .map(|n| n.min(sample.tokens_out.into()) as u32);
        let result = Self::insert_usage(&mut tx, &sample).await?;
        tx.commit().await?;
        Ok(result)
    }

    async fn insert_usage(db: &mut Db, sample: &UsageSample) -> Result<Option<UsageSample>> {
        if sample.tokens_in == 0 && sample.tokens_cached == 0 && sample.tokens_out == 0 {
            return Ok(None);
        }
        let speed = match sample.speed {
            Speed::Standard => "standard",
            Speed::Fast => "fast",
        };
        let ts = sample.ts.to_rfc3339_opts(SecondsFormat::Millis, true);
        let result = sqlx::query(
            "INSERT INTO session_usage(task,turn,profile,model,ts,tokens_in,tokens_cached,tokens_out,speed) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .bind(sample.task_id)
        .bind(sample.turn_id)
        .bind(sample.profile_id)
        .bind(&sample.model)
        .bind(ts)
        .bind(i64::from(sample.tokens_in) + i64::from(sample.tokens_cached))
        .bind(sample.tokens_cached as i64)
        .bind(sample.tokens_out as i64)
        .bind(speed)
        .execute(&mut *db)
        .await?;
        if sample.tokens_cache_write.is_some() || sample.tokens_reasoning.is_some() {
            sqlx::query(
                "INSERT INTO session_usage_details(sample,cache_write,reasoning) VALUES(?,?,?)",
            )
            .bind(result.last_insert_rowid())
            .bind(sample.tokens_cache_write)
            .bind(sample.tokens_reasoning)
            .execute(db)
            .await?;
        }
        let mut sample = sample.clone();
        sample.id = Some(result.last_insert_rowid().to_string());
        Ok(Some(sample))
    }

    pub async fn list_usage(
        &self,
        since: Option<DateTime<Utc>>,
        profile_id: Option<Uuid>,
    ) -> Result<Vec<UsageSample>> {
        let mut query = sqlx::QueryBuilder::new(
            "SELECT id,task,turn,profile,model,ts,cache_write,reasoning,tokens_in,tokens_cached,tokens_out,speed FROM session_usage LEFT JOIN session_usage_details ON sample=id WHERE 1=1",
        );
        if let Some(since) = since {
            query
                .push(" AND ts>=")
                .push_bind(since.to_rfc3339_opts(SecondsFormat::Millis, true));
        }
        if let Some(profile) = profile_id {
            query.push(" AND profile=").push_bind(profile);
        }
        let rows: Vec<UsageRow> = query
            .push(" ORDER BY ts ASC, id ASC")
            .build_query_as()
            .fetch_all(&self.pool)
            .await?;
        let mut out = Vec::with_capacity(rows.len());
        for (
            id,
            task_id,
            turn_id,
            profile_id,
            model,
            ts,
            tokens_cache_write,
            tokens_reasoning,
            tokens_in,
            tokens_cached,
            tokens_out,
            speed,
        ) in rows
        {
            let Ok(parsed_ts) = DateTime::parse_from_rfc3339(&ts) else {
                continue;
            };
            let speed = if speed == "fast" {
                Speed::Fast
            } else {
                Speed::Standard
            };
            out.push(UsageSample {
                id: Some(id.to_string()),
                task_id,
                turn_id,
                profile_id,
                model,
                ts: parsed_ts.with_timezone(&Utc),
                tokens_cache_write,
                tokens_reasoning,
                tokens_in: tokens_in
                    .saturating_sub(tokens_cached.max(0))
                    .max(0)
                    .min(u32::MAX as i64) as u32,
                tokens_cached: tokens_cached.max(0).min(u32::MAX as i64) as u32,
                tokens_out: tokens_out.max(0).min(u32::MAX as i64) as u32,
                speed,
            });
        }
        Ok(out)
    }

    pub async fn import_task(&self, workspace: Uuid, task: Task) -> Result<Task> {
        let mut tx = self.write().await?;
        let _ = metadata(&mut tx, workspace).await?;
        insert(&mut tx, workspace, &task).await?;
        tx.commit().await?;
        Ok(task)
    }

    pub async fn referenced_snapshots(&self) -> Result<std::collections::HashSet<String>> {
        let mut refs = std::collections::HashSet::new();
        let rows: Vec<String> = sqlx::query_scalar("SELECT data FROM session_snapshots")
            .fetch_all(&self.pool)
            .await?;
        for raw in rows {
            if let Ok(val) = from_str::<Value>(&raw) {
                if let Some(r) = val["reference"].as_str() {
                    refs.insert(r.to_owned());
                } else if let Some(r) = val.as_str() {
                    refs.insert(r.to_owned());
                }
            }
        }
        Ok(refs)
    }

    pub async fn attachment_stats(&self) -> Result<(usize, u64, Vec<(Uuid, u64)>)> {
        let rows: Vec<(Uuid, i64, String)> =
            sqlx::query_as("SELECT id, length(content), created FROM session_attachments")
                .fetch_all(&self.pool)
                .await?;
        let count = rows.len();
        let mut total_bytes = 0u64;
        let mut items = Vec::with_capacity(count);
        let cutoff = Utc::now() - chrono::Duration::hours(1);
        for (id, len, created) in rows {
            let size = len.max(0) as u64;
            total_bytes = total_bytes.saturating_add(size);
            let is_old = DateTime::parse_from_rfc3339(&created)
                .map(|dt| dt.with_timezone(&Utc) < cutoff)
                .unwrap_or(false);
            if is_old {
                items.push((id, size));
            }
        }
        Ok((count, total_bytes, items))
    }

    pub async fn referenced_attachment_ids(&self) -> Result<std::collections::HashSet<Uuid>> {
        let mut ids = std::collections::HashSet::new();
        let collect = |refs: &[Reference], out: &mut std::collections::HashSet<Uuid>| {
            for r in refs {
                if let Reference::Attachment { id, .. } = r {
                    out.insert(*id);
                }
            }
        };
        let task_rows: Vec<String> = sqlx::query_scalar("SELECT data FROM session_tasks")
            .fetch_all(&self.pool)
            .await?;
        for raw in task_rows {
            if let Ok(task) = from_str::<Task>(&raw) {
                collect(&task.refs, &mut ids);
                for q in &task.queue {
                    collect(&q.refs, &mut ids);
                }
                for t in &task.turns {
                    collect(&t.refs, &mut ids);
                }
            }
        }
        let turn_rows: Vec<String> = sqlx::query_scalar("SELECT data FROM session_turns")
            .fetch_all(&self.pool)
            .await?;
        for raw in turn_rows {
            if let Ok(t) = from_str::<Turn>(&raw) {
                collect(&t.refs, &mut ids);
            }
        }
        Ok(ids)
    }

    pub async fn delete_attachments(&self, ids: &[Uuid]) -> Result<(usize, u64)> {
        if ids.is_empty() {
            return Ok((0, 0));
        }
        let mut tx = self.write().await?;
        let mut removed = 0usize;
        let mut reclaimed = 0u64;
        for id in ids {
            let size: Option<i64> =
                sqlx::query_scalar("SELECT length(content) FROM session_attachments WHERE id=?")
                    .bind(id)
                    .fetch_optional(&mut *tx)
                    .await?;
            if let Some(bytes) = size {
                sqlx::query("DELETE FROM session_attachments WHERE id=?")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
                removed += 1;
                reclaimed = reclaimed.saturating_add(bytes.max(0) as u64);
            }
        }
        tx.commit().await?;
        Ok((removed, reclaimed))
    }

    pub async fn vacuum_and_check(&self) -> Result<(bool, String)> {
        let check: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&self.pool)
            .await?;
        let ok = check.eq_ignore_ascii_case("ok");
        if ok {
            sqlx::query("VACUUM").execute(&self.pool).await?;
        }
        Ok((ok, check))
    }
}

async fn check_inactive(db: &mut Db, id: Uuid) -> Result<()> {
    let busy: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM session_tasks WHERE deleted=0 AND json_extract(data,'$.state') IN ('run','ask','wait') AND json_extract(data,'$.profile_id')=?)").bind(id.to_string()).fetch_one(db).await?;
    ensure!(!busy, "运行或排队中的账号不可修改");
    Ok(())
}

async fn load_profile(db: &mut Db, id: Uuid) -> Result<ProviderProfile> {
    let data: String = sqlx::query_scalar("SELECT data FROM session_profiles WHERE id=?")
        .bind(id)
        .fetch_one(db)
        .await
        .context("账号不存在")?;
    Ok(from_str(&data)?)
}

async fn metadata(db: &mut Db, id: Uuid) -> Result<Workspace> {
    let data: String = sqlx::query_scalar("SELECT data FROM session_workspaces WHERE id=?")
        .bind(id)
        .fetch_one(db)
        .await
        .context("工作区不存在")?;
    Ok(from_str(&data)?)
}

async fn load_workspace(db: &mut Db, id: Uuid) -> Result<Workspace> {
    let mut ws = metadata(db, id).await?;
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT data FROM session_tasks WHERE workspace=? AND deleted=0 ORDER BY rowid DESC",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    for row in rows {
        let mut t: Task = from_str(&row)?;
        ledger::hydrate(db, &mut t, None).await?;
        ws.tasks.push(t);
    }
    Ok(ws)
}

async fn load(db: &mut Db, id: Uuid) -> Result<(Uuid, Task)> {
    let (ws, mut t) = load_head(db, id).await?;
    ledger::hydrate(db, &mut t, None).await?;
    Ok((ws, t))
}

async fn load_head(db: &mut Db, id: Uuid) -> Result<(Uuid, Task)> {
    let (ws, data): (Uuid, String) =
        sqlx::query_as("SELECT workspace,data FROM session_tasks WHERE id=? AND deleted=0")
            .bind(id)
            .fetch_one(db)
            .await
            .context("会话不存在")?;
    let task: Task = from_str(&data)?;
    ensure!(id == task.id, "会话标识不一致");
    Ok((ws, task))
}

async fn insert(db: &mut Db, workspace: Uuid, task: &Task) -> Result<()> {
    sqlx::query("INSERT INTO session_tasks(id,workspace,data) VALUES(?,?,?)")
        .bind(task.id)
        .bind(workspace)
        .bind(to_string(task)?)
        .execute(&mut *db)
        .await?;
    if task.turns.len() > 1 {
        save(db, &mut task.clone()).await?;
    }
    Ok(())
}

async fn save(db: &mut Db, task: &mut Task) -> Result<()> {
    ledger::archive(db, task).await?;
    let mut history = std::mem::take(&mut task.turns);
    if let Some(last) = history.pop() {
        task.turns.push(last)
    }
    let outcome = save_head(db, task).await;
    history.append(&mut task.turns);
    task.turns = history;
    outcome
}

async fn save_head(db: &mut Db, task: &mut Task) -> Result<()> {
    task.updated_at = Utc::now();
    let result=sqlx::query("UPDATE session_tasks SET data=?, waiting=CASE WHEN ? THEN coalesce(waiting,(SELECT coalesce(max(waiting),0)+1 FROM session_tasks)) END WHERE id=? AND deleted=0").bind(to_string(task)?).bind(task.state==TaskState::Wait).bind(task.id).execute(db).await?;
    ensure!(result.rows_affected() == 1, "会话已失效");
    Ok(())
}

fn draft() -> Task {
    Task {
        id: Uuid::new_v4(),
        updated_at: Utc::now(),
        title: "新会话".into(),
        branch: String::new(),
        dir: TaskDir::Tree,
        state: TaskState::Draft,
        profile_id: None,
        model: None,
        effort: None,
        mode: ApprovalMode::Auto,
        group: TaskGroup::Today,
        unread: false,
        settled: false,
        parent_turn_id: None,
        parent_id: None,
        kind: TaskKind::Root,
        elapsed: 0,
        started_at: None,
        context_usage: None,
        has_earlier: None,
        turns: vec![],
        files: vec![],
        log: vec![],
        draft: String::new(),
        refs: vec![],
        queue: vec![],
        commit_draft: String::new(),
        terminal: vec![],
    }
}

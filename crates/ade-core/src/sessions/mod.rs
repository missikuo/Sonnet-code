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
pub use engine::*;
#[cfg(test)]
mod tests;

#[derive(Clone)]
pub struct SessionStore {
    pool: SqlitePool,
    #[cfg(windows)]
    _owner: std::sync::Arc<std::fs::File>,
}

type Db = SqliteConnection;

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
        sqlx::raw_sql("
            CREATE TABLE IF NOT EXISTS session_workspaces(id BLOB PRIMARY KEY, path TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS session_tasks(id BLOB PRIMARY KEY, workspace BLOB NOT NULL REFERENCES session_workspaces(id), data TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, waiting INTEGER);
            CREATE INDEX IF NOT EXISTS session_workspace_tasks ON session_tasks(workspace,deleted,waiting);
            CREATE TABLE IF NOT EXISTS session_profiles(id BLOB PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS session_settings(key TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS session_approvals(task BLOB NOT NULL, turn BLOB NOT NULL, request TEXT NOT NULL, PRIMARY KEY(task,turn,request));
            CREATE TABLE IF NOT EXISTS session_snapshots(task BLOB NOT NULL, turn BLOB NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task,turn));
            CREATE TABLE IF NOT EXISTS session_usage(id INTEGER PRIMARY KEY AUTOINCREMENT, task BLOB NOT NULL, turn BLOB NOT NULL, profile BLOB NOT NULL, model TEXT NOT NULL, ts TEXT NOT NULL, cost_usd REAL, tokens_in INTEGER NOT NULL, tokens_cached INTEGER NOT NULL, tokens_out INTEGER NOT NULL, speed TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS session_usage_ts ON session_usage(ts);
        ").execute(&mut *tx).await?;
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
            sqlx::query("INSERT INTO session_workspaces VALUES(?,?,?)")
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
        let ids = sqlx::query_scalar("SELECT id FROM session_workspaces ORDER BY rowid")
            .fetch_all(&mut *tx)
            .await?;
        let mut result = Vec::new();
        for id in ids {
            result.push(load_workspace(&mut tx, id).await?);
        }
        tx.commit().await?;
        Ok(result)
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
        let task = draft();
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

    pub async fn record_usage(&self, sample: &UsageSample) -> Result<()> {
        let speed = match sample.speed {
            Speed::Standard => "standard",
            Speed::Fast => "fast",
        };
        let ts = sample.ts.to_rfc3339_opts(SecondsFormat::Millis, true);
        sqlx::query(
            "INSERT INTO session_usage(task,turn,profile,model,ts,cost_usd,tokens_in,tokens_cached,tokens_out,speed) VALUES(?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(sample.task_id)
        .bind(sample.turn_id)
        .bind(sample.profile_id)
        .bind(&sample.model)
        .bind(ts)
        .bind(sample.cost_usd)
        .bind(sample.tokens_in as i64)
        .bind(sample.tokens_cached as i64)
        .bind(sample.tokens_out as i64)
        .bind(speed)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_usage(
        &self,
        since: Option<DateTime<Utc>>,
        profile_id: Option<Uuid>,
    ) -> Result<Vec<UsageSample>> {
        let rows: Vec<(Uuid, Uuid, Uuid, String, String, Option<f64>, i64, i64, i64, String)> =
            match (since, profile_id) {
                (Some(s), Some(p)) => {
                    let s = s.to_rfc3339_opts(SecondsFormat::Millis, true);
                    sqlx::query_as("SELECT task,turn,profile,model,ts,cost_usd,tokens_in,tokens_cached,tokens_out,speed FROM session_usage WHERE ts>=? AND profile=? ORDER BY ts ASC, id ASC LIMIT 10000")
                        .bind(s)
                        .bind(p)
                        .fetch_all(&self.pool)
                        .await?
                }
                (Some(s), None) => {
                    let s = s.to_rfc3339_opts(SecondsFormat::Millis, true);
                    sqlx::query_as("SELECT task,turn,profile,model,ts,cost_usd,tokens_in,tokens_cached,tokens_out,speed FROM session_usage WHERE ts>=? ORDER BY ts ASC, id ASC LIMIT 10000")
                        .bind(s)
                        .fetch_all(&self.pool)
                        .await?
                }
                (None, Some(p)) => {
                    sqlx::query_as("SELECT task,turn,profile,model,ts,cost_usd,tokens_in,tokens_cached,tokens_out,speed FROM session_usage WHERE profile=? ORDER BY ts ASC, id ASC LIMIT 10000")
                        .bind(p)
                        .fetch_all(&self.pool)
                        .await?
                }
                (None, None) => {
                    sqlx::query_as("SELECT task,turn,profile,model,ts,cost_usd,tokens_in,tokens_cached,tokens_out,speed FROM session_usage ORDER BY ts ASC, id ASC LIMIT 10000")
                        .fetch_all(&self.pool)
                        .await?
                }
            };
        let mut out = Vec::with_capacity(rows.len());
        for (
            task_id,
            turn_id,
            profile_id,
            model,
            ts,
            cost_usd,
            tokens_in,
            tokens_cached,
            tokens_out,
            speed,
        ) in rows
        {
            let parsed_ts = DateTime::parse_from_rfc3339(&ts)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now());
            let speed = if speed == "fast" {
                Speed::Fast
            } else {
                Speed::Standard
            };
            out.push(UsageSample {
                task_id,
                turn_id,
                profile_id,
                model,
                ts: parsed_ts,
                cost_usd,
                tokens_in: tokens_in.max(0).min(u32::MAX as i64) as u32,
                tokens_cached: tokens_cached.max(0).min(u32::MAX as i64) as u32,
                tokens_out: tokens_out.max(0).min(u32::MAX as i64) as u32,
                speed,
            });
        }
        Ok(out)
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
    .fetch_all(db)
    .await?;
    for row in rows {
        ws.tasks.push(from_str(&row)?);
    }
    Ok(ws)
}

async fn load(db: &mut Db, id: Uuid) -> Result<(Uuid, Task)> {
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
        .execute(db)
        .await?;
    Ok(())
}

async fn save(db: &mut Db, task: &mut Task) -> Result<()> {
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
        parent_id: None,
        kind: TaskKind::Root,
        elapsed: 0,
        started_at: None,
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

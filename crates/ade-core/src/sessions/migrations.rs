//! 会话数据库的版本化迁移。
//!
//! 版本号存放在 SQLite 的 `PRAGMA user_version`。`run` 里的 `match` 按顺序列出升级步骤：
//! 第 i 步把数据库从版本 i 升到 i + 1。规则：
//! - 已发布的步骤永远不要修改，只能在末尾追加新步骤；
//! - 每一步都在 `SessionStore::open` 的同一个写事务里执行，失败整体回滚；
//! - 数据库版本高于本程序支持的版本时拒绝打开，避免旧版本写坏新数据。

use super::*;

/// 当前程序支持的最新数据库版本。
pub(super) const LATEST: i64 = 4;

pub(super) async fn run(tx: &mut Db) -> Result<()> {
    let current = version(tx).await?;
    ensure!(
        current <= LATEST,
        "会话数据库版本为 {current}，高于当前程序支持的 {LATEST}，请升级 Sonnet 后再打开"
    );
    for from in current..LATEST {
        match from {
            0 => v1_baseline(tx).await?,
            1 => v2_turn_feedback(tx).await?,
            2 => v3_feedback_cascade(tx).await?,
            3 => v4_workspace_removed(tx).await?,
            _ => unreachable!("缺少数据库迁移步骤 {from} -> {}", from + 1),
        }
        let set = format!("PRAGMA user_version = {}", from + 1);
        sqlx::raw_sql(&set).execute(&mut *tx).await?;
    }
    Ok(())
}

pub(super) async fn version(tx: &mut Db) -> Result<i64> {
    Ok(sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(&mut *tx)
        .await?)
}

/// v1：基线结构。
///
/// 引入版本号之前的数据库（user_version = 0）已经有这些表，这里全部使用
/// `IF NOT EXISTS`，所以对旧库和新库都安全；同时完成旧库里多轮次会话的拆分归档。
async fn v1_baseline(tx: &mut Db) -> Result<()> {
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
            CREATE INDEX IF NOT EXISTS session_usage_turn ON session_usage(turn);
            CREATE TABLE IF NOT EXISTS session_usage_details(sample INTEGER PRIMARY KEY REFERENCES session_usage(id) ON DELETE CASCADE, cache_write INTEGER, reasoning INTEGER);
            CREATE TABLE IF NOT EXISTS session_usage_watermarks(profile BLOB NOT NULL, thread TEXT NOT NULL, counts TEXT NOT NULL, PRIMARY KEY(profile,thread));
        ").execute(&mut *tx).await?;
    super::ledger::migrate(tx).await?;
    super::search::migrate(tx).await?;
    Ok(())
}

/// v2：助手回复的本地赞 / 踩，每轮最多一条。
async fn v2_turn_feedback(tx: &mut Db) -> Result<()> {
    sqlx::raw_sql("
            CREATE TABLE IF NOT EXISTS session_feedback(turn BLOB PRIMARY KEY, task BLOB NOT NULL, value TEXT NOT NULL, updated TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS session_feedback_task ON session_feedback(task);
        ").execute(&mut *tx).await?;
    Ok(())
}

/// v3：赞 / 踩随会话级联删除。
///
/// 重建 `session_feedback`，`task` 外键指向 `session_tasks(id) ON DELETE CASCADE`；
/// 只搬运会话仍存在、轮次仍属于该会话（已归档或在当前页）的记录，顺带清掉 v2 时期
/// 回滚 / 删除遗留的孤儿行。
async fn v3_feedback_cascade(tx: &mut Db) -> Result<()> {
    sqlx::raw_sql("
            CREATE TABLE session_feedback_v3(turn BLOB PRIMARY KEY, task BLOB NOT NULL REFERENCES session_tasks(id) ON DELETE CASCADE, value TEXT NOT NULL, updated TEXT NOT NULL);
            INSERT INTO session_feedback_v3(turn,task,value,updated)
                SELECT f.turn,f.task,f.value,f.updated FROM session_feedback f
                WHERE EXISTS(SELECT 1 FROM session_tasks s WHERE s.id=f.task)
                AND (EXISTS(SELECT 1 FROM session_turns h WHERE h.task=f.task AND h.turn=f.turn)
                    OR EXISTS(SELECT 1 FROM session_tasks s, json_each(s.data,'$.turns') AS t
                        WHERE s.id=f.task AND lower(replace(json_extract(t.value,'$.id'),'-',''))=lower(hex(f.turn))));
            DROP TABLE session_feedback;
            ALTER TABLE session_feedback_v3 RENAME TO session_feedback;
            CREATE INDEX IF NOT EXISTS session_feedback_task ON session_feedback(task);
        ").execute(&mut *tx).await?;
    Ok(())
}

/// v4：工作区可以「移除」——只取消登记，不删任何文件，也不删会话记录。
///
/// `removed = 1` 的工作区不再出现在快照、全局搜索与自动化调度里；再次打开同一文件夹时
/// 恢复登记，历史会话原样回来。旧库重放 v1（user_version 被清零）时列可能已存在，所以先查。
async fn v4_workspace_removed(tx: &mut Db) -> Result<()> {
    let exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('session_workspaces') WHERE name='removed'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if exists == 0 {
        sqlx::raw_sql(
            "ALTER TABLE session_workspaces ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;",
        )
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

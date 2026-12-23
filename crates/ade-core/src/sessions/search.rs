use super::*;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct SearchHit {
    pub kind: String,
    pub workspace_id: Uuid,
    #[serde(default)]
    #[ts(optional)]
    pub task_id: Option<Uuid>,
    #[serde(default)]
    #[ts(optional)]
    pub turn_id: Option<Uuid>,
    #[serde(default)]
    #[ts(optional)]
    pub note_id: Option<Uuid>,
    pub title: String,
    pub snippet: String,
    #[serde(default)]
    #[ts(optional)]
    pub ts: Option<String>,
}

fn make_snippet(text: &str, needle: &str) -> String {
    let clean = text.replace(['\r', '\n'], " ");
    let lower = clean.to_lowercase();
    let needle_lower = needle.to_lowercase();
    let start_byte = lower
        .find(&needle_lower)
        .map(|idx| idx.saturating_sub(40))
        .unwrap_or(0);
    let mut start = start_byte;
    while start > 0 && !clean.is_char_boundary(start) {
        start -= 1;
    }
    let end_limit = (start + 160).min(clean.len());
    let mut end = end_limit;
    while end > start && !clean.is_char_boundary(end) {
        end -= 1;
    }
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < clean.len() { "…" } else { "" };
    format!("{prefix}{}{suffix}", clean[start..end].trim())
}

fn fts_phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}

pub(super) async fn migrate(tx: &mut Db) -> Result<()> {
    sqlx::raw_sql(
        "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
            kind UNINDEXED,
            workspace UNINDEXED,
            task UNINDEXED,
            turn UNINDEXED,
            note UNINDEXED,
            settled UNINDEXED,
            title,
            body,
            ts UNINDEXED,
            tokenize='trigram'
        );",
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

pub(super) async fn index_workspace_notes(
    tx: &mut Db,
    workspace_id: Uuid,
    notes: &[Note],
) -> Result<()> {
    sqlx::query("DELETE FROM search_fts WHERE kind='note' AND workspace=?")
        .bind(workspace_id.to_string())
        .execute(&mut *tx)
        .await?;
    for note in notes {
        sqlx::query(
            "INSERT INTO search_fts(kind, workspace, task, turn, note, settled, title, body, ts)
             VALUES('note', ?, '', '', ?, '0', ?, ?, ?)",
        )
        .bind(workspace_id.to_string())
        .bind(note.id.to_string())
        .bind(&note.title)
        .bind(&note.body_md)
        .bind(note.edited_at.to_rfc3339())
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

pub(super) async fn index_task(tx: &mut Db, workspace_id: Uuid, task: &Task) -> Result<()> {
    let tid = task.id.to_string();
    let wid = workspace_id.to_string();
    let settled = if task.settled { "1" } else { "0" };
    sqlx::query("DELETE FROM search_fts WHERE task=?")
        .bind(&tid)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO search_fts(kind, workspace, task, turn, note, settled, title, body, ts)
         VALUES('task', ?, ?, '', '', ?, ?, ?, ?)",
    )
    .bind(&wid)
    .bind(&tid)
    .bind(settled)
    .bind(&task.title)
    .bind(&task.branch)
    .bind(task.updated_at.to_rfc3339())
    .execute(&mut *tx)
    .await?;

    for turn in &task.turns {
        let body = format!("{}\n{}", turn.prompt, turn.reply);
        sqlx::query(
            "INSERT INTO search_fts(kind, workspace, task, turn, note, settled, title, body, ts)
             VALUES('message', ?, ?, ?, '', ?, ?, ?, ?)",
        )
        .bind(&wid)
        .bind(&tid)
        .bind(turn.id.to_string())
        .bind(settled)
        .bind(&task.title)
        .bind(&body)
        .bind(turn.time.to_rfc3339())
        .execute(&mut *tx)
        .await?;
    }

    for commit in &task.log {
        sqlx::query(
            "INSERT INTO search_fts(kind, workspace, task, turn, note, settled, title, body, ts)
             VALUES('commit', ?, ?, '', '', ?, ?, ?, ?)",
        )
        .bind(&wid)
        .bind(&tid)
        .bind(settled)
        .bind(&task.title)
        .bind(&commit.message)
        .bind(commit.time.to_rfc3339())
        .execute(&mut *tx)
        .await?;
    }

    if !task.files.is_empty() {
        let paths = task
            .files
            .iter()
            .map(|f| f.path.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("\n");
        sqlx::query(
            "INSERT INTO search_fts(kind, workspace, task, turn, note, settled, title, body, ts)
             VALUES('file', ?, ?, '', '', ?, ?, ?, ?)",
        )
        .bind(&wid)
        .bind(&tid)
        .bind(settled)
        .bind(&task.title)
        .bind(&paths)
        .bind(task.updated_at.to_rfc3339())
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

impl SessionStore {
    pub async fn rebuild_search_index(&self) -> Result<()> {
        let workspaces = self.workspaces().await?;
        let mut tx = self.write().await?;
        sqlx::query("DELETE FROM search_fts")
            .execute(&mut *tx)
            .await?;
        for ws in workspaces {
            index_workspace_notes(&mut tx, ws.id, &ws.notes).await?;
            for task in &ws.tasks {
                index_task(&mut tx, ws.id, task).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn global_search(
        &self,
        query: &str,
        workspace_id: Option<Uuid>,
        include_settled: bool,
        limit: usize,
    ) -> Result<Vec<SearchHit>> {
        let q = query.trim();
        if q.is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.min(200) as i64;
        let ws_filter = workspace_id.map(|id| id.to_string());
        let settled_max = if include_settled { "1" } else { "0" };

        let rows = if q.chars().count() >= 3 {
            sqlx::query(
                "SELECT kind, workspace, task, turn, note, title, body, ts
                 FROM search_fts
                 WHERE search_fts MATCH ?
                   AND (? IS NULL OR workspace = ?)
                   AND settled <= ?
                 LIMIT ?",
            )
            .bind(fts_phrase(q))
            .bind(&ws_filter)
            .bind(&ws_filter)
            .bind(settled_max)
            .bind(capped)
            .fetch_all(&self.pool)
            .await?
        } else {
            let pattern = format!("%{}%", q.replace('%', "\\%").replace('_', "\\_"));
            sqlx::query(
                "SELECT kind, workspace, task, turn, note, title, body, ts
                 FROM search_fts
                 WHERE (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')
                   AND (? IS NULL OR workspace = ?)
                   AND settled <= ?
                 LIMIT ?",
            )
            .bind(&pattern)
            .bind(&pattern)
            .bind(&ws_filter)
            .bind(&ws_filter)
            .bind(settled_max)
            .bind(capped)
            .fetch_all(&self.pool)
            .await?
        };

        let mut hits = Vec::with_capacity(rows.len());
        for row in rows {
            let kind: String = row.try_get("kind")?;
            let ws_str: String = row.try_get("workspace")?;
            let task_str: String = row.try_get("task")?;
            let turn_str: String = row.try_get("turn")?;
            let note_str: String = row.try_get("note")?;
            let title: String = row.try_get("title")?;
            let body: String = row.try_get("body")?;
            let ts: String = row.try_get("ts")?;
            let source_text = if body.to_lowercase().contains(&q.to_lowercase()) {
                &body
            } else {
                &title
            };
            let snippet = make_snippet(source_text, q);
            hits.push(SearchHit {
                kind,
                workspace_id: Uuid::parse_str(&ws_str)?,
                task_id: (!task_str.is_empty())
                    .then(|| Uuid::parse_str(&task_str))
                    .transpose()?,
                turn_id: (!turn_str.is_empty())
                    .then(|| Uuid::parse_str(&turn_str))
                    .transpose()?,
                note_id: (!note_str.is_empty())
                    .then(|| Uuid::parse_str(&note_str))
                    .transpose()?,
                title,
                snippet,
                ts: (!ts.is_empty()).then_some(ts),
            });
        }
        // 已移除的工作区不出现在搜索结果里（记录仍在，重新添加文件夹即恢复）
        let removed = self.removed_workspace_ids().await?;
        hits.retain(|hit| !removed.contains(&hit.workspace_id));
        Ok(hits)
    }
}

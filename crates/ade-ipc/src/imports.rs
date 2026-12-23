use ade_core::{
    ApprovalMode, Provider, ProviderProfile, TaskDir, TaskGroup, TaskKind, TaskState, Turn,
};
use anyhow::{bail, ensure, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use ts_rs::TS;
use uuid::Uuid;

pub(super) const IMPORTED_MAP_KEY: &str = "imported_sessions";
const MAX_SCAN_DEPTH: usize = 6;
const MAX_FILES_PER_ROOT: usize = 400;
const MAX_MESSAGES_PREVIEW: usize = 120;
const MAX_MESSAGE_CHARS: usize = 12_000;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ExternalSessionSummary {
    pub source_id: String,
    pub provider: Provider,
    pub native_session_id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub model: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
    pub message_count: usize,
    pub preview: String,
    pub path: String,
    pub profile_id: Option<Uuid>,
    pub can_resume_native: bool,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ExternalSessionMessage {
    pub role: String,
    pub text: String,
    pub timestamp: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ExternalSessionDetail {
    pub summary: ExternalSessionSummary,
    pub messages: Vec<ExternalSessionMessage>,
}

struct ParsedSession {
    summary: ExternalSessionSummary,
    messages: Vec<ExternalSessionMessage>,
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

fn is_system_wrapper(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("# AGENTS.md instructions")
        || trimmed.starts_with("<environment_context>")
        || trimmed.starts_with("<INSTRUCTIONS>")
        || trimmed.starts_with("<permissions instructions>")
}

fn extract_text_array(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.to_owned();
    }
    let Some(arr) = content.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for item in arr {
        let kind = item["type"].as_str().unwrap_or("");
        if matches!(kind, "text" | "input_text" | "output_text") {
            if let Some(t) = item["text"].as_str() {
                if !t.trim().is_empty() {
                    parts.push(t);
                }
            }
        }
    }
    parts.join("\n")
}

fn parse_ts(value: Option<&str>) -> Option<DateTime<Utc>> {
    value
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc))
}

fn parse_codex_file(
    path: &Path,
    profile_id: Option<Uuid>,
    imported: &HashSet<String>,
) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut native_id: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut model: Option<String> = None;
    let mut started_at: Option<DateTime<Utc>> = None;
    let mut updated_at: Option<DateTime<Utc>> = None;
    let mut messages: Vec<ExternalSessionMessage> = Vec::new();

    for line in reader.lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let ts = parse_ts(val["timestamp"].as_str());
        if ts.is_some() {
            if started_at.is_none() {
                started_at = ts;
            }
            updated_at = ts;
        }
        match val["type"].as_str() {
            Some("session_meta") => {
                let p = &val["payload"];
                native_id = p["session_id"]
                    .as_str()
                    .or_else(|| p["id"].as_str())
                    .map(str::to_owned);
                cwd = p["cwd"].as_str().map(str::to_owned);
                branch = p["git"]["branch"].as_str().map(str::to_owned);
                if started_at.is_none() {
                    started_at = parse_ts(p["timestamp"].as_str());
                }
            }
            Some("world_state") => {
                if model.is_none() {
                    model = val["payload"]["state"]["collaboration_mode"]["model"]
                        .as_str()
                        .map(str::to_owned);
                }
            }
            Some("turn_context") => {
                if let Some(m) = val["payload"]["model"].as_str() {
                    model = Some(m.to_owned());
                }
            }
            Some("response_item") => {
                let p = &val["payload"];
                if p["type"].as_str() != Some("message") {
                    continue;
                }
                let role = match p["role"].as_str() {
                    Some("user") => "user",
                    Some("assistant") => "assistant",
                    _ => continue,
                };
                let text = extract_text_array(&p["content"]);
                if text.trim().is_empty() || (role == "user" && is_system_wrapper(&text)) {
                    continue;
                }
                messages.push(ExternalSessionMessage {
                    role: role.into(),
                    text: truncate_chars(text.trim(), MAX_MESSAGE_CHARS),
                    timestamp: ts,
                });
            }
            _ => {}
        }
    }

    let native_session_id = native_id.or_else(|| {
        path.file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_owned())
    })?;
    if messages.is_empty() {
        return None;
    }
    let source_id = format!("codex:{native_session_id}");
    let first_user = messages
        .iter()
        .find(|m| m.role == "user")
        .or_else(|| messages.first())
        .map(|m| m.text.lines().next().unwrap_or("").trim())
        .unwrap_or("导入的 Codex 会话");
    let title = truncate_chars(first_user, 48);
    let preview = truncate_chars(first_user, 160);

    Some(ParsedSession {
        summary: ExternalSessionSummary {
            already_imported: imported.contains(&source_id),
            source_id,
            provider: Provider::Codex,
            native_session_id,
            title,
            cwd,
            branch,
            model,
            started_at,
            updated_at: updated_at.or(started_at),
            message_count: messages.len(),
            preview,
            path: path.display().to_string(),
            profile_id,
            can_resume_native: profile_id.is_some(),
        },
        messages,
    })
}

fn parse_pi_file(
    path: &Path,
    profile_id: Option<Uuid>,
    imported: &HashSet<String>,
) -> Option<ParsedSession> {
    let file = File::open(path).ok()?;
    let reader = BufReader::new(file);
    let mut native_id: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut model: Option<String> = None;
    let mut session_name: Option<String> = None;
    let mut started_at: Option<DateTime<Utc>> = None;
    let mut updated_at: Option<DateTime<Utc>> = None;
    let mut messages: Vec<ExternalSessionMessage> = Vec::new();

    for line in reader.lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let ts = parse_ts(val["timestamp"].as_str());
        if ts.is_some() {
            if started_at.is_none() {
                started_at = ts;
            }
            updated_at = ts;
        }
        match val["type"].as_str() {
            Some("session") => {
                native_id = val["id"].as_str().map(str::to_owned);
                cwd = val["cwd"].as_str().map(str::to_owned);
                if started_at.is_none() {
                    started_at = ts;
                }
            }
            Some("model_change") => {
                let provider = val["provider"].as_str();
                let model_id = val["modelId"].as_str();
                model = match (provider, model_id) {
                    (Some(p), Some(m)) => Some(format!("{p}/{m}")),
                    (_, Some(m)) => Some(m.to_owned()),
                    _ => model,
                };
            }
            Some("session_info") => {
                if let Some(name) = val["name"].as_str().filter(|s| !s.trim().is_empty()) {
                    session_name = Some(name.trim().to_owned());
                }
            }
            Some("message") => {
                let msg = &val["message"];
                let role = match msg["role"].as_str() {
                    Some("user") => "user",
                    Some("assistant") => "assistant",
                    _ => continue,
                };
                let text = extract_text_array(&msg["content"]);
                if text.trim().is_empty() {
                    continue;
                }
                messages.push(ExternalSessionMessage {
                    role: role.into(),
                    text: truncate_chars(text.trim(), MAX_MESSAGE_CHARS),
                    timestamp: ts,
                });
            }
            _ => {}
        }
    }

    let native_session_id = native_id?;
    if messages.is_empty() {
        return None;
    }
    let source_id = format!("pi:{native_session_id}");
    let first_user = messages
        .iter()
        .find(|m| m.role == "user")
        .or_else(|| messages.first())
        .map(|m| m.text.lines().next().unwrap_or("").trim())
        .unwrap_or("导入的 Pi 会话");
    let title = truncate_chars(session_name.as_deref().unwrap_or(first_user), 48);
    let preview = truncate_chars(first_user, 160);

    Some(ParsedSession {
        summary: ExternalSessionSummary {
            already_imported: imported.contains(&source_id),
            source_id,
            provider: Provider::Pi,
            native_session_id,
            title,
            cwd,
            branch: None,
            model,
            started_at,
            updated_at: updated_at.or(started_at),
            message_count: messages.len(),
            preview,
            path: path.display().to_string(),
            profile_id,
            can_resume_native: profile_id.is_some(),
        },
        messages,
    })
}

fn collect_jsonl_files(root: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_FILES_PER_ROOT {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES_PER_ROOT {
            break;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_jsonl_files(&path, depth + 1, out);
        } else if meta.is_file() && path.extension().is_some_and(|ext| ext == "jsonl") {
            out.push(path);
        }
    }
}

fn scan_roots(profiles: &[ProviderProfile]) -> Vec<(Provider, PathBuf, Option<Uuid>)> {
    let mut roots = Vec::new();
    for p in profiles {
        match p.provider {
            Provider::Codex => {
                roots.push((
                    Provider::Codex,
                    p.isolated_home.join("sessions"),
                    Some(p.id),
                ));
            }
            Provider::Pi => {
                roots.push((Provider::Pi, p.isolated_home.join("sessions"), Some(p.id)));
                roots.push((
                    Provider::Pi,
                    p.isolated_home.join("agent").join("sessions"),
                    Some(p.id),
                ));
            }
            Provider::Antigravity => {}
        }
    }
    if let Some(home) = env::var_os("USERPROFILE").map(PathBuf::from) {
        roots.push((Provider::Codex, home.join(".codex").join("sessions"), None));
        roots.push((
            Provider::Pi,
            home.join(".pi").join("agent").join("sessions"),
            None,
        ));
    }
    roots
}

fn normalize_cwd(s: &str) -> String {
    let clean = s.trim().replace('/', "\\");
    if cfg!(windows) {
        clean.to_lowercase()
    } else {
        clean
    }
}

fn allowed_root_check(
    target: &Path,
    profiles: &[ProviderProfile],
) -> Result<(Provider, Option<Uuid>)> {
    let canon = target.canonicalize().context("会话文件不存在")?;
    ensure!(
        canon.extension().is_some_and(|e| e == "jsonl"),
        "仅支持导入 JSONL 会话文件"
    );
    for (provider, root, profile_id) in scan_roots(profiles) {
        if let Ok(canon_root) = root.canonicalize() {
            if canon.starts_with(&canon_root) {
                return Ok((provider, profile_id));
            }
        }
    }
    bail!("会话文件路径不在已知的 Agent 会话目录内")
}

pub(super) fn scan_external_sessions(
    profiles: &[ProviderProfile],
    imported: &HashMap<String, Uuid>,
    workspace_path: Option<&Path>,
    limit: usize,
) -> Vec<ExternalSessionSummary> {
    let imported_set: HashSet<String> = imported.keys().cloned().collect();
    let ws_norm = workspace_path.and_then(|p| p.to_str()).map(normalize_cwd);
    let mut seen_paths = HashSet::new();
    let mut results = Vec::new();

    for (provider, root, profile_id) in scan_roots(profiles) {
        if !root.is_dir() {
            continue;
        }
        let mut files = Vec::new();
        collect_jsonl_files(&root, 0, &mut files);
        for file in files {
            let Ok(canon) = file.canonicalize() else {
                continue;
            };
            if !seen_paths.insert(canon) {
                continue;
            }
            let parsed = match provider {
                Provider::Codex => parse_codex_file(&file, profile_id, &imported_set),
                Provider::Pi => parse_pi_file(&file, profile_id, &imported_set),
                Provider::Antigravity => None,
            };
            let Some(session) = parsed else {
                continue;
            };
            if let Some(ref filter) = ws_norm {
                let matches = session
                    .summary
                    .cwd
                    .as_deref()
                    .is_some_and(|c| normalize_cwd(c).starts_with(filter));
                if !matches {
                    continue;
                }
            }
            results.push(session.summary);
        }
    }

    results.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
    results.truncate(limit.clamp(1, 200));
    results
}

pub(super) fn preview_external_session(
    path: &Path,
    profiles: &[ProviderProfile],
    imported: &HashMap<String, Uuid>,
) -> Result<ExternalSessionDetail> {
    let (provider, profile_id) = allowed_root_check(path, profiles)?;
    let imported_set: HashSet<String> = imported.keys().cloned().collect();
    let parsed = match provider {
        Provider::Codex => parse_codex_file(path, profile_id, &imported_set),
        Provider::Pi => parse_pi_file(path, profile_id, &imported_set),
        Provider::Antigravity => bail!("暂不支持直接解析 Antigravity 二进制会话库"),
    }
    .context("无法解析该会话文件或会话不含有效对话")?;
    let mut messages = parsed.messages;
    if messages.len() > MAX_MESSAGES_PREVIEW {
        let drop = messages.len() - MAX_MESSAGES_PREVIEW;
        messages.drain(..drop);
    }
    Ok(ExternalSessionDetail {
        summary: parsed.summary,
        messages,
    })
}

pub(super) fn build_imported_turns(
    parsed: &ExternalSessionDetail,
    profile_id: Uuid,
    model: &str,
) -> Vec<Turn> {
    let mut turns: Vec<Turn> = Vec::new();
    let mut pending_prompt: Option<(String, Option<DateTime<Utc>>)> = None;
    let mut pending_reply: Vec<String> = Vec::new();

    let flush = |turns: &mut Vec<Turn>,
                 pending_prompt: &mut Option<(String, Option<DateTime<Utc>>)>,
                 pending_reply: &mut Vec<String>| {
        if let Some((prompt, ts)) = pending_prompt.take() {
            let reply = pending_reply.join("\n\n");
            pending_reply.clear();
            turns.push(Turn {
                id: Uuid::new_v4(),
                prompt,
                refs: Vec::new(),
                profile_id,
                model: model.to_owned(),
                effort: None,
                time: ts.unwrap_or_else(Utc::now),
                state: TaskState::Done,
                steps: Vec::new(),
                reasoning: None,
                reasoning_ms: None,
                reply,
                command: None,
                planned_file: None,
                changed_files: Vec::new(),
                elapsed: 0,
                denied: false,
                error: None,
                approval: None,
                pending_approvals: Vec::new(),
                proposed_plan: None,
                native_session_id: None,
                snapshot_ref: None,
                end_snapshot_ref: None,
            });
        }
    };

    for msg in &parsed.messages {
        if msg.role == "user" {
            flush(&mut turns, &mut pending_prompt, &mut pending_reply);
            pending_prompt = Some((msg.text.clone(), msg.timestamp));
        } else if msg.role == "assistant" {
            if pending_prompt.is_none() {
                pending_prompt = Some(("[外部会话上下文]".into(), msg.timestamp));
            }
            pending_reply.push(msg.text.clone());
        }
    }
    flush(&mut turns, &mut pending_prompt, &mut pending_reply);

    if parsed.summary.can_resume_native && parsed.summary.profile_id == Some(profile_id) {
        if let Some(last) = turns.last_mut() {
            last.native_session_id = Some(parsed.summary.native_session_id.clone());
        }
    }
    turns
}

pub(super) fn new_imported_task(
    detail: &ExternalSessionDetail,
    profile_id: Uuid,
    model: &str,
) -> ade_core::Task {
    ade_core::Task {
        id: Uuid::new_v4(),
        updated_at: Utc::now(),
        title: detail.summary.title.clone(),
        branch: detail.summary.branch.clone().unwrap_or_default(),
        dir: TaskDir::Current,
        state: TaskState::Done,
        profile_id: Some(profile_id),
        model: Some(model.to_owned()),
        effort: None,
        mode: ApprovalMode::Ask,
        group: TaskGroup::Today,
        unread: false,
        settled: false,
        parent_turn_id: None,
        parent_id: None,
        kind: TaskKind::Root,
        elapsed: 0,
        started_at: detail.summary.started_at,
        context_usage: None,
        has_earlier: None,
        turns: build_imported_turns(detail, profile_id, model),
        files: Vec::new(),
        log: Vec::new(),
        draft: String::new(),
        refs: Vec::new(),
        queue: Vec::new(),
        commit_draft: String::new(),
        terminal: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_codex_and_pi_transcripts_and_pairs_turns() {
        let dir = TempDir::new().unwrap();
        let codex_file = dir.path().join("rollout-1.jsonl");
        let codex_raw = [
            r#"{"timestamp":"2026-12-22T01:00:00Z","type":"session_meta","payload":{"session_id":"cx-1","cwd":"C:\\repo","git":{"branch":"feat/x"}}}"#,
            r##"{"timestamp":"2026-12-22T01:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions\nignore"}]}}"##,
            r#"{"timestamp":"2026-12-22T01:00:02Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Explain borrow checker"}]}}"#,
            r#"{"timestamp":"2026-12-22T01:00:05Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"It tracks lifetimes."}]}}"#,
        ]
        .join("\n");
        fs::write(&codex_file, codex_raw).unwrap();

        let imported = HashSet::new();
        let pid = Uuid::new_v4();
        let parsed = parse_codex_file(&codex_file, Some(pid), &imported).unwrap();
        assert_eq!(parsed.summary.native_session_id, "cx-1");
        assert_eq!(parsed.summary.branch.as_deref(), Some("feat/x"));
        assert_eq!(parsed.summary.message_count, 2);
        assert_eq!(parsed.summary.title, "Explain borrow checker");

        let detail = ExternalSessionDetail {
            summary: parsed.summary,
            messages: parsed.messages,
        };
        let same_profile_turns = build_imported_turns(&detail, pid, "gpt-6");
        assert_eq!(same_profile_turns.len(), 1);
        assert_eq!(same_profile_turns[0].reply, "It tracks lifetimes.");
        assert_eq!(
            same_profile_turns[0].native_session_id.as_deref(),
            Some("cx-1")
        );

        let other_profile_turns = build_imported_turns(&detail, Uuid::new_v4(), "gpt-6");
        assert!(other_profile_turns[0].native_session_id.is_none());

        let pi_file = dir.path().join("pi-1.jsonl");
        let pi_raw = [
            r#"{"type":"session","id":"pi-1","timestamp":"2026-12-22T02:00:00Z","cwd":"C:\\repo"}"#,
            r#"{"type":"model_change","provider":"openai-codex","modelId":"gpt-6.3"}"#,
            r#"{"type":"session_info","name":"UI Alignment"}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:01Z","message":{"role":"user","content":[{"type":"text","text":"Fix spacing"}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:03Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"Done."}]}}"#,
        ]
        .join("\n");
        fs::write(&pi_file, pi_raw).unwrap();

        let pi_parsed = parse_pi_file(&pi_file, None, &imported).unwrap();
        assert_eq!(pi_parsed.summary.source_id, "pi:pi-1");
        assert_eq!(pi_parsed.summary.title, "UI Alignment");
        assert_eq!(
            pi_parsed.summary.model.as_deref(),
            Some("openai-codex/gpt-6.3")
        );
        assert_eq!(pi_parsed.messages[1].text, "Done.");
    }
}

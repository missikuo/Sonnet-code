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
    /// 这条助手消息所在推理段的可读推理文本（Codex reasoning 摘要 / Pi thinking 块）。
    /// 只在后端导入时使用：不进 JSON，也不进 TS 绑定，预览界面不展示。
    #[serde(skip)]
    #[ts(skip)]
    pub reasoning: Option<String>,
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

/// Pi 助手消息里的 thinking 块（`{"type":"thinking","thinking":"…"}`），按出现顺序拼接；
/// 被提供方加密 / 隐去的块（没有可读文本）跳过。
fn extract_thinking_array(content: &Value) -> String {
    let Some(arr) = content.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for item in arr {
        if item["type"].as_str() != Some("thinking") || item["redacted"].as_bool() == Some(true) {
            continue;
        }
        if let Some(t) = item["thinking"].as_str() {
            if !t.trim().is_empty() {
                parts.push(t.trim());
            }
        }
    }
    parts.join("\n\n")
}

/// Codex rollout 的 `response_item` / `reasoning`：优先取 `summary[].text`（summary_text），
/// 没有摘要时退回明文 `content[].text`（reasoning_text）；只有 encrypted_content 时为空。
fn extract_codex_reasoning(payload: &Value) -> String {
    let collect = |value: &Value| -> Vec<String> {
        value
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item["text"].as_str())
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let summary = collect(&payload["summary"]);
    if !summary.is_empty() {
        return summary.join("\n\n");
    }
    collect(&payload["content"]).join("\n\n")
}

/// 按出现顺序收集对话消息，并把推理文本挂到同一轮的助手消息上：
/// 推理先暂存，下一条有正文的助手消息带走它；一轮里只有工具调用、没有正文时，
/// 在下一条用户消息（或文件结束）前挂到本轮最后一条助手消息上，没有就补一条空正文的助手消息。
#[derive(Default)]
struct MessageCollector {
    messages: Vec<ExternalSessionMessage>,
    pending_reasoning: Vec<String>,
}

impl MessageCollector {
    fn reasoning(&mut self, text: &str) {
        let text = text.trim();
        if !text.is_empty() {
            self.pending_reasoning.push(text.to_owned());
        }
    }

    fn take_reasoning(&mut self) -> Option<String> {
        if self.pending_reasoning.is_empty() {
            return None;
        }
        let joined = self.pending_reasoning.join("\n\n");
        self.pending_reasoning.clear();
        Some(truncate_chars(&joined, MAX_MESSAGE_CHARS))
    }

    fn flush_reasoning(&mut self, ts: Option<DateTime<Utc>>) {
        let Some(reasoning) = self.take_reasoning() else {
            return;
        };
        match self.messages.last_mut() {
            Some(last) if last.role == "assistant" => {
                last.reasoning = Some(match last.reasoning.take() {
                    Some(prev) => {
                        truncate_chars(&format!("{prev}\n\n{reasoning}"), MAX_MESSAGE_CHARS)
                    }
                    None => reasoning,
                });
            }
            _ => self.messages.push(ExternalSessionMessage {
                role: "assistant".into(),
                text: String::new(),
                timestamp: ts,
                reasoning: Some(reasoning),
            }),
        }
    }

    fn user(&mut self, text: &str, ts: Option<DateTime<Utc>>) {
        self.flush_reasoning(ts);
        self.messages.push(ExternalSessionMessage {
            role: "user".into(),
            text: truncate_chars(text.trim(), MAX_MESSAGE_CHARS),
            timestamp: ts,
            reasoning: None,
        });
    }

    fn assistant(&mut self, text: &str, ts: Option<DateTime<Utc>>) {
        if text.trim().is_empty() {
            return;
        }
        let reasoning = self.take_reasoning();
        self.messages.push(ExternalSessionMessage {
            role: "assistant".into(),
            text: truncate_chars(text.trim(), MAX_MESSAGE_CHARS),
            timestamp: ts,
            reasoning,
        });
    }

    fn finish(mut self) -> Vec<ExternalSessionMessage> {
        let ts = self.messages.last().and_then(|m| m.timestamp);
        self.flush_reasoning(ts);
        self.messages
    }
}

/// 有正文的消息数（只带推理、没有正文的占位助手消息不计）。
fn visible_message_count(messages: &[ExternalSessionMessage]) -> usize {
    messages.iter().filter(|m| !m.text.is_empty()).count()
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
    let mut collector = MessageCollector::default();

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
                match p["type"].as_str() {
                    // 推理条目：只用 response_item 里的摘要；event_msg/agent_reasoning 是同一内容的流式副本，忽略。
                    Some("reasoning") => collector.reasoning(&extract_codex_reasoning(p)),
                    Some("message") => {
                        let text = extract_text_array(&p["content"]);
                        match p["role"].as_str() {
                            Some("user") => {
                                if !text.trim().is_empty() && !is_system_wrapper(&text) {
                                    collector.user(&text, ts);
                                }
                            }
                            Some("assistant") => collector.assistant(&text, ts),
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    let messages = collector.finish();
    let native_session_id = native_id.or_else(|| {
        path.file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_owned())
    })?;
    if visible_message_count(&messages) == 0 {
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
            message_count: visible_message_count(&messages),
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
    let mut collector = MessageCollector::default();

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
                let text = extract_text_array(&msg["content"]);
                match msg["role"].as_str() {
                    Some("user") => {
                        if !text.trim().is_empty() {
                            collector.user(&text, ts);
                        }
                    }
                    Some("assistant") => {
                        collector.reasoning(&extract_thinking_array(&msg["content"]));
                        collector.assistant(&text, ts);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    let messages = collector.finish();
    let native_session_id = native_id?;
    if visible_message_count(&messages) == 0 {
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
            message_count: visible_message_count(&messages),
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
        let global_pi = home.join(".pi").join("agent").join("sessions");
        // 「使用本机 Pi 配置」的账号已经扫描这个目录，避免同一会话出现两次。
        if !roots.iter().any(|(provider, root, _)| {
            *provider == Provider::Pi
                && root.as_os_str().eq_ignore_ascii_case(global_pi.as_os_str())
        }) {
            roots.push((Provider::Pi, global_pi, None));
        }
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

/// 完整读取一个外部会话（导入用）：保留全部消息与推理。
pub(super) fn load_external_session(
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
    Ok(ExternalSessionDetail {
        summary: parsed.summary,
        messages: parsed.messages,
    })
}

/// 预览：只返回有正文的最近 MAX_MESSAGES_PREVIEW 条消息。
pub(super) fn preview_external_session(
    path: &Path,
    profiles: &[ProviderProfile],
    imported: &HashMap<String, Uuid>,
) -> Result<ExternalSessionDetail> {
    let detail = load_external_session(path, profiles, imported)?;
    let mut messages: Vec<_> = detail
        .messages
        .into_iter()
        .filter(|m| !m.text.is_empty())
        .collect();
    if messages.len() > MAX_MESSAGES_PREVIEW {
        let drop = messages.len() - MAX_MESSAGES_PREVIEW;
        messages.drain(..drop);
    }
    Ok(ExternalSessionDetail {
        summary: detail.summary,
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
    let mut pending_reasoning: Vec<String> = Vec::new();

    let flush = |turns: &mut Vec<Turn>,
                 pending_prompt: &mut Option<(String, Option<DateTime<Utc>>)>,
                 pending_reply: &mut Vec<String>,
                 pending_reasoning: &mut Vec<String>| {
        if let Some((prompt, ts)) = pending_prompt.take() {
            let reply = pending_reply.join("\n\n");
            pending_reply.clear();
            // 外部会话没有推理计时，reasoning_ms 留空（界面不显示用时）。
            let reasoning = (!pending_reasoning.is_empty()).then(|| pending_reasoning.join("\n\n"));
            pending_reasoning.clear();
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
                reasoning,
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
            flush(
                &mut turns,
                &mut pending_prompt,
                &mut pending_reply,
                &mut pending_reasoning,
            );
            pending_prompt = Some((msg.text.clone(), msg.timestamp));
        } else if msg.role == "assistant" {
            if pending_prompt.is_none() {
                pending_prompt = Some(("[外部会话上下文]".into(), msg.timestamp));
            }
            if !msg.text.is_empty() {
                pending_reply.push(msg.text.clone());
            }
            if let Some(r) = msg.reasoning.as_ref().filter(|r| !r.is_empty()) {
                pending_reasoning.push(r.clone());
            }
        }
    }
    flush(
        &mut turns,
        &mut pending_prompt,
        &mut pending_reply,
        &mut pending_reasoning,
    );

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

    #[test]
    fn codex_reasoning_summaries_become_turn_reasoning() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("rollout-2.jsonl");
        let raw = [
            r#"{"timestamp":"2026-12-22T01:00:00Z","type":"session_meta","payload":{"id":"cx-2","cwd":"C:\\repo"}}"#,
            r#"{"timestamp":"2026-12-22T01:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Rename the crate"}]}}"#,
            r#"{"timestamp":"2026-12-22T01:00:02Z","type":"event_msg","payload":{"type":"agent_reasoning","text":"**Planning rename** duplicate stream copy"}}"#,
            r#"{"timestamp":"2026-12-22T01:00:02Z","type":"response_item","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"**Planning rename**\n\nFind every Cargo.toml first."}],"content":null,"encrypted_content":"gAAA"}}"#,
            r#"{"timestamp":"2026-12-22T01:00:03Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{}","call_id":"c1"}}"#,
            r#"{"timestamp":"2026-12-22T01:00:04Z","type":"response_item","payload":{"type":"reasoning","summary":[],"content":null,"encrypted_content":"gAAB"}}"#,
            r#"{"timestamp":"2026-12-22T01:00:05Z","type":"response_item","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"Two manifests to update."}]}}"#,
            r#"{"timestamp":"2026-12-22T01:00:06Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Renamed."}]}}"#,
            r#"{"timestamp":"2026-12-22T01:01:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Run tests"}]}}"#,
            r#"{"timestamp":"2026-12-22T01:01:01Z","type":"response_item","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"Only a tool call this time."}]}}"#,
            r#"{"timestamp":"2026-12-22T01:01:02Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{}","call_id":"c2"}}"#,
            r#"{"timestamp":"2026-12-22T01:02:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Thanks"}]}}"#,
            r#"{"timestamp":"2026-12-22T01:02:01Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Welcome."}]}}"#,
        ]
        .join("\n");
        fs::write(&file, raw).unwrap();

        let parsed = parse_codex_file(&file, None, &HashSet::new()).unwrap();
        // 只带推理的占位助手消息不计入条数
        assert_eq!(parsed.summary.message_count, 5);
        let detail = ExternalSessionDetail {
            summary: parsed.summary,
            messages: parsed.messages,
        };
        let turns = build_imported_turns(&detail, Uuid::new_v4(), "gpt-6");
        assert_eq!(turns.len(), 3);
        assert_eq!(
            turns[0].reasoning.as_deref(),
            Some("**Planning rename**\n\nFind every Cargo.toml first.\n\nTwo manifests to update.")
        );
        assert_eq!(turns[0].reply, "Renamed.");
        assert!(turns[0].reasoning_ms.is_none());
        assert_eq!(
            turns[1].reasoning.as_deref(),
            Some("Only a tool call this time.")
        );
        assert_eq!(turns[1].reply, "");
        assert!(turns[2].reasoning.is_none());

        // 推理只在后端使用：不进 JSON（预览接口返回的结构不变）
        let json = serde_json::to_value(&detail.messages[1]).unwrap();
        assert!(json.get("reasoning").is_none());
    }

    #[test]
    fn pi_thinking_blocks_become_turn_reasoning() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("pi-2.jsonl");
        let raw = [
            r#"{"type":"session","id":"pi-2","timestamp":"2026-12-22T02:00:00Z","cwd":"C:\\repo"}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:01Z","message":{"role":"user","content":[{"type":"text","text":"Fix spacing"}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:02Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"Check tokens.css first."},{"type":"toolCall","id":"t1","name":"read","arguments":{}}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:03Z","message":{"role":"toolResult","toolCallId":"t1","content":[{"type":"text","text":"file body"}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:00:04Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"","redacted":true},{"type":"thinking","thinking":"Gap should be 8px."},{"type":"text","text":"Done."}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:01:00Z","message":{"role":"user","content":[{"type":"text","text":"Thanks"}]}}"#,
            r#"{"type":"message","timestamp":"2026-12-22T02:01:01Z","message":{"role":"assistant","content":[{"type":"text","text":"Welcome."}]}}"#,
        ]
        .join("\n");
        fs::write(&file, raw).unwrap();

        let parsed = parse_pi_file(&file, None, &HashSet::new()).unwrap();
        assert_eq!(parsed.summary.message_count, 4);
        let detail = ExternalSessionDetail {
            summary: parsed.summary,
            messages: parsed.messages,
        };
        let turns = build_imported_turns(&detail, Uuid::new_v4(), "pi");
        assert_eq!(turns.len(), 2);
        assert_eq!(
            turns[0].reasoning.as_deref(),
            Some("Check tokens.css first.\n\nGap should be 8px.")
        );
        assert_eq!(turns[0].reply, "Done.");
        assert!(turns[1].reasoning.is_none());
    }
}

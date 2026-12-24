mod acp;
mod codex;
mod elicitation;
mod launch;
mod pi;
#[cfg(test)]
mod tests;

use crate::{InputOption, InputQuestion};
use anyhow::{ensure, Context, Result};
pub use launch::{agy_data_dir, pi_agent_dir, pi_cli_script, resolve_pi_agent_dir, LaunchSpec};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Codex,
    Antigravity,
    Pi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Auto,
    Ask,
    ReadOnly,
    Plan,
    /// 完全访问：Codex 关闭沙箱；ACP / Pi 的工具审批一律自动放行。
    FullAccess,
}

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub provider: ProviderKind,
    pub model: String,
    pub effort: Option<String>,
    pub cwd: PathBuf,
    pub isolated_home: PathBuf,
    /// 直接使用本机 CLI 配置（目前仅 Pi）：不改写 HOME，也不清理环境变量。
    pub system_config: bool,
    pub mode: Mode,
    pub native_session_id: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum UsageScope {
    Turn,
    ThreadTotal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct TokenCounts {
    pub input: u64,
    pub cached: u64,
    pub output: u64,
    pub written: Option<u64>,
    pub reasoning: Option<u64>,
}

impl TokenCounts {
    pub fn delta(self, previous: Self) -> Option<Self> {
        Some(Self {
            input: self.input.checked_sub(previous.input)?,
            cached: self.cached.checked_sub(previous.cached)?,
            output: self.output.checked_sub(previous.output)?,
            written: self
                .written
                .zip(previous.written)
                .and_then(|(a, b)| a.checked_sub(b)),
            reasoning: self
                .reasoning
                .zip(previous.reasoning)
                .and_then(|(a, b)| a.checked_sub(b)),
        })
    }
}

#[derive(Debug, PartialEq)]
pub enum Effect {
    Send(Value),
    Ready,
    NativeSessionId(String),
    TextDelta(String),
    /// 推理 / 思考文本增量（只来自提供方真实下发的推理流）。
    ReasoningDelta(String),
    Step {
        kind: String,
        detail: Value,
    },
    Approval {
        id: Value,
        kind: String,
        detail: Value,
    },
    ApprovalCancelled(Value),
    UserInput {
        id: Value,
        questions: Vec<InputQuestion>,
        message: String,
    },
    ChildCommand {
        id: Value,
        arguments: Value,
    },
    ProposedPlan(String),
    SteerResult(bool),
    Usage {
        scope: UsageScope,
        input: u64,
        cached: u64,
        output: u64,
        written: Option<u64>,
        reasoning: Option<u64>,
    },
    CodexUsage {
        total: TokenCounts,
        last: Option<TokenCounts>,
    },
    ContextUsage {
        used: u64,
        window: u64,
    },
    Quota(Value),
    Compaction {
        completed: bool,
        used: Option<u64>,
    },
    Notice(&'static str),
    Failed(&'static str),
    Completed,
    Stopped {
        rejected: bool,
    },
}

#[derive(Debug, PartialEq, Eq)]
enum Phase {
    New,
    Connecting,
    Ready,
    Running,
    Stopping,
    Failed,
}

struct Answers {
    allow: Value,
    deny: Value,
}

struct PendingInput {
    questions: Vec<InputQuestion>,
    input: Value,
    elicitation: bool,
    dynamic: bool,
}

pub struct Protocol {
    child_commands: bool,
    cfg: SessionConfig,
    phase: Phase,
    native: Option<String>,
    turn: Option<String>,
    rejected: bool,
    sequence: u64,
    calls: HashMap<u64, &'static str>,
    pending: HashMap<Value, Answers>,
    pending_input: HashMap<Value, PendingInput>,
    seen: HashSet<Value>,
    items: HashMap<String, Value>,
    streamed: bool,
    pi_context_window: Option<u64>,
    compacting: bool,
    compacted: Option<Option<u64>>,
    acp_compact_available: bool,
    acp_reply_prefix: String,
    /// 本轮是否已经下发过推理文本（用于段落分隔与「未流式时用完整内容补齐」）。
    reasoning_any: bool,
    /// Codex：已经收到流式推理摘要的推理条目。
    reasoning_items: HashSet<String>,
    /// 下一段推理前需要段落分隔（Pi `thinking_start`）。
    reasoning_break: bool,
}

fn text<'a>(obj: &'a Value, key: &str) -> Result<&'a str> {
    obj[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("协议缺少必要字段")
}

pub fn failure_reason(raw: &str, default: &'static str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    let has = |keys: &[&str]| keys.iter().any(|key| lower.contains(key));
    if has(&[
        "usage_limit",
        "usage limit",
        "quota",
        "insufficient_quota",
        "resource_exhausted",
        "credits exhausted",
    ]) {
        "额度已耗尽，请在用量中检查重置时间或切换账号"
    } else if has(&[
        "401",
        "unauthenticated",
        "invalid_grant",
        "invalid api key",
        "unauthorized",
        "not logged in",
        "login required",
        "authentication required",
        "token expired",
        "please log in",
    ]) {
        "认证已失效，请在账号设置中重新登录"
    } else if has(&[
        "unknown model",
        "model_not_found",
        "unsupported model",
        "model is not available",
        "model not found",
        "invalid model",
        "model is not supported",
    ]) {
        "模型不可用，请刷新模型目录并重新选择"
    } else if has(&[
        "session not found",
        "thread not found",
        "no rollout found",
        "no conversation found",
        "invalid session",
        "session expired",
        "unknown thread",
    ]) {
        "原生会话已失效，将使用本地历史重新建立上下文"
    } else if has(&[
        "permission denied",
        "access denied",
        "forbidden",
        "sandbox violation",
    ]) {
        "权限不足，请检查工作目录和审批设置"
    } else if has(&[
        "overloaded",
        "rate_limit",
        "rate limit",
        "429",
        "service unavailable",
        "temporarily unavailable",
        "bad gateway",
        "503",
    ]) {
        "服务繁忙，请稍后重试"
    } else if has(&[
        "timed out",
        "connection refused",
        "connection reset",
        "network",
        "econn",
        "disconnected",
        "failed to connect",
        "dns error",
        "stream closed",
    ]) {
        "网络连接中断，请检查网络后继续"
    } else {
        default
    }
}

impl Protocol {
    /// 产出一段推理文本；`new_block` 为真且本轮已有推理时，先插入段落分隔。
    fn reasoning(&mut self, text: &str, new_block: bool, out: &mut Vec<Effect>) {
        if text.is_empty() {
            return;
        }
        let new_block = new_block || std::mem::take(&mut self.reasoning_break);
        if new_block && self.reasoning_any {
            out.push(Effect::ReasoningDelta("\n\n".into()));
        }
        self.reasoning_any = true;
        out.push(Effect::ReasoningDelta(text.into()));
    }
}

fn step(kind: &str, detail: &Value) -> Effect {
    Effect::Step {
        kind: kind.into(),
        detail: detail.clone(),
    }
}

impl Protocol {
    pub fn new(cfg: SessionConfig) -> Result<Self> {
        cfg.validate()?;
        Ok(Self {
            child_commands: false,
            cfg,
            phase: Phase::New,
            native: None,
            turn: None,
            rejected: false,
            sequence: 0,
            calls: HashMap::new(),
            pending: HashMap::new(),
            pending_input: HashMap::new(),
            seen: HashSet::new(),
            items: HashMap::new(),
            streamed: false,
            pi_context_window: None,
            compacting: false,
            compacted: None,
            acp_compact_available: false,
            acp_reply_prefix: String::new(),
            reasoning_any: false,
            reasoning_items: HashSet::new(),
            reasoning_break: false,
        })
    }

    fn call(&mut self, method: &'static str, params: Value) -> Effect {
        self.sequence += 1;
        self.calls.insert(self.sequence, method);
        Effect::Send(json!({"jsonrpc":"2.0", "id":self.sequence, "method":method, "params":params}))
    }

    pub fn enable_child_commands(&mut self) {
        self.child_commands = self.cfg.provider == ProviderKind::Codex
            && matches!(self.cfg.mode, Mode::Auto | Mode::FullAccess);
    }

    pub fn begin(&mut self) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::New, "通道已初始化");
        self.phase = Phase::Connecting;
        let hello = match self.cfg.provider {
            ProviderKind::Codex => self.call(
                "initialize",
                json!({"clientInfo":{"name":"sonnet","version":"0.1.0"},"capabilities":{"experimentalApi":true}}),
            ),
            ProviderKind::Antigravity => self.call(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{}}),
            ),
            ProviderKind::Pi => self.pi_cmd(json!({"type":"get_state"}), "get_state"),
        };
        Ok(vec![hello])
    }

    pub fn prompt(&mut self, input: &str) -> Result<Vec<Effect>> {
        ensure!(
            self.phase == Phase::Ready && !input.trim().is_empty(),
            "通道未就绪或输入为空"
        );
        self.phase = Phase::Running;
        self.rejected = false;
        self.streamed = false;
        self.acp_reply_prefix.clear();
        self.reasoning_any = false;
        self.reasoning_items.clear();
        self.reasoning_break = false;
        Ok(vec![match self.cfg.provider {
            ProviderKind::Codex => {
                let mut params = json!({
                    "threadId": self.native,
                    "model": self.cfg.model,
                    "input": [{"type":"text","text":input}],
                });
                if let Some(effort) = &self.cfg.effort {
                    params["effort"] = json!(effort);
                }
                if self.cfg.mode == Mode::Plan {
                    params["collaborationMode"] = json!({
                        "mode":"plan",
                        "settings":{"model":self.cfg.model,"reasoning_effort":self.cfg.effort,"developer_instructions":null},
                    });
                }
                self.call("turn/start", params)
            }
            ProviderKind::Antigravity => self.call(
                "session/prompt",
                json!({"sessionId":self.native,"prompt":[{"type":"text","text":input}]}),
            ),
            ProviderKind::Pi => self.pi_prompt_payload(input, false),
        }])
    }

    pub fn compact_available(&self) -> bool {
        let has_session = self.cfg.native_session_id.is_some()
            || (self.cfg.provider == ProviderKind::Pi && self.native.is_some());
        has_session
            && (self.cfg.provider != ProviderKind::Antigravity || self.acp_compact_available)
    }

    pub fn compact(&mut self) -> Result<Vec<Effect>> {
        ensure!(
            self.phase == Phase::Ready && self.compact_available(),
            "当前原生会话不支持压缩"
        );
        self.compacted = None;
        self.compacting = true;
        if self.cfg.provider == ProviderKind::Codex {
            self.phase = Phase::Running;
            Ok(vec![self.call(
                "thread/compact/start",
                json!({"threadId":self.native}),
            )])
        } else if self.cfg.provider == ProviderKind::Pi {
            self.phase = Phase::Running;
            Ok(vec![self.pi_cmd(json!({"type":"compact"}), "compact")])
        } else {
            self.prompt("/compact")
        }
    }

    pub fn steer(&mut self, input: &str) -> Result<Vec<Effect>> {
        ensure!(
            self.phase == Phase::Running && !self.compacting && !input.trim().is_empty(),
            "当前状态不支持插话"
        );
        match self.cfg.provider {
            ProviderKind::Codex if self.turn.is_some() => Ok(vec![self.call(
                "turn/steer",
                json!({
                    "threadId": self.native,
                    "expectedTurnId": self.turn,
                    "input": [{"type": "text", "text": input}],
                }),
            )]),
            ProviderKind::Pi => Ok(vec![self.pi_prompt_payload(input, true)]),
            _ => anyhow::bail!("当前通道不支持原生插话"),
        }
    }

    pub fn prompt_with_images(
        &mut self,
        text: &str,
        images: &[(String, String)],
        steer_id: Option<uuid::Uuid>,
    ) -> Result<Vec<Effect>> {
        let mut effects = if steer_id.is_some() {
            self.steer(text)?
        } else {
            self.prompt(text)?
        };
        let Some(Effect::Send(v)) = effects.first_mut() else {
            anyhow::bail!("缺少输入请求")
        };
        if let Some(id) = steer_id {
            if self.cfg.provider == ProviderKind::Codex {
                v["params"]["clientUserMessageId"] = json!(id);
            }
        }
        if images.is_empty() {
            return Ok(effects);
        }
        let blocks = match self.cfg.provider {
            ProviderKind::Codex => &mut v["params"]["input"],
            ProviderKind::Antigravity => &mut v["params"]["prompt"],
            ProviderKind::Pi => {
                v["images"] = json!([]);
                &mut v["images"]
            }
        }
        .as_array_mut()
        .context("输入格式错误")?;
        for (mime, data) in images {
            blocks.push(match self.cfg.provider {
                ProviderKind::Codex => {
                    json!({"type":"image","url":format!("data:{mime};base64,{data}")})
                }
                ProviderKind::Antigravity => json!({"type":"image","mimeType":mime,"data":data}),
                ProviderKind::Pi => json!({"type":"image","mimeType":mime,"data":data}),
            });
        }
        Ok(effects)
    }

    pub fn receive_line(&mut self, line: &str) -> Result<Vec<Effect>> {
        ensure!(
            !matches!(self.phase, Phase::New | Phase::Failed),
            "通道未连接"
        );
        let mut effects = vec![];
        let msg = match serde_json::from_str::<Value>(line) {
            Ok(msg) if msg.is_object() => msg,
            _ => {
                effects.push(Effect::Notice("已忽略 CLI 的非协议文本输出"));
                return Ok(effects);
            }
        };
        let result = match self.cfg.provider {
            ProviderKind::Codex => self.codex(&msg, &mut effects),
            ProviderKind::Antigravity => self.acp(&msg, &mut effects),
            ProviderKind::Pi => self.pi(&msg, &mut effects),
        };
        if result.is_err() {
            self.fail("CLI 协议错误或会话标识不匹配", &mut effects);
        }
        Ok(effects)
    }

    pub fn decide(&mut self, id: &Value, allow: bool) -> Result<Vec<Effect>> {
        ensure!(
            self.phase == Phase::Running && self.cfg.mode == Mode::Ask,
            "当前状态不允许审批"
        );
        let answers = self.pending.remove(id).context("审批不存在或已处理")?;
        if allow {
            return Ok(vec![Effect::Send(answers.allow)]);
        }
        self.rejected = true;
        let mut out = vec![Effect::Send(answers.deny)];
        out.extend(self.interrupt()?);
        Ok(out)
    }

    pub fn answer_input(
        &mut self,
        id: &Value,
        mut answers: BTreeMap<String, Vec<String>>,
    ) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::Running, "当前轮次无法提交答案");
        let request = self.pending_input.get(id).context("追问已失效或已回答")?;
        ensure!(
            answers
                .keys()
                .all(|id| request.questions.iter().any(|question| &question.id == id)),
            "存在未知问题的答案"
        );
        for question in &request.questions {
            let values = answers.entry(question.id.clone()).or_default();
            for value in values.iter_mut() {
                *value = value.trim().to_owned();
            }
            ensure!(
                (!question.required || !values.is_empty())
                    && (question.multiple || values.len() <= 1)
                    && values
                        .iter()
                        .all(|value| !value.is_empty() && value.len() <= 8192)
                    && (question.accepts_text
                        || values.iter().all(|value| question
                            .options
                            .iter()
                            .any(|option| &option.label == value)))
                    && values.iter().collect::<HashSet<_>>().len() == values.len(),
                "答案的数量或内容无效"
            );
        }
        let reply = if request.dynamic {
            Self::dynamic_answer(id, Some(serde_json::to_string(&answers)?))
        } else if request.elicitation {
            let content = (!request.input.is_null())
                .then(|| elicitation::elicitation_content(&request.input, answers))
                .transpose()?;
            self.elicitation_reply(id, "accept", content)
        } else if self.cfg.provider == ProviderKind::Codex {
            let answers: BTreeMap<_, _> = answers
                .into_iter()
                .map(|(key, values)| (key, json!({"answers":values})))
                .collect();
            json!({"jsonrpc":"2.0","id":id,"result":{"answers":answers}})
        } else if self.cfg.provider == ProviderKind::Pi {
            Self::pi_answer_input(id, answers)
        } else {
            let answers: BTreeMap<_, _> = answers
                .into_iter()
                .map(|(key, values)| (key, values.join(", ")))
                .collect();
            let mut input = request.input.clone();
            input["answers"] = json!(answers);
            json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":{"behavior":"allow","updatedInput":input}}})
        };
        self.pending_input.remove(id);
        Ok(vec![Effect::Send(reply)])
    }

    pub fn decline_input(&mut self, id: &Value) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::Running, "追问已失效");
        let request = self.pending_input.remove(id).context("追问已失效")?;
        let response = if request.dynamic {
            Self::dynamic_answer(id, None)
        } else if request.elicitation {
            self.elicitation_reply(id, "decline", None)
        } else {
            self.cancel_input(id)
        };
        Ok(vec![Effect::Send(response)])
    }

    fn ask_input(&mut self, id: &Value, input: &Value, out: &mut Vec<Effect>) -> Result<()> {
        ensure!(
            id.is_i64() || id.as_str().is_some_and(|value| !value.is_empty()),
            "追问标识无效"
        );
        if !self.seen.insert(id.clone()) {
            return Ok(());
        }
        let questions = input["questions"].as_array().and_then(|questions| {
            questions
                .iter()
                .map(|entry| {
                    let question = text(entry, "question").ok()?;
                    let (id, multiple) = if self.cfg.provider == ProviderKind::Codex {
                        (text(entry, "id").ok()?, false)
                    } else {
                        (question, entry["multiSelect"] == true)
                    };
                    let options = entry["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|option| {
                            Some(InputOption {
                                label: text(option, "label").ok()?.into(),
                                description: option["description"]
                                    .as_str()
                                    .unwrap_or_default()
                                    .into(),
                            })
                        })
                        .collect();
                    Some(InputQuestion {
                        id: id.into(),
                        header: entry["header"].as_str().unwrap_or_default().into(),
                        question: question.into(),
                        options,
                        multiple,
                        required: true,
                        accepts_text: true,
                    })
                })
                .collect::<Option<Vec<_>>>()
        });
        if let Some(questions) = questions.filter(|questions| {
            self.phase == Phase::Running
                && !questions.is_empty()
                && questions
                    .iter()
                    .map(|entry| &entry.id)
                    .collect::<HashSet<_>>()
                    .len()
                    == questions.len()
        }) {
            self.pending_input.insert(
                id.clone(),
                PendingInput {
                    questions: questions.clone(),
                    input: input.clone(),
                    elicitation: false,
                    dynamic: false,
                },
            );
            out.push(Effect::UserInput {
                id: id.clone(),
                questions,
                message: String::new(),
            });
        } else {
            out.push(Effect::Send(self.cancel_input(id)));
        }
        Ok(())
    }

    fn cancel_input(&self, id: &Value) -> Value {
        if self.cfg.provider == ProviderKind::Codex {
            json!({"jsonrpc":"2.0","id":id,"result":{"answers":{}}})
        } else {
            Self::pi_cancel_input(id)
        }
    }

    fn revoke_request(&mut self, id: &Value, out: &mut Vec<Effect>) {
        if self.pending.remove(id).is_some() || self.pending_input.remove(id).is_some() {
            out.push(Effect::ApprovalCancelled(id.clone()));
        }
    }

    pub fn interrupt(&mut self) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::Running, "当前没有可停止的轮次");
        self.phase = Phase::Stopping;
        let mut out = vec![];
        self.cancel_pending(&mut out, true);
        match self.cfg.provider {
            ProviderKind::Codex if self.turn.is_some() => out.push(self.codex_interrupt()),
            ProviderKind::Codex => (), // turn/start 的响应到达后才能指定 turnId。
            ProviderKind::Antigravity => out.push(Effect::Send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.native}}))),
            ProviderKind::Pi => out.push(self.pi_cmd(json!({"type":"abort"}), "abort")),
        }
        Ok(out)
    }

    fn approval(
        &mut self,
        id: &Value,
        kind: &str,
        detail: Value,
        answers: Answers,
        out: &mut Vec<Effect>,
    ) -> Result<()> {
        ensure!(
            id.is_i64() || id.as_str().is_some_and(|s| !s.is_empty()),
            "审批标识无效"
        );
        ensure!(self.seen.insert(id.clone()), "重复审批");
        if self.phase == Phase::Running
            && self.cfg.mode == Mode::FullAccess
            && self.cfg.provider != ProviderKind::Codex
        {
            // 完全访问：ACP / Pi 没有沙箱开关，靠逐条自动放行实现；Codex 的审批策略为 never，不应走到这里。
            out.push(Effect::Send(answers.allow));
        } else if self.phase != Phase::Running || self.cfg.mode != Mode::Ask {
            out.push(Effect::Send(answers.deny));
            out.push(Effect::Notice("当前模式禁止额外授权，已拒绝请求"));
        } else {
            self.pending.insert(id.clone(), answers);
            out.push(Effect::Approval {
                id: id.clone(),
                kind: kind.into(),
                detail,
            });
        }
        Ok(())
    }

    fn cancel_pending(&mut self, out: &mut Vec<Effect>, reply: bool) {
        for (id, answers) in self.pending.drain() {
            if reply {
                out.push(Effect::Send(answers.deny));
            }
            out.push(Effect::ApprovalCancelled(id));
        }
        for (id, request) in std::mem::take(&mut self.pending_input) {
            if reply {
                let response = if request.dynamic {
                    Self::dynamic_answer(&id, None)
                } else if request.elicitation {
                    self.elicitation_reply(&id, "cancel", None)
                } else {
                    self.cancel_input(&id)
                };
                out.push(Effect::Send(response));
            }
            out.push(Effect::ApprovalCancelled(id));
        }
    }

    fn bind(&mut self, id: &str, out: &mut Vec<Effect>) -> Result<()> {
        if let Some(expected) = self.native.as_ref().or(self.cfg.native_session_id.as_ref()) {
            ensure!(expected == id, "原生会话不匹配");
        }
        if self.native.is_none() {
            self.native = Some(id.into());
            out.push(Effect::NativeSessionId(id.into()));
        }
        Ok(())
    }

    fn ready(&mut self, out: &mut Vec<Effect>) -> Result<()> {
        ensure!(self.phase == Phase::Connecting, "重复握手");
        self.phase = Phase::Ready;
        out.push(Effect::Ready);
        Ok(())
    }

    fn active(&self) -> bool {
        matches!(self.phase, Phase::Running | Phase::Stopping)
    }

    fn finish(&mut self, cancelled: bool, out: &mut Vec<Effect>) -> Result<()> {
        ensure!(self.active(), "无活动轮次");
        self.cancel_pending(out, false);
        self.items.clear();
        self.turn = None;
        let compacting = std::mem::take(&mut self.compacting);
        let compacted = self.compacted.take();
        out.push(if cancelled || self.phase == Phase::Stopping {
            Effect::Stopped {
                rejected: self.rejected,
            }
        } else if compacting {
            Effect::Compaction {
                completed: compacted.is_some(),
                used: compacted.flatten(),
            }
        } else {
            Effect::Completed
        });
        self.phase = Phase::Ready;
        Ok(())
    }

    fn fail(&mut self, reason: &'static str, out: &mut Vec<Effect>) {
        self.phase = Phase::Failed;
        self.cancel_pending(out, false);
        out.push(Effect::Failed(reason));
    }

    fn response(&mut self, msg: &Value) -> Result<&'static str> {
        let id = msg["id"].as_u64().context("缺少请求标识")?;
        self.calls.remove(&id).context("未知请求标识")
    }
}

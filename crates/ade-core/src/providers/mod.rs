mod acp;
mod claude;
mod codex;
mod launch;
#[cfg(test)]
mod tests;

use anyhow::{ensure, Context, Result};
pub use launch::LaunchSpec;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Codex,
    ClaudeCode,
    Antigravity,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Auto,
    Ask,
    ReadOnly,
}

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub provider: ProviderKind,
    pub model: String,
    pub effort: Option<String>,
    pub cwd: PathBuf,
    pub isolated_home: PathBuf,
    pub mode: Mode,
    pub native_session_id: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum UsageScope {
    Turn,
    ThreadTotal,
}

#[derive(Debug, PartialEq)]
pub enum Effect {
    Send(Value),
    Ready,
    NativeSessionId(String),
    TextDelta(String),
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
    Usage {
        scope: UsageScope,
        input: u64,
        cached: u64,
        output: u64,
        cost_usd: Option<f64>,
    },
    Quota(Value),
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

pub struct Protocol {
    cfg: SessionConfig,
    phase: Phase,
    native: Option<String>,
    turn: Option<String>,
    rejected: bool,
    sequence: u64,
    calls: HashMap<u64, &'static str>,
    pending: HashMap<Value, Answers>,
    seen: HashSet<Value>,
    items: HashMap<String, Value>,
    streamed: bool,
}

fn text<'a>(obj: &'a Value, key: &str) -> Result<&'a str> {
    obj[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("协议缺少必要字段")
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
            cfg,
            phase: Phase::New,
            native: None,
            turn: None,
            rejected: false,
            sequence: 0,
            calls: HashMap::new(),
            pending: HashMap::new(),
            seen: HashSet::new(),
            items: HashMap::new(),
            streamed: false,
        })
    }

    fn call(&mut self, method: &'static str, params: Value) -> Effect {
        self.sequence += 1;
        self.calls.insert(self.sequence, method);
        Effect::Send(json!({"jsonrpc":"2.0", "id":self.sequence, "method":method, "params":params}))
    }

    pub fn begin(&mut self) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::New, "通道已初始化");
        self.phase = Phase::Connecting;
        let hello = match self.cfg.provider {
            ProviderKind::Codex => self.call(
                "initialize",
                json!({"clientInfo":{"name":"sonnet","version":"0.1.0"}}),
            ),
            ProviderKind::ClaudeCode => self.control("initialize"),
            ProviderKind::Antigravity => self.call(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{}}),
            ),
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
                self.call("turn/start", params)
            }
            ProviderKind::ClaudeCode => Effect::Send(
                json!({"type":"user","message":{"role":"user","content":input},"parent_tool_use_id":null,"session_id":self.native.as_ref().or(self.cfg.native_session_id.as_ref()).map_or("",String::as_str)}),
            ),
            ProviderKind::Antigravity => self.call(
                "session/prompt",
                json!({"sessionId":self.native,"prompt":[{"type":"text","text":input}]}),
            ),
        }])
    }

    pub fn steer(&mut self, input: &str) -> Result<Vec<Effect>> {
        ensure!(
            self.phase == Phase::Running && !input.trim().is_empty(),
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
            _ => anyhow::bail!("当前通道不支持原生插话"),
        }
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
            ProviderKind::ClaudeCode => self.claude(&msg, &mut effects),
            ProviderKind::Antigravity => self.acp(&msg, &mut effects),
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

    pub fn interrupt(&mut self) -> Result<Vec<Effect>> {
        ensure!(self.phase == Phase::Running, "当前没有可停止的轮次");
        self.phase = Phase::Stopping;
        let mut out = vec![];
        self.cancel_pending(&mut out, true);
        match self.cfg.provider {
            ProviderKind::Codex if self.turn.is_some() => out.push(self.codex_interrupt()),
            ProviderKind::Codex => (), // turn/start 的响应到达后才能指定 turnId。
            ProviderKind::ClaudeCode => out.push(self.control("interrupt")),
            ProviderKind::Antigravity => out.push(Effect::Send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.native}}))),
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
        if self.phase != Phase::Running || self.cfg.mode != Mode::Ask {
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
        out.push(if cancelled || self.phase == Phase::Stopping {
            Effect::Stopped {
                rejected: self.rejected,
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

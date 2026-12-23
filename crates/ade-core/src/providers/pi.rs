use super::*;

impl Protocol {
    pub(super) fn pi_cmd(&mut self, mut payload: Value, command: &'static str) -> Effect {
        self.sequence += 1;
        let id = self.sequence.to_string();
        self.calls.insert(self.sequence, command);
        payload["id"] = json!(id);
        Effect::Send(payload)
    }

    pub(super) fn pi_prompt_payload(&mut self, input: &str, steer: bool) -> Effect {
        let mut payload = json!({
            "type": "prompt",
            "message": input,
        });
        if steer {
            payload["streamingBehavior"] = json!("steer");
            self.pi_cmd(payload, "steer")
        } else {
            self.pi_cmd(payload, "prompt")
        }
    }

    pub(super) fn pi_split_model(model: &str) -> (Option<&str>, &str) {
        if let Some((provider, id)) = model.split_once('/') {
            if !provider.is_empty() && !id.is_empty() {
                return (Some(provider), id);
            }
        }
        (None, model)
    }

    fn pi_extract_text(content: &Value) -> String {
        if let Some(text) = content.as_str() {
            return text.to_owned();
        }
        content
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("")
    }

    fn pi_ui_response(id: &Value, body: Value) -> Value {
        let mut payload = body;
        payload["type"] = json!("extension_ui_response");
        payload["id"] = id.clone();
        payload
    }

    fn pi_question_request(
        &mut self,
        id: &Value,
        method: &str,
        msg: &Value,
        out: &mut Vec<Effect>,
    ) -> Result<()> {
        if !self.seen.insert(id.clone()) {
            return Ok(());
        }
        let header = msg["title"].as_str().unwrap_or(method).to_owned();
        let prompt = msg["message"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&header)
            .to_owned();
        let options = msg["options"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let label = item
                    .as_str()
                    .or_else(|| item["label"].as_str())
                    .or_else(|| item["value"].as_str())?
                    .trim();
                if label.is_empty() {
                    return None;
                }
                let description = item["description"].as_str().unwrap_or_default().to_owned();
                Some(InputOption {
                    label: label.to_owned(),
                    description,
                })
            })
            .collect::<Vec<_>>();
        let q_id = id
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| id.to_string());
        let question = InputQuestion {
            id: q_id,
            header,
            question: prompt.clone(),
            options,
            multiple: false,
            required: true,
            accepts_text: method != "select" || msg["allowCustom"] == true,
        };
        if self.phase != Phase::Running {
            out.push(Effect::Send(Self::pi_ui_response(
                id,
                json!({"cancelled": true}),
            )));
            return Ok(());
        }
        self.pending_input.insert(
            id.clone(),
            PendingInput {
                questions: vec![question.clone()],
                input: msg.clone(),
                elicitation: false,
                dynamic: false,
            },
        );
        out.push(Effect::UserInput {
            id: id.clone(),
            questions: vec![question],
            message: prompt,
        });
        Ok(())
    }

    pub(super) fn pi(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let kind = text(msg, "type")?;
        match kind {
            "response" => {
                let raw_id = msg["id"].as_str().context("Pi 响应缺少 id")?;
                let id = raw_id.parse::<u64>().context("Pi 响应 id 无效")?;
                let command = self.calls.remove(&id).context("未知 Pi 响应")?;
                let success = msg["success"] == true;
                let data = &msg["data"];
                match command {
                    "get_state" => {
                        if !success {
                            let raw = msg["error"].as_str().unwrap_or_default();
                            self.fail(failure_reason(raw, "Pi 初始化失败"), out);
                            return Ok(());
                        }
                        if let Some(window) = data["model"]["contextWindow"].as_u64() {
                            if window > 0 {
                                self.pi_context_window = Some(window);
                            }
                        }
                        if let Some(session_id) =
                            data["sessionId"].as_str().filter(|s| !s.is_empty())
                        {
                            self.bind(session_id, out)?;
                        }
                        if self.phase == Phase::Connecting {
                            self.ready(out)?;
                        }
                    }
                    "steer" => {
                        out.push(Effect::SteerResult(success));
                        if !success {
                            out.push(Effect::Notice("Pi 插话未被接受，请核对后重试"));
                        }
                    }
                    "prompt" => {
                        if !success && self.active() {
                            let raw = msg["error"].as_str().unwrap_or_default();
                            self.fail(
                                failure_reason(raw, "Pi 轮次失败，请检查登录状态和模型"),
                                out,
                            );
                        }
                    }
                    "compact" => {
                        if !success && self.active() {
                            let raw = msg["error"].as_str().unwrap_or_default();
                            self.compacted = None;
                            let reason = if raw.to_ascii_lowercase().contains("nothing to compact")
                            {
                                "当前会话内容过少，无需压缩"
                            } else {
                                failure_reason(raw, "上下文压缩失败")
                            };
                            self.fail(reason, out);
                        }
                    }
                    "abort" => {}
                    _ => {}
                }
            }
            "message_update" if self.active() => {
                let evt = &msg["assistantMessageEvent"];
                if evt["type"] == "thinking_start" {
                    self.reasoning_break = true;
                } else if evt["type"] == "thinking_delta" {
                    if let Some(delta) = evt["delta"].as_str() {
                        self.reasoning(delta, false, out);
                    }
                } else if evt["type"] == "text_delta" {
                    if let Some(delta) = evt["delta"].as_str().filter(|s| !s.is_empty()) {
                        self.streamed = true;
                        out.push(Effect::TextDelta(delta.into()));
                    }
                }
            }
            "message_end" if self.active() => {
                let message = &msg["message"];
                let role = message["role"].as_str().unwrap_or_default();
                if role != "assistant" {
                    return Ok(());
                }
                if !self.reasoning_any {
                    let thinking = message["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|block| block["type"] == "thinking" && block["redacted"] != true)
                        .filter_map(|block| block["thinking"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n");
                    self.reasoning(&thinking, true, out);
                }
                if !self.streamed {
                    let body = Self::pi_extract_text(&message["content"]);
                    if !body.is_empty() {
                        self.streamed = true;
                        out.push(Effect::TextDelta(body));
                    }
                }
                if let Some(usage) = message.get("usage").filter(|v| v.is_object()) {
                    let input = usage["input"].as_u64().unwrap_or(0);
                    let cached = usage["cacheRead"].as_u64().unwrap_or(0);
                    let written = usage["cacheWrite"].as_u64();
                    let output = usage["output"].as_u64().unwrap_or(0);
                    let reasoning = usage["reasoning"].as_u64();
                    if input > 0 || cached > 0 || output > 0 || written.unwrap_or(0) > 0 {
                        out.push(Effect::Usage {
                            scope: UsageScope::Turn,
                            input,
                            cached,
                            output,
                            written,
                            reasoning,
                        });
                    }
                    let used = usage["totalTokens"].as_u64().unwrap_or_else(|| {
                        input
                            .saturating_add(cached)
                            .saturating_add(written.unwrap_or(0))
                            .saturating_add(output)
                    });
                    if let Some(window) = self.pi_context_window.filter(|&w| w > 0 && used > 0) {
                        out.push(Effect::ContextUsage { used, window });
                    }
                }
                if message["stopReason"] == "error" {
                    let raw = message["errorMessage"].as_str().unwrap_or_default();
                    self.fail(
                        failure_reason(raw, "Pi 轮次失败，请检查登录状态和模型"),
                        out,
                    );
                }
            }
            "tool_execution_start" if self.active() => {
                out.push(step("tool_use", msg));
            }
            "tool_execution_end" if self.active() => {
                out.push(step("tool_result", msg));
            }
            "compaction_start" if self.active() => {
                self.compacting = true;
            }
            "compaction_end" if self.active() => {
                let aborted = msg["aborted"] == true;
                if let Some(result) = msg.get("result").filter(|v| v.is_object()) {
                    let post = result["tokensAfter"]
                        .as_u64()
                        .or_else(|| result["tokens_after"].as_u64());
                    self.compacted = Some(post);
                    if self.compacting {
                        self.finish(aborted, out)?;
                    }
                } else if aborted {
                    self.finish(true, out)?;
                } else {
                    let raw = msg["errorMessage"].as_str().unwrap_or_default();
                    let reason = if raw.to_ascii_lowercase().contains("nothing to compact") {
                        "当前会话内容过少，无需压缩"
                    } else {
                        failure_reason(raw, "上下文压缩失败")
                    };
                    self.fail(reason, out);
                }
            }
            "agent_end" if self.active() => {
                if msg["willRetry"] != true || self.phase == Phase::Stopping {
                    let aborted = msg["aborted"] == true || self.phase == Phase::Stopping;
                    self.finish(aborted, out)?;
                }
            }
            "agent_settled" if self.active() => {
                let aborted = msg["aborted"] == true || self.phase == Phase::Stopping;
                self.finish(aborted, out)?;
            }
            "extension_ui_request" => {
                let method = msg["method"].as_str().unwrap_or_default();
                let id = &msg["id"];
                match method {
                    "notify" => {
                        if matches!(msg["notifyType"].as_str(), Some("warning" | "error")) {
                            out.push(Effect::Notice("Pi 扩展发出告警，请查看会话输出"));
                        }
                    }
                    "confirm" => {
                        ensure!(
                            id.as_str().is_some_and(|s| !s.is_empty()),
                            "Pi 审批请求标识无效"
                        );
                        let allow = Self::pi_ui_response(id, json!({"confirmed": true}));
                        let deny = Self::pi_ui_response(id, json!({"confirmed": false}));
                        let title = msg["title"].as_str().unwrap_or("Pi 确认操作");
                        self.approval(id, title, msg.clone(), Answers { allow, deny }, out)?;
                    }
                    "select" | "input" | "editor" => {
                        ensure!(
                            id.as_str().is_some_and(|s| !s.is_empty()),
                            "Pi 追问请求标识无效"
                        );
                        self.pi_question_request(id, method, msg, out)?;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn pi_cancel_input(id: &Value) -> Value {
        Self::pi_ui_response(id, json!({"cancelled": true}))
    }

    pub(super) fn pi_answer_input(id: &Value, answers: BTreeMap<String, Vec<String>>) -> Value {
        let value = answers.into_values().next().unwrap_or_default().join(", ");
        Self::pi_ui_response(id, json!({"value": value}))
    }
}

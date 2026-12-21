use super::*;

impl Protocol {
    pub(super) fn control(&mut self, subtype: &'static str) -> Effect {
        self.sequence += 1;
        self.calls.insert(self.sequence, subtype);
        Effect::Send(
            json!({"type":"control_request","request_id":self.sequence.to_string(),"request":{"subtype":subtype}}),
        )
    }

    pub(super) fn claude(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let kind = text(msg, "type")?;
        if let Some(id) = msg["session_id"].as_str().filter(|s| !s.is_empty()) {
            if let Some(expected) = self.native.as_ref().or(self.cfg.native_session_id.as_ref()) {
                ensure!(expected == id, "会话标识不匹配");
            }
        }
        match kind {
            "control_response" => {
                let r = &msg["response"];
                let id = text(r, "request_id")?.parse::<u64>()?;
                let method = self.calls.remove(&id).context("未知控制消息")?;
                if r["subtype"] != "success" {
                    self.fail("Claude 控制请求失败", out);
                } else if method == "initialize" {
                    self.ready(out)?;
                }
            }
            "control_request" => {
                let id = &msg["request_id"];
                let req = &msg["request"];
                if req["subtype"] != "can_use_tool" {
                    out.push(Effect::Send(json!({"type":"control_response","response":{"subtype":"error","request_id":id,"error":"Unsupported request"}})));
                    return Ok(());
                }
                ensure!(
                    self.native.is_some() && id.is_string() && req["input"].is_object(),
                    "工具请求无效"
                );
                let reply = |body: Value| json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":body}});
                let deny =
                    reply(json!({"behavior":"deny","message":"Denied by host","interrupt":true}));
                let allow = reply(json!({"behavior":"allow","updatedInput":req["input"]}));
                self.approval(
                    id,
                    text(req, "tool_name")?,
                    req["input"].clone(),
                    Answers { allow, deny },
                    out,
                )?;
            }
            "control_cancel_request" => {
                let id = &msg["request_id"];
                if self.pending.remove(id).is_some() {
                    out.push(Effect::ApprovalCancelled(id.clone()));
                }
            }
            "system" if msg["subtype"] == "init" => self.bind(text(msg, "session_id")?, out)?,
            "rate_limit_event" => out.push(Effect::Quota(msg["rate_limit_info"].clone())),
            "stream_event" if self.active() => {
                let e = &msg["event"];
                if e["type"] == "content_block_delta" && e["delta"]["type"] == "text_delta" {
                    if let Some(delta) = e["delta"]["text"].as_str().filter(|s| !s.is_empty()) {
                        self.streamed = true;
                        out.push(Effect::TextDelta(delta.into()));
                    }
                }
            }
            "assistant" if self.active() => {
                if let Some(blocks) = msg["message"]["content"].as_array() {
                    for block in blocks {
                        if block["type"] == "tool_use" {
                            out.push(step("tool_use", block));
                        }
                    }
                }
            }
            "result" => {
                if let Some(usage) = msg.get("usage").filter(|v| v.is_object()) {
                    let cached = usage["cache_read_input_tokens"]
                        .as_u64()
                        .unwrap_or_default();
                    let written = usage["cache_creation_input_tokens"]
                        .as_u64()
                        .unwrap_or_default();
                    let input = usage["input_tokens"]
                        .as_u64()
                        .unwrap_or_default()
                        .saturating_add(cached)
                        .saturating_add(written);
                    out.push(Effect::Usage {
                        scope: UsageScope::Turn,
                        input,
                        cached,
                        output: usage["output_tokens"].as_u64().unwrap_or_default(),
                        cost_usd: msg["total_cost_usd"].as_f64(),
                    });
                }
                if self.phase != Phase::Stopping
                    && (msg["subtype"] != "success" || msg["is_error"] == true)
                {
                    self.fail("Claude 轮次失败，请检查登录状态和模型", out);
                } else {
                    if !self.streamed && self.phase != Phase::Stopping {
                        if let Some(result) = msg["result"].as_str() {
                            out.push(Effect::TextDelta(result.into()));
                        }
                    }
                    self.finish(false, out)?;
                }
            }
            _ => (),
        }
        Ok(())
    }
}

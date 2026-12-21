use super::*;

impl Protocol {
    fn acp_response(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let method = self.response(msg)?;
        if !msg["error"].is_null() {
            let reason = match msg["error"]["code"].as_i64() {
                Some(-32000) => "Antigravity 需要登录当前账号",
                Some(-32601) => "Antigravity 不支持所需的 ACP 能力",
                _ => "Antigravity 请求失败",
            };
            self.fail(reason, out);
            return Ok(());
        }
        let r = &msg["result"];
        ensure!(r.is_object(), "ACP 响应格式错误");
        match method {
            "initialize" => {
                if r["protocolVersion"] != 1 {
                    self.fail("不兼容的 ACP 版本", out);
                    return Ok(());
                }
                let mut params = json!({"cwd":self.cfg.cwd,"mcpServers":[]});
                let method = if let Some(id) = &self.cfg.native_session_id {
                    if r["agentCapabilities"]["loadSession"] != true {
                        self.fail("当前 ACP 不支持恢复会话", out);
                        return Ok(());
                    }
                    params["sessionId"] = json!(id);
                    "session/load"
                } else {
                    "session/new"
                };
                out.push(self.call(method, params));
            }
            "session/new" | "session/load" => {
                let id = r["sessionId"]
                    .as_str()
                    .or(self.cfg.native_session_id.as_deref())
                    .filter(|s| !s.is_empty())
                    .context("缺少 ACP 会话标识")?
                    .to_owned();
                self.bind(&id, out)?;
                let mode = if self.cfg.mode == Mode::Auto {
                    "auto"
                } else {
                    "default"
                };
                out.push(self.call("session/set_mode", json!({"sessionId":id,"modeId":mode})));
            }
            "session/set_mode" => out.push(self.call(
                "session/set_model",
                json!({"sessionId":self.native,"modelId":self.cfg.model}),
            )),
            "session/set_model" => {
                out.push(Effect::Notice("Antigravity 额度仅使用本地统计"));
                self.ready(out)?;
            }
            "session/prompt" => {
                if let Some(usage) = r.get("usage").filter(|u| u.is_object()) {
                    out.push(Effect::Usage {
                        scope: UsageScope::Turn,
                        input: usage["inputTokens"].as_u64().unwrap_or_default(),
                        cached: usage["cachedReadTokens"].as_u64().unwrap_or_default(),
                        output: usage["outputTokens"].as_u64().unwrap_or_default(),
                        cost_usd: None,
                    });
                }
                match text(r, "stopReason")? {
                    "end_turn" => self.finish(false, out)?,
                    "cancelled" => self.finish(true, out)?,
                    _ => self.fail("Antigravity 轮次未正常完成", out),
                }
            }
            _ => (),
        }
        Ok(())
    }

    pub(super) fn acp(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let Some(method) = msg["method"].as_str() else {
            return self.acp_response(msg, out);
        };
        let id = &msg["id"];
        let p = &msg["params"];
        if method == "session/request_permission" {
            ensure!(
                self.native.as_deref() == Some(text(p, "sessionId")?),
                "ACP 会话不匹配"
            );
            let options = p["options"].as_array().context("缺少审批选项")?;
            let find = |kind: &str| {
                options
                    .iter()
                    .find(|v| v["kind"] == kind)
                    .and_then(|v| text(v, "optionId").ok())
            };
            let select = |option: &str| json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"selected","optionId":option}}});
            match (find("allow_once"), find("reject_once")) {
                (Some(yes), Some(no))
                    if yes != no
                        && options
                            .iter()
                            .filter(|v| v["optionId"] == yes || v["optionId"] == no)
                            .count()
                            == 2
                        && text(&p["toolCall"], "title").is_ok() =>
                {
                    self.approval(
                        id,
                        method,
                        p["toolCall"].clone(),
                        Answers {
                            allow: select(yes),
                            deny: select(no),
                        },
                        out,
                    )?;
                }
                _ => {
                    out.push(Effect::Send(json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})));
                    out.push(Effect::Notice("缺少单次审批选项或工具详情，已取消"));
                }
            }
        } else if !id.is_null() {
            out.push(Effect::Send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported request"}})));
        } else if method == "session/update"
            && self.active()
            && self.native.as_deref() == p["sessionId"].as_str()
        {
            let update = &p["update"];
            let Some(update_kind) = update["sessionUpdate"].as_str() else {
                return Ok(());
            };
            match update_kind {
                "agent_message_chunk" if update["content"]["type"] == "text" => {
                    if let Some(s) = update["content"]["text"].as_str() {
                        out.push(Effect::TextDelta(s.into()));
                    }
                }
                kind @ ("tool_call" | "tool_call_update" | "plan" | "usage_update") => {
                    out.push(step(kind, update))
                }
                _ => (),
            }
        }
        Ok(())
    }
}

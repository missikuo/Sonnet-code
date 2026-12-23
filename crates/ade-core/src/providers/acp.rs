use super::*;

impl Protocol {
    fn acp_response(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let method = self.response(msg)?;
        if !msg["error"].is_null() {
            if method == "session/prompt" && self.compacting {
                self.compacted = None;
                return self.finish(false, out);
            }
            let reason = match msg["error"]["code"].as_i64() {
                Some(-32000) => "Antigravity 需要登录当前账号",
                Some(-32601) => "Antigravity 不支持所需的 ACP 能力",
                _ => failure_reason(&msg["error"].to_string(), "Antigravity 请求失败"),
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
                let mode = if matches!(self.cfg.mode, Mode::Auto | Mode::FullAccess) {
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
                self.ready(out)?;
            }
            "session/prompt" => {
                if let Some((input, output)) = r["usage"]["inputTokens"]
                    .as_u64()
                    .zip(r["usage"]["outputTokens"].as_u64())
                {
                    let cached = r["usage"]["cachedReadTokens"].as_u64().unwrap_or_default();
                    out.push(Effect::Usage {
                        scope: UsageScope::Turn,
                        input: input.saturating_add(cached).saturating_add(
                            r["usage"]["cachedWriteTokens"].as_u64().unwrap_or_default(),
                        ),
                        written: r["usage"]["cachedWriteTokens"].as_u64(),
                        reasoning: r["usage"]["thoughtTokens"].as_u64(),
                        cached,
                        output,
                    });
                }
                let stop = text(r, "stopReason")?;
                if stop == "end_turn" && r["usage"].is_null() {
                    let notice = self
                        .acp_reply_prefix
                        .trim_start_matches(|c: char| !c.is_alphabetic());
                    if notice.starts_with("Individual quota reached. Please upgrade your subscription to increase your limits.") {
                        self.fail(failure_reason("quota", "Antigravity 请求失败"), out);
                        return Ok(());
                    }
                }
                match stop {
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
            && p["sessionId"].as_str().is_some_and(|id| {
                self.native
                    .as_deref()
                    .or(self.cfg.native_session_id.as_deref())
                    == Some(id)
            })
        {
            let update = &p["update"];
            let Some(update_kind) = update["sessionUpdate"].as_str() else {
                return Ok(());
            };
            if update_kind == "available_commands_update" {
                self.acp_compact_available =
                    update["availableCommands"]
                        .as_array()
                        .is_some_and(|commands| {
                            commands.iter().any(|command| {
                                matches!(command["name"].as_str(), Some("compact" | "/compact"))
                            })
                        });
            }
            if !self.active() || update["_meta"]["isReplay"] == true {
                return Ok(());
            }
            match update_kind {
                "compaction_update" if update["status"] == "completed" => {
                    self.compacted = Some(None);
                }
                "usage_update" => {
                    if let (Some(used), Some(window)) = (
                        update["used"].as_u64(),
                        update["size"].as_u64().filter(|n| *n > 0),
                    ) {
                        out.push(Effect::ContextUsage { used, window });
                    }
                }
                "agent_message_chunk" if update["content"]["type"] == "text" => {
                    if let Some(s) = update["content"]["text"].as_str() {
                        if self.acp_reply_prefix.len() < 256 {
                            self.acp_reply_prefix
                                .extend(s.chars().take(256 - self.acp_reply_prefix.len()));
                        }
                        out.push(Effect::TextDelta(s.into()));
                    }
                }
                "agent_thought_chunk" if update["content"]["type"] == "text" => {
                    if let Some(s) = update["content"]["text"].as_str() {
                        self.reasoning(s, false, out);
                    }
                }
                kind @ ("tool_call" | "tool_call_update" | "plan") => out.push(step(kind, update)),
                _ => (),
            }
        }
        Ok(())
    }
}

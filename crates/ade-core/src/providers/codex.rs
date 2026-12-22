use super::*;

impl Protocol {
    fn codex_policy(&self) -> (&'static str, &'static str, &'static str) {
        match self.cfg.mode {
            Mode::Auto => ("never", "workspace-write", "workspaceWrite"),
            Mode::Ask => ("untrusted", "read-only", "readOnly"),
            Mode::ReadOnly => ("never", "read-only", "readOnly"),
        }
    }

    pub(super) fn codex_interrupt(&mut self) -> Effect {
        self.call(
            "turn/interrupt",
            json!({"threadId":self.native,"turnId":self.turn}),
        )
    }

    fn codex_response(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let method = self.response(msg)?;
        let r = &msg["result"];
        if !msg["error"].is_null() {
            match method {
                "account/rateLimits/read" => {
                    out.push(Effect::Notice("官方额度不可用，使用本地统计"))
                }
                "turn/interrupt" if self.phase != Phase::Stopping => (),
                "turn/steer" => {
                    out.push(Effect::Notice("当前轮次暂不接受原生插话"));
                }
                _ => self.fail("Codex 请求失败，请检查登录状态、模型与沙箱配置", out),
            }
            return Ok(());
        }
        ensure!(r.is_object(), "响应格式错误");
        match method {
            "initialize" => {
                out.push(Effect::Send(
                    json!({"jsonrpc":"2.0","method":"initialized"}),
                ));
                let (policy, sandbox, _) = self.codex_policy();
                let mut params = json!({"model":self.cfg.model,"cwd":self.cfg.cwd,"approvalPolicy":policy,"approvalsReviewer":"user","sandbox":sandbox});
                let method = if let Some(id) = &self.cfg.native_session_id {
                    params["threadId"] = json!(id);
                    "thread/resume"
                } else {
                    "thread/start"
                };
                out.push(self.call(method, params));
            }
            "thread/start" | "thread/resume" => {
                let (policy, _, sandbox) = self.codex_policy();
                if r["approvalPolicy"] != policy
                    || r["approvalsReviewer"] != "user"
                    || r["sandbox"]["type"] != sandbox
                    || r["sandbox"]["networkAccess"] == true
                {
                    self.fail("Codex 实际权限与请求不符", out);
                    return Ok(());
                }
                if r["model"].as_str().is_some_and(|m| m != self.cfg.model) {
                    out.push(Effect::Notice("Codex 返回的实际模型名与请求名不一致"));
                }
                self.bind(text(&r["thread"], "id")?, out)?;
                if self.cfg.mode == Mode::Ask {
                    out.push(Effect::Notice(
                        "Codex 使用只读沙箱，可信只读命令可能直接运行，写入需审批",
                    ));
                }
                self.ready(out)?;
                out.push(self.call("account/rateLimits/read", json!({})));
            }
            "turn/start" => self.codex_turn(text(&r["turn"], "id")?, out)?,
            "account/rateLimits/read" => out.push(Effect::Quota(r["rateLimits"].clone())),
            _ => (),
        }
        Ok(())
    }

    fn codex_turn(&mut self, id: &str, out: &mut Vec<Effect>) -> Result<()> {
        ensure!(self.active(), "无活动轮次");
        if let Some(turn) = &self.turn {
            ensure!(turn == id, "轮次不匹配");
        } else {
            self.turn = Some(id.into());
            if self.phase == Phase::Stopping {
                out.push(self.codex_interrupt());
            }
        }
        Ok(())
    }

    pub(super) fn codex(&mut self, msg: &Value, out: &mut Vec<Effect>) -> Result<()> {
        let Some(method) = msg["method"].as_str() else {
            return self.codex_response(msg, out);
        };
        let p = &msg["params"];
        let id = &msg["id"];
        if !id.is_null() {
            match method {
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                    ensure!(self.native.as_deref()==Some(text(p,"threadId")?) && self.turn.as_deref()==Some(text(p,"turnId")?),"审批不属于当前轮次");
                    let item = self.items.get(text(p,"itemId")?);
                    let command = method == "item/commandExecution/requestApproval";
                    let mut detail = p.clone();
                    if let Some(item) = item { detail["item"] = item.clone(); }
                    let valid = if command {
                        text(p,"command").is_ok() && p["networkApprovalContext"].is_null() && p["additionalPermissions"].is_null() && (p["kind"].is_null() || p["kind"] == "command")
                    } else {
                        p["grantRoot"].is_null() && item.is_some_and(|i| i["type"]=="fileChange" && i["changes"].as_array().is_some_and(|a| !a.is_empty() && a.iter().all(|c| text(c,"path").is_ok() && c["diff"].is_string())))
                    };
                    let reply = |decision: &str| json!({"jsonrpc":"2.0","id":id,"result":{"decision":decision}});
                    if !valid {
                        out.push(Effect::Send(reply("cancel")));
                        out.push(Effect::Notice("审批缺少操作详情或请求额外权限，已拒绝"));
                    } else {
                        self.approval(id,method,detail,Answers{allow:reply("accept"),deny:reply("cancel")},out)?;
                    }
                }
                "item/permissions/requestApproval" => {
                    out.push(Effect::Send(json!({"jsonrpc":"2.0","id":id,"result":{"permissions":{},"scope":"turn"}})));
                    out.push(Effect::Notice("不支持额外权限，已拒绝"));
                }
                _ => out.push(Effect::Send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported request"}}))),
            }
            return Ok(());
        }
        if method == "account/rateLimits/updated" {
            out.push(Effect::Quota(p["rateLimits"].clone()));
            return Ok(());
        }
        if self.native.is_none() || p["threadId"].as_str() != self.native.as_deref() {
            return Ok(());
        }
        if method == "turn/started" {
            return self.codex_turn(text(&p["turn"], "id")?, out);
        }
        if method == "serverRequest/resolved" && self.pending.remove(&p["requestId"]).is_some() {
            out.push(Effect::ApprovalCancelled(p["requestId"].clone()));
        }
        if !self.active() || self.turn.is_none() {
            return Ok(());
        }
        if p["turnId"]
            .as_str()
            .is_some_and(|t| Some(t) != self.turn.as_deref())
        {
            return Ok(());
        }
        match method {
            "item/agentMessage/delta" => out.push(Effect::TextDelta(text(p, "delta")?.into())),
            "item/started" | "item/completed" => {
                let item = &p["item"];
                let key = text(item, "id")?;
                if method == "item/started" && item["type"] == "fileChange" {
                    self.items.insert(key.into(), item.clone());
                }
                if method == "item/completed" {
                    self.items.remove(key);
                }
                out.push(step(method, item));
            }
            "item/fileChange/patchUpdated" => {
                let key = text(p, "itemId")?;
                self.items.insert(
                    key.into(),
                    json!({"type":"fileChange","id":key,"changes":p["changes"]}),
                );
                out.push(step(method, p));
            }
            "thread/tokenUsage/updated" => {
                let usage = &p["tokenUsage"]["total"];
                out.push(Effect::Usage {
                    scope: UsageScope::ThreadTotal,
                    input: usage["inputTokens"].as_u64().unwrap_or_default(),
                    cached: usage["cachedInputTokens"].as_u64().unwrap_or_default(),
                    output: usage["outputTokens"].as_u64().unwrap_or_default(),
                    cost_usd: None,
                });
            }
            "turn/completed" => {
                let turn = &p["turn"];
                ensure!(
                    Some(text(turn, "id")?) == self.turn.as_deref(),
                    "完成轮次不匹配"
                );
                match text(turn, "status")? {
                    "completed" => self.finish(false, out)?,
                    "interrupted" => self.finish(true, out)?,
                    _ => self.fail("Codex 轮次失败", out),
                }
                if self.phase == Phase::Ready {
                    out.push(self.call("account/rateLimits/read", json!({})));
                }
            }
            "error" if p["willRetry"] != true => self.fail("Codex 轮次错误", out),
            _ => (),
        }
        Ok(())
    }
}

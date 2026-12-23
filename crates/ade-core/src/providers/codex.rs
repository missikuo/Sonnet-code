use super::*;

impl Protocol {
    pub(super) fn dynamic_answer(id: &Value, text: Option<String>) -> Value {
        json!({"jsonrpc":"2.0","id":id,"result":{"success":text.is_some(),"contentItems":[{"type":"inputText","text":text.unwrap_or_else(||"User cancelled".into())}]}})
    }
    fn codex_policy(&self) -> (&'static str, &'static str, &'static str) {
        match self.cfg.mode {
            Mode::Auto => ("never", "workspace-write", "workspaceWrite"),
            Mode::Ask => ("untrusted", "read-only", "readOnly"),
            Mode::ReadOnly | Mode::Plan => ("never", "read-only", "readOnly"),
            Mode::FullAccess => ("never", "danger-full-access", "dangerFullAccess"),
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
                "thread/compact/start" => self.finish(false, out)?,
                "turn/steer" => {
                    out.push(Effect::SteerResult(false));
                    out.push(Effect::Notice("当前轮次暂不接受原生插话"));
                }
                _ => self.fail(
                    failure_reason(
                        &msg["error"].to_string(),
                        "Codex 请求失败，请检查登录状态、模型与沙箱配置",
                    ),
                    out,
                ),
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
                    // 动态工具在 thread/start 时声明；多个工具放进同一个数组，不互相覆盖。
                    let mut tools = Vec::new();
                    if self.cfg.mode == Mode::Plan {
                        tools.push(json!({
                            "type":"function","name":"sonnet_ask_user",
                            "description":"Ask the user a multiple-choice question in Sonnet and wait for their answer. Use this when request_user_input is unavailable.",
                            "inputSchema":{"type":"object","properties":{
                                "question":{"type":"string"},
                                "options":{"type":"array","items":{"type":"string"}}
                            },"required":["question","options"],"additionalProperties":false}
                        }));
                    }
                    if self.child_commands {
                        tools.push(json!({
                            "name":"sonnet_subagent","type":"function",
                            "description":"Manage an independent Sonnet task only when the user explicitly requests delegation. start creates an isolated git worktree using the current account, model and approval mode. Specify goal, completion criteria and assigned files. wait returns the child result, or its progress and any approval it is waiting on; call wait again if it is still running. followup sends additional instructions. stop stops the child.",
                            "inputSchema":{"type":"object","properties":{
                                "action":{"type":"string","enum":["start","wait","followup","stop"]},
                                "id":{"type":"string","description":"Child id, empty on start"},
                                "goal":{"type":"string"},"files":{"type":"array","items":{"type":"string"}},
                                "completion":{"type":"string"}
                            },"required":["action","id","goal","files","completion"],"additionalProperties":false}
                        }));
                    }
                    if !tools.is_empty() {
                        params["dynamicTools"] = json!(tools);
                    }
                    "thread/start"
                };
                out.push(self.call(method, params));
            }
            "thread/start" | "thread/resume" => {
                let (policy, _, sandbox) = self.codex_policy();
                if r["approvalPolicy"] != policy
                    || r["approvalsReviewer"] != "user"
                    || r["sandbox"]["type"] != sandbox
                    || (self.cfg.mode != Mode::FullAccess && r["sandbox"]["networkAccess"] == true)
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
            "turn/steer" => out.push(Effect::SteerResult(true)),
            "turn/start" => self.codex_turn(text(&r["turn"], "id")?, out)?,
            "account/rateLimits/read" => out.push(Effect::Quota(r.clone())),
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
                "item/tool/call" if p["tool"]=="sonnet_subagent"=>{
                    if self.child_commands && self.phase==Phase::Running && self.native.as_deref()==Some(text(p,"threadId")?) && self.turn.as_deref()==Some(text(p,"turnId")?) && self.seen.insert(id.clone()){
                        out.push(Effect::ChildCommand{id:id.clone(),arguments:p["arguments"].clone()});
                    }else{
                        out.push(Effect::Send(Self::dynamic_answer(id,None)));
                    }
                }
                "item/tool/call" if p["tool"]=="sonnet_ask_user" => {
                    ensure!(self.native.as_deref()==Some(text(p,"threadId")?) && self.turn.as_deref()==Some(text(p,"turnId")?),"追问不属于当前轮次");
                    let args=&p["arguments"];
                    let options=args["options"].as_array().into_iter().flatten().filter_map(|v|v.as_str()).take(20)
                        .map(|label|json!({"label":label})).collect::<Vec<_>>();
                    if self.cfg.mode!=Mode::Plan || args["question"].as_str().is_none_or(|s|s.trim().is_empty()) || self.phase!=Phase::Running {
                        out.push(Effect::Send(Self::dynamic_answer(id,None)));
                    }else{
                        let form=json!({"questions":[{"id":"answer","question":args["question"],"options":options}]});
                        self.ask_input(id,&form,out)?;
                        if let Some(request)=self.pending_input.get_mut(id){request.dynamic=true;}
                    }
                }
                "item/tool/requestUserInput" => {
                    ensure!(self.native.as_deref()==Some(text(p,"threadId")?) && self.turn.as_deref()==Some(text(p,"turnId")?),"追问不属于当前轮次");
                    self.ask_input(id, p, out)?;
                }
                "mcpServer/elicitation/request" => {
                    ensure!(self.native.as_deref()==Some(text(p,"threadId")?)
                        && (p["turnId"].is_null() || self.turn.as_deref()==p["turnId"].as_str()),"MCP 输入请求不属于当前轮次");
                    self.request_elicitation(id, p, out)?;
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
        if method == "serverRequest/resolved" {
            self.revoke_request(&p["requestId"], out);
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
            // 推理摘要（Codex app-server v2）。原始推理 `item/reasoning/textDelta` 只在
            // `show_raw_agent_reasoning` 打开时才下发，Sonnet 不打开它，所以只接摘要。
            "item/reasoning/summaryTextDelta" => {
                let item = text(p, "itemId")?.to_owned();
                let first = self.reasoning_items.insert(item);
                if let Some(delta) = p["delta"].as_str() {
                    self.reasoning(delta, first, out);
                }
            }
            "item/reasoning/summaryPartAdded" => {
                if p["summaryIndex"].as_i64().is_some_and(|i| i > 0) {
                    self.reasoning_items.insert(text(p, "itemId")?.to_owned());
                    if self.reasoning_any {
                        out.push(Effect::ReasoningDelta("\n\n".into()));
                    }
                }
            }
            "item/commandExecution/outputDelta" | "turn/plan/updated" => out.push(step(method,p)),
            "item/started" | "item/completed" => {
                let item = &p["item"];
                let key = text(item, "id")?;
                if method == "item/started" && item["type"] == "fileChange" {
                    self.items.insert(key.into(), item.clone());
                }
                if method == "item/completed" {
                    self.items.remove(key);
                    // 没有流式摘要的推理条目：用完成时的完整摘要补齐。
                    if item["type"] == "reasoning" && !self.reasoning_items.contains(key) {
                        let summary = item["summary"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .collect::<Vec<_>>()
                            .join("\n\n");
                        self.reasoning(&summary, true, out);
                    }
                    if item["type"] == "plan" {
                        if let Some(markdown) = item["text"].as_str().filter(|s| !s.trim().is_empty()) {
                            out.push(Effect::ProposedPlan(markdown.into()));
                        }
                    }
                    if item["type"] == "contextCompaction" {
                        self.compacted = Some(None);
                    }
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
                let usage = &p["tokenUsage"];
                let last = token_counts(&usage["last"]);
                if let Some(total) = token_counts(&usage["total"]) {
                    out.push(Effect::CodexUsage { total, last });
                }
                if let (Some(used), Some(window)) = (
                    usage["last"]["totalTokens"].as_u64(),
                    usage["modelContextWindow"].as_u64().filter(|n| *n > 0),
                ) {
                    out.push(Effect::ContextUsage { used, window });
                }
            }
            "thread/compacted" => self.compacted = Some(None),
            "turn/completed" => {
                let turn = &p["turn"];
                ensure!(
                    Some(text(turn, "id")?) == self.turn.as_deref(),
                    "完成轮次不匹配"
                );
                match text(turn, "status")? {
                    "completed" => self.finish(false, out)?,
                    "interrupted" => self.finish(true, out)?,
                    _ if self.compacting => {
                        self.compacted = None;
                        self.finish(false, out)?;
                    }
                    _ => self.fail(failure_reason(&turn["error"].to_string(),"Codex 轮次失败"), out),
                }
                if self.phase == Phase::Ready {
                    out.push(self.call("account/rateLimits/read", json!({})));
                }
            }
            "error" if p["willRetry"] != true && !self.compacting => self.fail(failure_reason(&p["error"].to_string(),"Codex 轮次错误"), out),
            "error" if p["willRetry"]==true => {
                out.push(step("提供方正在重试",&json!({"input":failure_reason(&p["error"].to_string(),"请求尚未完成"),"status":"retrying"})))
            },
            _ => (),
        }
        Ok(())
    }
}

fn token_counts(usage: &Value) -> Option<TokenCounts> {
    let input = usage["inputTokens"].as_u64()?;
    Some(TokenCounts {
        input,
        cached: usage["cachedInputTokens"]
            .as_u64()
            .unwrap_or_default()
            .min(input),
        output: usage["outputTokens"].as_u64()?,
        written: None,
        reasoning: usage["reasoningOutputTokens"].as_u64(),
    })
}

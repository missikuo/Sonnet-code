//! run_turn 的事件循环：一轮运行期间的全部可变状态，以及各类事件的处理。
//!
//! 循环本身留在 `run_turn` 里（`tokio::select!` 等待时钟、CLI 输出、控制指令、进程退出），
//! 每类事件交给这里的一个方法处理，状态都放在 [`TurnRun`] 上。

use super::*;

/// 一轮运行期间的状态。
pub(super) struct TurnRun<'a> {
    // 只读上下文
    pub(super) task_id: Uuid,
    pub(super) turn_id: Uuid,
    pub(super) ws_id: Uuid,
    pub(super) task: &'a Task,
    pub(super) turn: &'a ade_core::Turn,
    pub(super) profile: &'a ProviderProfile,
    pub(super) cwd: &'a PathBuf,
    pub(super) wire_prompt: String,
    pub(super) images: Vec<(String, String)>,
    pub(super) manual_compaction: bool,
    pub(super) auto_compaction: bool,
    pub(super) percent: u8,
    pub(super) resumed_usage: bool,
    pub(super) provider_kind: ProviderKind,
    // 与 CLI 进程的通道
    pub(super) protocol: Protocol,
    pub(super) stdin: ade_core::runtime::JsonInput,
    pub(super) cancellation: Cancellation,
    pub(super) child_commands: tokio::task::JoinSet<Value>,
    // 运行中的可变状态
    pub(super) compacting: bool,
    pub(super) compaction_context: Option<(u64, u64)>,
    pub(super) usage_thread_id: Option<String>,
    pub(super) timeline: HashMap<String, ToolCall>,
    pub(super) steering: Option<context::PendingSteer>,
    pub(super) steer_expired: bool,
    pub(super) buffer: String,
    pub(super) reasoning: ReasoningBuffer,
    pub(super) ready: bool,
    pub(super) send_deadline: Option<tokio::time::Instant>,
    pub(super) last_activity: tokio::time::Instant,
    pub(super) delivered: bool,
    pub(super) stderr_buf: String,
    pub(super) pending_approvals: HashMap<String, PendingRequest>,
    pub(super) stop_requested: bool,
    pub(super) steer_requested: bool,
    pub(super) kill_scheduled: bool,
    pub(super) first_usage_notification: bool,
    pub(super) pending_usage: Option<ade_core::providers::TokenCounts>,
    pub(super) finished: Option<Finish>,
    pub(super) process_exit: Option<Result<u32>>,
    pub(super) stdout_open: bool,
    pub(super) stderr_open: bool,
}

/// 推理文本缓冲与计时。
///
/// 耗时只统计推理流本身：一段推理从第一个推理增量开始，到下一个非推理输出（正文、工具步骤、
/// 审批、计划或轮次结束）为止；多段累加。
#[derive(Default)]
pub(super) struct ReasoningBuffer {
    pub(super) text: String,
    since: Option<tokio::time::Instant>,
    closed_ms: u64,
    dirty: bool,
}

impl ReasoningBuffer {
    pub(super) fn push(&mut self, text: &str) {
        if self.since.is_none() {
            self.since = Some(tokio::time::Instant::now());
        }
        self.text.push_str(text);
    }

    /// 结束当前推理段（如果有）。
    pub(super) fn close(&mut self) {
        if let Some(since) = self.since.take() {
            self.closed_ms = self
                .closed_ms
                .saturating_add(since.elapsed().as_millis() as u64);
            self.dirty = true;
        }
    }

    pub(super) fn ms(&self) -> u32 {
        let open = self
            .since
            .map_or(0, |since| since.elapsed().as_millis() as u64);
        self.closed_ms.saturating_add(open).min(u32::MAX as u64) as u32
    }

    /// 有未落库的文本或耗时变化时返回 `(文本, 耗时)`，并清空缓冲。
    pub(super) fn take(&mut self) -> Option<(String, u32)> {
        if self.text.is_empty() && !self.dirty {
            return None;
        }
        self.dirty = false;
        Some((std::mem::take(&mut self.text), self.ms()))
    }
}

impl TurnRun<'_> {
    /// stderr 只保留前 MAX_STDERR_BYTES 字节，用于失败时给出原因。
    pub(super) fn on_stderr(&mut self, err_line: std::io::Result<Option<String>>) {
        match err_line {
            Ok(Some(line)) => {
                if self.stderr_buf.len() < MAX_STDERR_BYTES {
                    if !self.stderr_buf.is_empty() {
                        self.stderr_buf.push('\n');
                    }
                    let remain = MAX_STDERR_BYTES - self.stderr_buf.len();
                    let slice: String = line.chars().take(remain).collect();
                    self.stderr_buf.push_str(&slice);
                }
            }
            _ => self.stderr_open = false,
        }
    }

    /// CLI 进程退出；若 stdout 也已关闭，则据此判定本轮结果。
    pub(super) fn on_exit(&mut self, code: Result<u32>) {
        self.process_exit = Some(code);
        if !self.stdout_open {
            self.finished = Some(if self.stop_requested {
                Finish::Stopped
            } else {
                exit_failure(&self.stderr_buf, self.process_exit.as_ref())
            });
        }
    }
}

impl DesktopService {
    /// 每 50ms 一次：刷出缓冲文本、到点发送提示词或压缩、插话超时、无响应超时。
    pub(super) async fn turn_tick(&self, run: &mut TurnRun<'_>) -> Result<()> {
        let task_id = run.task_id;
        let turn_id = run.turn_id;
        let ws_id = run.ws_id;
        let manual_compaction = run.manual_compaction;
        let auto_compaction = run.auto_compaction;
        let percent = run.percent;
        self.flush_text(task_id, turn_id, &mut run.buffer).await?;
        self.flush_reasoning(task_id, turn_id, &mut run.reasoning)
            .await?;
        if !run.stop_requested
            && run.send_deadline.is_some_and(|deadline| {
                run.protocol.compact_available() || tokio::time::Instant::now() >= deadline
            })
        {
            run.send_deadline = None;
            run.compacting =
                (manual_compaction || auto_compaction) && run.protocol.compact_available();
            if manual_compaction && !run.compacting {
                run.finished = Some(Finish::Failed("当前原生会话不支持压缩".into()));
                return Ok(());
            }
            if !run.compacting || manual_compaction {
                self.inner.store.mark_delivery(turn_id, "sending").await?;
            }
            let effects = if run.compacting {
                let automatic_notice = format!("上下文用量达到 {percent}%，正在自动压缩");
                self.record_notice(
                    task_id,
                    turn_id,
                    if manual_compaction {
                        "正在压缩上下文"
                    } else {
                        &automatic_notice
                    },
                )
                .await;
                run.protocol.compact()?
            } else {
                run.protocol
                    .prompt_with_images(&run.wire_prompt, &run.images, None)?
            };
            for effect in effects {
                if let ade_core::providers::Effect::Send(value) = effect {
                    run.stdin.send(&value).await?;
                }
            }
        }
        if run
            .steering
            .as_ref()
            .is_some_and(|p| p.deadline <= tokio::time::Instant::now())
        {
            run.steer_expired = true;
            self.complete_steer(task_id, turn_id, ws_id, &mut run.steering, "uncertain")
                .await?;
        }
        if !run.pending_approvals.is_empty() {
            run.last_activity = tokio::time::Instant::now();
        }
        if (!run.ready && run.last_activity.elapsed() > Duration::from_secs(90))
            || run.last_activity.elapsed() > Duration::from_secs(900)
        {
            run.finished = Some(Finish::Failed(
                if run.ready {
                    "模型长时间无响应，已停止。请核对已执行的操作后继续。"
                } else {
                    "CLI 握手超时，请检查账号和网络连接。"
                }
                .into(),
            ));
        }
        Ok(())
    }

    /// CLI 输出的一行：交给协议解析，再逐个处理产生的效果（文本、工具步骤、审批、用量、完成等）。
    pub(super) async fn turn_stdout(
        &self,
        run: &mut TurnRun<'_>,
        line: std::io::Result<Option<String>>,
    ) -> Result<()> {
        let task_id = run.task_id;
        let turn_id = run.turn_id;
        let ws_id = run.ws_id;
        let manual_compaction = run.manual_compaction;
        let auto_compaction = run.auto_compaction;
        let resumed_usage = run.resumed_usage;
        let provider_kind = run.provider_kind;
        let task = run.task;
        let turn = run.turn;
        let profile = run.profile;
        let cwd = run.cwd;
        run.last_activity = tokio::time::Instant::now();
        match line {
            Ok(Some(line)) if !line.trim().is_empty() => {
                let effects = run.protocol.receive_line(&line)?;
                for effect in effects {
                    if !matches!(&effect, ade_core::providers::Effect::TextDelta(_)) {
                        self.flush_text(task_id, turn_id, &mut run.buffer).await?;
                    }
                    // 推理之后出现正文 / 工具 / 审批 / 计划 / 结束，即视为这一段推理结束。
                    if matches!(
                        &effect,
                        ade_core::providers::Effect::TextDelta(_)
                            | ade_core::providers::Effect::Step { .. }
                            | ade_core::providers::Effect::Approval { .. }
                            | ade_core::providers::Effect::UserInput { .. }
                            | ade_core::providers::Effect::ProposedPlan(_)
                            | ade_core::providers::Effect::Completed
                            | ade_core::providers::Effect::Stopped { .. }
                            | ade_core::providers::Effect::Failed(_)
                    ) {
                        run.reasoning.close();
                        self.flush_reasoning(task_id, turn_id, &mut run.reasoning)
                            .await?;
                    }
                    if !run.delivered
                        && (!run.compacting || manual_compaction)
                        && matches!(
                            &effect,
                            ade_core::providers::Effect::TextDelta(_)
                                | ade_core::providers::Effect::ReasoningDelta(_)
                                | ade_core::providers::Effect::Step { .. }
                                | ade_core::providers::Effect::Approval { .. }
                                | ade_core::providers::Effect::UserInput { .. }
                                | ade_core::providers::Effect::ProposedPlan(_)
                        )
                    {
                        self.inner.store.mark_delivery(turn_id, "accepted").await?;
                        run.delivered = true;
                    }
                    match effect {
                        ade_core::providers::Effect::ChildCommand { id, arguments } => {
                            let service = self.clone();
                            run.child_commands.spawn(async move {
                                let result=service.child_command(task_id,turn_id,arguments).await;
                                let success=result.is_ok();
                                let text=result.unwrap_or_else(|e|e.to_string());
                                serde_json::json!({"jsonrpc":"2.0","id":id,"result":{"success":success,"contentItems":[{"type":"inputText","text":text}]}})
                            });
                        }
                        ade_core::providers::Effect::SteerResult(ok) => {
                            self.complete_steer(
                                task_id,
                                turn_id,
                                ws_id,
                                &mut run.steering,
                                if ok { "accepted" } else { "rejected" },
                            )
                            .await?;
                        }
                        ade_core::providers::Effect::Send(val) => {
                            run.stdin.send(&val).await?;
                        }
                        ade_core::providers::Effect::Ready => {
                            if run.stop_requested {
                                run.finished = Some(Finish::Stopped);
                                break;
                            }
                            run.ready = true;
                            let wait_for_commands = (manual_compaction || auto_compaction)
                                && profile.provider == Provider::Antigravity;
                            run.send_deadline = Some(
                                tokio::time::Instant::now()
                                    + Duration::from_secs(if wait_for_commands { 2 } else { 0 }),
                            );
                        }
                        ade_core::providers::Effect::NativeSessionId(id) => {
                            run.usage_thread_id = Some(id.clone());
                            self.inner
                                .store
                                .native_session(task_id, turn_id, id)
                                .await?;
                        }
                        ade_core::providers::Effect::TextDelta(text) => {
                            if run.compacting {
                                continue;
                            }
                            run.buffer.push_str(&text);
                            if run.buffer.len() >= 16384 {
                                self.flush_text(task_id, turn_id, &mut run.buffer).await?;
                            }
                        }
                        ade_core::providers::Effect::ReasoningDelta(text) => {
                            if run.compacting {
                                continue;
                            }
                            run.reasoning.push(&text);
                            if run.reasoning.text.len() >= 16384 {
                                self.flush_reasoning(task_id, turn_id, &mut run.reasoning)
                                    .await?;
                            }
                        }
                        ade_core::providers::Effect::Step { kind, detail } => {
                            if matches!(
                                detail["type"].as_str(),
                                Some("agentMessage" | "userMessage" | "reasoning")
                            ) {
                                continue;
                            }
                            let previous = ["id", "itemId", "toolCallId", "tool_use_id"]
                                .iter()
                                .find_map(|k| detail[*k].as_str())
                                .and_then(|id| run.timeline.get(id));
                            let call = build_tool_call(&kind, &detail, previous);
                            run.timeline.insert(call.id.clone(), call.clone());
                            self.inner
                                .store
                                .tool_call(task_id, turn_id, call.clone())
                                .await?;
                            self.emit_delta(CoreEvent::ToolCall {
                                task_id,
                                turn_id,
                                call,
                            });
                        }
                        ade_core::providers::Effect::Approval { id, kind, detail } => {
                            let mut request = format_approval(&id, &kind, &detail);
                            let rule = approval_fingerprint(provider_kind, &kind, &detail, cwd)
                                .map(|fingerprint| {
                                    (
                                        ApprovalRule {
                                            id: Uuid::new_v4(),
                                            workspace_id: Some(ws_id),
                                            profile_id: turn.profile_id,
                                            cwd: cwd.clone(),
                                            title: request.title.clone(),
                                        },
                                        fingerprint,
                                    )
                                });
                            if let Some((scope, fingerprint)) = &rule {
                                let key =
                                    (scope.profile_id, scope.cwd.clone(), fingerprint.clone());
                                let allowed = self
                                    .inner
                                    .session_approvals
                                    .lock()
                                    .await
                                    .get(&task_id)
                                    .is_some_and(|rules| rules.contains(&key));
                                if allowed
                                    || self
                                        .inner
                                        .store
                                        .matches_approval(scope, fingerprint)
                                        .await?
                                {
                                    for effect in run.protocol.decide(&id, true)? {
                                        if let ade_core::providers::Effect::Send(value) = effect {
                                            run.stdin.send(&value).await?;
                                        }
                                    }
                                    continue;
                                }
                                request.can_remember = true;
                            }
                            if self
                                .inner
                                .store
                                .request_approval(task_id, turn_id, request.clone())
                                .await?
                            {
                                run.pending_approvals.insert(
                                    request.id.clone(),
                                    PendingRequest { raw_id: id, rule },
                                );
                                self.emit_delta(CoreEvent::ApprovalRequested {
                                    task_id,
                                    turn_id,
                                    request,
                                });
                                self.emit_request_state(ws_id, task_id, TaskState::Ask);
                            }
                        }
                        ade_core::providers::Effect::UserInput {
                            id,
                            questions,
                            message,
                        } => {
                            let request = ApprovalRequest {
                                id: id.to_string(),
                                title: if message.is_empty() {
                                    "模型需要补充信息"
                                } else {
                                    "MCP 需要补充信息"
                                }
                                .into(),
                                details: message,
                                questions: Some(questions),
                                can_remember: false,
                            };
                            if self
                                .inner
                                .store
                                .request_approval(task_id, turn_id, request.clone())
                                .await?
                            {
                                run.pending_approvals.insert(
                                    request.id,
                                    PendingRequest {
                                        raw_id: id,
                                        rule: None,
                                    },
                                );
                                self.emit_request_state(ws_id, task_id, TaskState::Ask);
                            }
                        }
                        ade_core::providers::Effect::ProposedPlan(markdown) => {
                            self.inner
                                .store
                                .proposed_plan(task_id, turn_id, markdown)
                                .await?;
                            self.emit_delta(CoreEvent::TaskChanged {
                                workspace_id: ws_id,
                                task_id,
                            });
                        }
                        ade_core::providers::Effect::ApprovalCancelled(id) => {
                            let key = id.to_string();
                            if run.pending_approvals.remove(&key).is_some() {
                                let state = self
                                    .inner
                                    .store
                                    .resolve_request(task_id, turn_id, &key, "cancelled", false)
                                    .await?;
                                self.emit_request_state(ws_id, task_id, state);
                            }
                        }
                        ade_core::providers::Effect::Usage {
                            input,
                            cached,
                            output,
                            written,
                            reasoning,
                            ..
                        } => {
                            let first = run.pending_usage.is_none();
                            let counts = run.pending_usage.get_or_insert_with(Default::default);
                            counts.input = counts.input.saturating_add(input);
                            counts.cached = counts.cached.saturating_add(cached);
                            counts.output = counts.output.saturating_add(output);
                            let sum = |a: Option<u64>, b: Option<u64>| {
                                if first {
                                    b
                                } else {
                                    a.zip(b).map(|(x, y)| x.saturating_add(y))
                                }
                            };
                            counts.written = sum(counts.written, written);
                            counts.reasoning = sum(counts.reasoning, reasoning);
                        }
                        ade_core::providers::Effect::CodexUsage { total, last } => {
                            if let Some(thread) = &run.usage_thread_id {
                                let sample = usage::usage_sample(task_id, turn, Default::default());
                                let stored = self
                                    .inner
                                    .store
                                    .record_codex_usage(
                                        sample,
                                        thread,
                                        total,
                                        last,
                                        resumed_usage,
                                        run.first_usage_notification,
                                    )
                                    .await;
                                if stored.is_ok() {
                                    run.first_usage_notification = false;
                                }
                                self.publish_usage(task_id, turn_id, stored).await;
                            }
                        }
                        ade_core::providers::Effect::ContextUsage { used, window } => {
                            if run.compacting {
                                run.compaction_context = Some((used, window));
                            } else {
                                self.note_context_usage(ws_id, task_id, turn_id, used, window)
                                    .await;
                            }
                        }
                        ade_core::providers::Effect::Compaction { completed, used } => {
                            run.compacting = false;
                            if completed {
                                let prior = task.context_usage.as_ref().filter(|usage| {
                                    task.turns.iter().any(|seen| {
                                        seen.id == usage.turn_id
                                            && seen.profile_id == turn.profile_id
                                            && seen.model == turn.model
                                    })
                                });
                                if let Some((used, prior)) = used.zip(prior) {
                                    self.note_context_usage(
                                        ws_id,
                                        task_id,
                                        turn_id,
                                        used,
                                        prior.window_tokens.into(),
                                    )
                                    .await;
                                } else if let Some((used, window)) = run.compaction_context.take() {
                                    self.note_context_usage(ws_id, task_id, turn_id, used, window)
                                        .await;
                                } else {
                                    self.inner
                                        .store
                                        .clear_context_usage(task_id, turn_id)
                                        .await?;
                                    self.emit_delta(CoreEvent::TaskChanged {
                                        workspace_id: ws_id,
                                        task_id,
                                    });
                                }
                                self.record_notice(task_id, turn_id, "上下文已压缩").await;
                            }
                            if manual_compaction {
                                run.finished = Some(if completed {
                                    Finish::Done {
                                        changed_files: Vec::new(),
                                        files: Vec::new(),
                                    }
                                } else {
                                    Finish::Failed("提供方未确认上下文压缩，请检查会话状态".into())
                                });
                                run.cancellation.cancel();
                            } else if run.stop_requested {
                                run.finished = Some(Finish::Stopped);
                            } else {
                                if !completed {
                                    self.record_notice(
                                        task_id,
                                        turn_id,
                                        "自动压缩未完成，继续发送当前消息",
                                    )
                                    .await;
                                }
                                self.inner.store.mark_delivery(turn_id, "sending").await?;
                                for e in run.protocol.prompt_with_images(
                                    &run.wire_prompt,
                                    &run.images,
                                    None,
                                )? {
                                    if let ade_core::providers::Effect::Send(value) = e {
                                        run.stdin.send(&value).await?;
                                    }
                                }
                            }
                        }
                        ade_core::providers::Effect::Notice(msg) => {
                            self.record_notice(task_id, turn_id, msg).await;
                        }
                        ade_core::providers::Effect::Quota(value) => {
                            self.note_provider_quota(profile, &value).await;
                        }
                        ade_core::providers::Effect::Failed(reason) => {
                            run.finished = Some(Finish::Failed(reason.into()));
                            run.cancellation.cancel();
                        }
                        ade_core::providers::Effect::Completed => {
                            run.finished = Some(Finish::Done {
                                changed_files: Vec::new(),
                                files: Vec::new(),
                            });
                            run.cancellation.cancel();
                        }
                        ade_core::providers::Effect::Stopped { .. } => {
                            run.finished = Some(Finish::Stopped);
                            run.cancellation.cancel();
                        }
                    }
                }
            }
            Ok(Some(_)) => {}
            Ok(None) => {
                run.stdout_open = false;
                if run.process_exit.is_some() {
                    run.finished = Some(if run.stop_requested {
                        Finish::Stopped
                    } else {
                        exit_failure(&run.stderr_buf, run.process_exit.as_ref())
                    });
                }
            }
            Err(err) => {
                run.finished = Some(Finish::Failed(format!("读取 CLI 输出失败: {err}")));
                run.cancellation.cancel();
            }
        }
        Ok(())
    }

    /// 来自界面的控制指令：停止、插话、回答审批或追问。
    pub(super) async fn turn_control(
        &self,
        run: &mut TurnRun<'_>,
        ctrl: Option<TurnControl>,
    ) -> Result<()> {
        let task_id = run.task_id;
        let turn_id = run.turn_id;
        let ws_id = run.ws_id;
        match ctrl {
            Some(control @ (TurnControl::Stop | TurnControl::StopAndAdvance)) => {
                run.stop_requested = true;
                run.steer_requested |= matches!(control, TurnControl::StopAndAdvance);
                if let Ok(effects) = run.protocol.interrupt() {
                    for effect in effects {
                        match effect {
                            ade_core::providers::Effect::Send(value) => {
                                let _ = run.stdin.send(&value).await;
                            }
                            ade_core::providers::Effect::ApprovalCancelled(id) => {
                                let key = id.to_string();
                                if run.pending_approvals.remove(&key).is_some() {
                                    let state = self
                                        .inner
                                        .store
                                        .resolve_request(task_id, turn_id, &key, "cancelled", false)
                                        .await?;
                                    self.emit_request_state(ws_id, task_id, state);
                                }
                            }
                            _ => (),
                        }
                    }
                }
                if !run.kill_scheduled {
                    run.kill_scheduled = true;
                    let cancel_clone = run.cancellation.clone();
                    tokio::spawn(async move {
                        sleep(Duration::from_secs(3)).await;
                        cancel_clone.cancel();
                    });
                }
            }
            Some(TurnControl::Steer {
                promote,
                message,
                reply,
            }) => {
                let result: Result<()> = async {
                    ensure!(!run.steer_expired, "上次插话未获确认，本轮请使用排队");
                    ensure!(
                        run.steering.is_none() && !run.stop_requested && run.ready,
                        "上一条插话尚未确认或当前轮次无法插话"
                    );
                    let (prompt, images) = self
                        .resolve_input(task_id, &message.prompt, &message.refs)
                        .await?;
                    let effects =
                        run.protocol
                            .prompt_with_images(&prompt, &images, Some(message.id))?;
                    self.inner
                        .store
                        .begin_steer(task_id, turn_id, &message, promote)
                        .await?;
                    for effect in effects {
                        if let ade_core::providers::Effect::Send(value) = effect {
                            if let Err(err) = run.stdin.send(&value).await {
                                self.inner
                                    .store
                                    .finish_steer(task_id, turn_id, &message, "uncertain")
                                    .await?;
                                return Err(err);
                            }
                        }
                    }
                    Ok(())
                }
                .await;
                match result {
                    Ok(()) => {
                        run.steering = Some(context::PendingSteer {
                            message,
                            reply,
                            deadline: tokio::time::Instant::now() + Duration::from_secs(30),
                        })
                    }
                    Err(err) => {
                        let _ = reply.send(Err(err));
                    }
                }
            }
            Some(TurnControl::Approve {
                request_id,
                answer,
                reply,
            }) => {
                let deny = matches!(answer, RequestAnswer::Approval(ApprovalDecision::Deny));
                let preparation = (|| -> Result<_> {
                    let request = run
                        .pending_approvals
                        .get(&request_id)
                        .context("审批或追问已失效")?;
                    let remember = match &answer {
                        RequestAnswer::Approval(
                            ApprovalDecision::AllowSession
                            | ApprovalDecision::AllowAlways
                            | ApprovalDecision::AllowGlobal,
                        ) => Some(request.rule.clone().context("当前请求仅支持允许本次")?),
                        _ => None,
                    };
                    let effects = match &answer {
                        RequestAnswer::Approval(_) => {
                            run.protocol.decide(&request.raw_id, !deny)?
                        }
                        RequestAnswer::Input(Some(answers)) => run
                            .protocol
                            .answer_input(&request.raw_id, answers.clone())?,
                        RequestAnswer::Input(None) => {
                            run.protocol.decline_input(&request.raw_id)?
                        }
                    };
                    Ok((effects, remember))
                })();
                let (effects, remember) = match preparation {
                    Ok(value) => value,
                    Err(err) => {
                        let _ = reply.send(Err(err));
                        return Ok(());
                    }
                };
                run.pending_approvals.remove(&request_id);
                let result: Result<()> = async {
                    for effect in effects {
                        match effect {
                            ade_core::providers::Effect::Send(value) => {
                                run.stdin.send(&value).await?
                            }
                            ade_core::providers::Effect::ApprovalCancelled(id) => {
                                let key = id.to_string();
                                if run.pending_approvals.remove(&key).is_some() {
                                    self.inner
                                        .store
                                        .resolve_request(task_id, turn_id, &key, "cancelled", false)
                                        .await?;
                                }
                            }
                            _ => (),
                        }
                    }
                    let status = match answer {
                        RequestAnswer::Approval(ApprovalDecision::Deny) => "denied",
                        RequestAnswer::Approval(_) => "allowed",
                        RequestAnswer::Input(Some(_)) => "answered",
                        RequestAnswer::Input(None) => "declined",
                    };
                    let state = self
                        .inner
                        .store
                        .resolve_request(task_id, turn_id, &request_id, status, deny)
                        .await?;
                    self.emit_request_state(ws_id, task_id, state);
                    if let Some((mut scope, fingerprint)) = remember {
                        match answer {
                            RequestAnswer::Approval(ApprovalDecision::AllowAlways) => {
                                self.inner
                                    .store
                                    .remember_approval(&scope, &fingerprint)
                                    .await?
                            }
                            RequestAnswer::Approval(ApprovalDecision::AllowGlobal) => {
                                scope.workspace_id = None;
                                self.inner
                                    .store
                                    .remember_approval(&scope, &fingerprint)
                                    .await?;
                            }
                            RequestAnswer::Approval(ApprovalDecision::AllowSession) => {
                                self.inner
                                    .session_approvals
                                    .lock()
                                    .await
                                    .entry(task_id)
                                    .or_default()
                                    .insert((scope.profile_id, scope.cwd, fingerprint));
                            }
                            _ => (),
                        }
                    }
                    Ok(())
                }
                .await;
                if let Err(err) = &result {
                    run.finished = Some(Finish::Failed(format!("处理会话请求失败: {err}")));
                    run.cancellation.cancel();
                } else if deny {
                    run.stop_requested = true;
                    run.steer_requested = true;
                    if !run.kill_scheduled {
                        run.kill_scheduled = true;
                        let cancel_clone = run.cancellation.clone();
                        tokio::spawn(async move {
                            sleep(Duration::from_secs(2)).await;
                            cancel_clone.cancel();
                        });
                    }
                }
                let _ = reply.send(result);
            }
            None => {}
        }
        Ok(())
    }
}

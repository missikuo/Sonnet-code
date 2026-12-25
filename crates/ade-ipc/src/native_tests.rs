use super::*;
use ade_core::{Note, Reference};
use tempfile::TempDir;

fn native_effort(provider: Provider, default: &str) -> Option<String> {
    if let Ok(value) = std::env::var("SONNET_NATIVE_EFFORT") {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return None;
        }
        return (provider != Provider::Antigravity).then(|| trimmed.to_owned());
    }
    (provider == Provider::Codex).then(|| default.to_owned())
}

fn native_model(provider: Provider) -> String {
    let (var, default) = match provider {
        Provider::Codex => ("SONNET_NATIVE_CODEX_MODEL", "gpt-6.2-sol"),
        Provider::Antigravity => ("SONNET_NATIVE_AGY_MODEL", "gemini-helium-high"),
        Provider::Pi => ("SONNET_NATIVE_PI_MODEL", "deepseek/deepseek-flash"),
    };
    std::env::var(var)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| default.to_owned())
}

async fn wait_for_native_task(svc: &DesktopService, id: Uuid, seconds: u64) -> Result<Task> {
    tokio::time::timeout(Duration::from_secs(seconds), async {
        loop {
            let task = svc.get_task(id).await?;
            if !task.state.is_live() || task.state == TaskState::Ask {
                return Ok(task);
            }
            sleep(Duration::from_millis(150)).await;
        }
    })
    .await?
}

#[tokio::test]
#[ignore = "需要明确授权使用本机 CLI 的订阅"]
async fn native_structured_question_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let (provider, tool) = match std::env::var("SONNET_NATIVE_PROVIDER")?.as_str() {
        "codex" => (Provider::Codex, "sonnet_ask_user"),
        "pi" => (Provider::Pi, "ask_user"),
        _ => bail!("未知的追问测试通道"),
    };
    let model = native_model(provider);
    let account = svc
        .add_profile(provider, "CLI 追问验收".into(), vec![model.clone()])
        .await?;
    let task = svc.create_task(ws.id).await?;
    svc.send_prompt(SendInput {
        task_id: task.id,
        prompt: format!("Call your {tool} tool now. Ask exactly one multiple-choice question: Which label should the plan use? Give the options Blue and Green. Do not read or modify files. After receiving the answer, propose a one-sentence plan that repeats the chosen label verbatim."),
        refs: Vec::new(),
        profile_id: account.id,
        model,
        effort: native_effort(provider, "medium"),
        mode: ApprovalMode::Plan,
        dir: TaskDir::Current,
        conflict: None,
    }).await?;
    let result = tokio::time::timeout(Duration::from_secs(75), async {
        loop {
            let active = svc.get_task(task.id).await?;
            let turn = active.turns.last().context("缺少轮次")?;
            if let Some(request) = &turn.approval {
                let questions = request.questions.as_ref().context("收到审批，预期为追问")?;
                ensure!(
                    svc.decide_approval(
                        task.id,
                        turn.id,
                        request.id.clone(),
                        ApprovalDecision::AllowOnce
                    )
                    .await
                    .is_err(),
                    "普通审批处理了追问"
                );
                let answers = questions
                    .iter()
                    .map(|question| (question.id.clone(), vec!["Green".into()]))
                    .collect();

                svc.answer_user_input(task.id, turn.id, request.id.clone(), Some(answers))
                    .await?;

                break;
            }
            ensure!(
                active.state.is_live(),
                "未收到追问，轮次状态 {:?}，错误 {:?}",
                active.state,
                turn.error
            );
            sleep(Duration::from_millis(150)).await;
        }
        loop {
            let active = svc.get_task(task.id).await?;
            if !active.state.is_live() {
                let turn = active.turns.last().context("缺少轮次")?;
                ensure!(
                    active.state == TaskState::Done,
                    "回答后轮次状态 {:?}，错误 {:?}",
                    active.state,
                    turn.error
                );
                ensure!(
                    turn.proposed_plan
                        .as_deref()
                        .unwrap_or(&turn.reply)
                        .contains("Green"),
                    "计划未包含已提交的选项"
                );
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(150)).await;
        }
    })
    .await;
    svc.shutdown().await;
    result?
}

#[tokio::test]
#[ignore = "需要明确授权使用本机 CLI 的订阅"]
async fn native_reference_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let provider = match std::env::var("SONNET_NATIVE_PROVIDER")?.as_str() {
        "codex" => Provider::Codex,
        "agy" => Provider::Antigravity,
        "pi" => Provider::Pi,
        _ => bail!("未知通道"),
    };
    let model = native_model(provider);
    let account = svc
        .add_profile(provider, "CLI 验收".into(), vec![model.clone()])
        .await?;
    let task = svc.create_task(ws.id).await?;
    let first = Uuid::new_v4().simple().to_string()[..8].to_string();
    let second = Uuid::new_v4().simple().to_string()[..8].to_string();
    let note = svc
        .inner
        .store
        .save_note(
            ws.id,
            Note {
                id: Uuid::new_v4(),
                title: "测试".into(),
                body_md: second.clone(),
                edited_at: Utc::now(),
            },
        )
        .await?;
    fs::write(repo.join("sample.txt"), &first)?;
    let input=SendInput{task_id:task.id,profile_id:account.id,model,prompt:"Only return the two strings from the two supplied content fields, in order, separated by a space. Do not call any tools.".into(),refs:vec![Reference::File{path:"sample.txt".into()},Reference::Note{id:note.id}],effort:native_effort(provider,"high"),mode:if provider==Provider::Codex{ApprovalMode::ReadOnly}else{ApprovalMode::Ask},dir:TaskDir::Current,conflict:None};
    svc.send_prompt(input).await?;
    fs::write(repo.join("sample.txt"), "replaced")?;
    svc.inner.store.delete_note(ws.id, note.id).await?;
    let result = wait_for_native_task(&svc, task.id, 125).await?;
    let turn = result.turns.last().unwrap();
    if result.state != TaskState::Done {
        svc.shutdown().await;
        bail!(
            "状态 {:?}，错误 {:?}，事件 {:?}",
            result.state,
            turn.error,
            turn.steps.iter().map(|s| &s.name).collect::<Vec<_>>()
        );
    }
    ensure!(
        turn.reply.contains(&first) && turn.reply.contains(&second),
        "引用内容不匹配"
    );
    ensure!(turn.native_session_id.is_some(), "未保存原生会话标识");
    svc.shutdown().await;
    Ok(())
}

#[tokio::test]
#[ignore = "需要明确授权使用本机 CLI 的订阅"]
async fn native_compaction_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let task = svc.create_task(ws.id).await?;
    let (provider, mode) = match std::env::var("SONNET_NATIVE_PROVIDER")?.as_str() {
        "codex" => (Provider::Codex, ApprovalMode::ReadOnly),
        "pi" => (Provider::Pi, ApprovalMode::Auto),
        "agy" => (Provider::Antigravity, ApprovalMode::Ask),
        _ => bail!("未知通道"),
    };
    let model = native_model(provider);
    let account = svc
        .add_profile(provider, "CLI 验收".into(), vec![model.clone()])
        .await?;
    let marker = Uuid::new_v4().simple().to_string()[..8].to_string();
    let mut rounds = vec![
        format!("Remember this project marker for later: {marker}. Reply only SIA_OK. Do not call tools."),
        "/compact".to_owned(),
        "Reply only with the project marker I asked you to remember. Do not call tools.".to_owned(),
    ];
    if provider == Provider::Codex {
        rounds.push("Reply again only with the project marker. Do not call tools.".to_owned());
    }
    let mut session = None;
    for (index, prompt) in rounds.into_iter().enumerate() {
        if index == 3 {
            let current = svc.get_task(task.id).await?;
            let mut usage = current.context_usage.context("Codex 未上报上下文用量")?;
            usage.used_tokens = usage.window_tokens;
            svc.inner.store.update_context_usage(task.id, usage).await?;
        }
        svc.send_prompt(SendInput {
            task_id: task.id,
            profile_id: account.id,
            prompt,
            refs: Vec::new(),
            model: model.clone(),
            effort: native_effort(provider, "medium"),
            mode,
            dir: TaskDir::Current,
            conflict: None,
        })
        .await?;
        let result = wait_for_native_task(&svc, task.id, 90).await?;
        let turn = result.turns.last().context("缺少轮次")?;
        ensure!(
            result.state == TaskState::Done,
            "第 {} 轮状态 {:?}，错误 {:?}",
            index + 1,
            result.state,
            turn.error
        );
        let native_session = turn
            .native_session_id
            .as_ref()
            .context("缺少原生会话标识")?;
        if let Some(previous) = &session {
            ensure!(native_session == previous, "压缩后原生会话已更换");
        } else {
            session = Some(native_session.clone());
        }
        if index > 1 {
            ensure!(turn.reply.contains(&marker), "压缩后上下文缺失");
        }
        if index == 3 {
            ensure!(
                turn.steps
                    .iter()
                    .any(|step| step.input.contains("上下文已压缩")),
                "自动压缩未完成"
            );
            let samples = svc.list_usage(None, Some(account.id)).await?;
            ensure!(
                samples
                    .iter()
                    .any(|sample| sample.tokens_reasoning.is_some() && sample.tokens_out > 0),
                "未持久化原生推理用量"
            );
            ensure!(
                samples.iter().all(|sample| sample
                    .tokens_reasoning
                    .is_none_or(|n| n <= sample.tokens_out)),
                "推理 Token 超出输出总量"
            );
            let mut settings = svc.compaction_settings().await?;
            settings.compact_percent = 70;
            settings.compact_idle = true;
            svc.save_preferences(settings).await?;
            let mut usage = result
                .context_usage
                .clone()
                .context("自动压缩后没有上报用量")?;
            usage.used_tokens = usage.window_tokens.saturating_mul(3) / 4;
            svc.inner.store.update_context_usage(task.id, usage).await?;
            svc.try_idle_compaction(task.id, turn.id).await?;
            let idle = wait_for_native_task(&svc, task.id, 90).await?;
            let compacted = idle.turns.last().context("缺少空闲压缩轮次")?;
            ensure!(
                idle.state == TaskState::Done
                    && compacted.id != turn.id
                    && compacted.prompt == "/compact"
                    && compacted.native_session_id.as_ref() == Some(native_session)
                    && compacted
                        .steps
                        .iter()
                        .any(|step| step.input.contains("上下文已压缩")),
                "空闲压缩未获得原生确认，状态 {:?}，错误 {:?}",
                idle.state,
                compacted.error
            );
        }
    }
    svc.shutdown().await;
    Ok(())
}

#[tokio::test]
#[ignore = "需要明确授权使用本机 CLI 的订阅"]
async fn native_handoff_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let task = svc.create_task(ws.id).await?;
    let codex_model = native_model(Provider::Codex);
    let codex = svc
        .add_profile(
            Provider::Codex,
            "Codex 验收".into(),
            vec![codex_model.clone()],
        )
        .await?;
    let (target_provider, target_mode, target_label) =
        if std::env::var("SONNET_NATIVE_HANDOFF_PROVIDER").as_deref() == Ok("agy") {
            (Provider::Antigravity, ApprovalMode::Ask, "Antigravity")
        } else {
            (Provider::Pi, ApprovalMode::Auto, "Pi")
        };
    let target_model = native_model(target_provider);
    let target = svc
        .add_profile(
            target_provider,
            format!("{target_label} 验收"),
            vec![target_model.clone()],
        )
        .await?;
    let first = Uuid::new_v4().simple().to_string()[..8].to_string();
    let second = Uuid::new_v4().simple().to_string()[..8].to_string();
    let rounds = [
        (&codex, format!("Remember this first marker for later: {first}. Reply only OK. Do not call tools.")),
        (&target, format!("Remember this second marker: {second}. Reply only with the first marker from my earlier message. Do not call tools.")),
        (&codex, "Reply only with the second marker from my previous message. Do not call tools.".to_owned()),
    ];
    let mut replies = Vec::new();
    let mut sessions = Vec::new();
    for (profile, prompt) in rounds {
        let is_codex = profile.provider == Provider::Codex;
        let model = if is_codex {
            codex_model.clone()
        } else {
            target_model.clone()
        };
        let mode = if is_codex {
            ApprovalMode::ReadOnly
        } else {
            target_mode
        };
        let effort = native_effort(profile.provider, "medium");
        svc.edit_task(
            task.id,
            TaskEdit::Options {
                profile_id: Some(profile.id),
                model: Some(model.clone()),
                effort: effort.clone(),
                mode,
                dir: TaskDir::Current,
            },
        )
        .await?;
        svc.send_prompt(SendInput {
            task_id: task.id,
            profile_id: profile.id,
            prompt,
            refs: Vec::new(),
            model,
            effort,
            mode,
            dir: TaskDir::Current,
            conflict: None,
        })
        .await?;
        let result = wait_for_native_task(&svc, task.id, 90).await?;
        let turn = result.turns.last().context("缺少轮次")?;
        ensure!(
            result.state == TaskState::Done,
            "{} 状态 {:?}，错误 {:?}",
            profile.label,
            result.state,
            turn.error
        );
        replies.push(turn.reply.clone());
        sessions.push(turn.native_session_id.clone().context("缺少原生会话标识")?);
    }
    ensure!(
        replies[1].contains(&first),
        "{target_label} 未接收到 Codex 上下文，返回 {} 字符，包含第二个标记 {}，返回 OK {}",
        replies[1].len(),
        replies[1].contains(&second),
        replies[1].trim() == "OK"
    );
    ensure!(
        replies[2].contains(&second),
        "Codex 未接收到 {target_label} 的增量上下文"
    );
    ensure!(
        sessions[0] == sessions[2] && sessions[0] != sessions[1],
        "原生会话复用不符合账号边界"
    );
    svc.shutdown().await;
    Ok(())
}

#[tokio::test]
#[ignore = "需要授权使用本机 Codex"]
async fn native_steer_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let model = native_model(Provider::Codex);
    let account = svc
        .add_profile(Provider::Codex, "插话验收".into(), vec![model.clone()])
        .await?;
    let task = svc.create_task(ws.id).await?;
    let mut input = SendInput {
        task_id: task.id,
        profile_id: account.id,
        model,
        prompt: "Read a.txt and return only its first word. No modifications.".into(),
        refs: vec![],
        effort: native_effort(Provider::Codex, "high"),
        mode: ApprovalMode::ReadOnly,
        dir: TaskDir::Current,
        conflict: None,
    };
    let first = Uuid::new_v4();
    svc.send_with_id(input.clone(), first, None).await?;
    tokio::time::timeout(Duration::from_secs(40), async {
        while svc.inner.store.awaiting_delivery(first).await? {
            sleep(Duration::from_millis(30)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    let token = Uuid::new_v4().simple().to_string()[..8].to_string();
    input.prompt = format!("Change of task: no tools needed. Reply exactly {token}.");
    let queued = Uuid::new_v4();
    ensure!(matches!(
        svc.send_with_id(input.clone(), queued, Some("queue"))
            .await?,
        SendResult::Queued { .. }
    ));
    sleep(Duration::from_millis(450)).await;
    let result = svc.send_with_id(input, queued, Some("promote")).await;
    if result.is_err() {
        svc.shutdown().await;
    }
    ensure!(matches!(result?, SendResult::Steered { .. }));
    let done = wait_for_native_task(&svc, task.id, 100).await?;
    svc.shutdown().await;
    ensure!(
        done.turns.len() == 1 && done.queue.is_empty(),
        "插话重复执行"
    );
    ensure!(done.turns[0].steps.iter().any(|step|step.id==queued.to_string()&&step.status.as_deref()==Some("accepted")),"缺少成功回执");
    ensure!(
        done.turns[0].reply.contains(&token),
        "插话未生效，状态 {:?}",
        done.state
    );
    Ok(())
}

#[tokio::test]
#[ignore = "需要授权使用本机 Codex"]
async fn native_parallel_children() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let data = root.path().join("data");
    let svc = DesktopService::open(data.clone(), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let model = native_model(Provider::Codex);
    let account = svc
        .add_profile(Provider::Codex, "委派验收".into(), vec![model.clone()])
        .await?;
    let parent = svc.create_task(ws.id).await?.id;
    let turn = Uuid::new_v4();
    svc.inner
        .store
        .send_once(
            SendInput {
                task_id: parent,
                profile_id: account.id,
                model,
                prompt: "核对两个独立任务".into(),
                refs: vec![],
                effort: native_effort(Provider::Codex, "medium"),
                mode: ApprovalMode::Auto,
                dir: TaskDir::Current,
                conflict: None,
            },
            turn,
        )
        .await?;
    let mut jobs = vec![];
    for label in ["first", "second"] {
        let token = Uuid::new_v4().simple().to_string()[..8].to_string();
        let args = serde_json::json!({"action":"start","id":"","goal":format!("For {label} return only {token} without using tools."),"completion":"Repeat the value exactly; no other actions.","files":[]});
        let ack = svc.child_command(parent, turn, args).await?;
        let child = Uuid::parse_str(ack.split_whitespace().last().unwrap())?;
        jobs.push((child, token));
    }
    let mut paths = vec![];
    for (id, token) in &jobs {
        let reply = svc
            .child_command(parent, turn, serde_json::json!({"action":"wait","id":id}))
            .await?;
        let result = svc.get_task(*id).await?;
        ensure!(
            result.state == TaskState::Done,
            "委派状态 {:?} 详情 {:?}",
            result.state,
            result.turns[0].error
        );
        ensure!(
            result.turns.len() == 1
                && result.turns[0].reply.contains(token)
                && reply.contains(token)
        );
        let (_, _, cwd) = svc.task_root(*id).await?;
        let git = git::discover(&cwd)?;
        ensure!(
            git.head == git::discover(&repo)?.head && git.branch.as_ref() == Some(&result.branch)
        );
        let terminal = svc.terminal_open(*id, 100, 40).await?;
        svc.terminal_write(
            terminal,
            format!("Set-Content -LiteralPath shared.txt -Value '{token}' -NoNewline\r"),
        )
        .await?;
        tokio::time::timeout(Duration::from_secs(12), async {
            while fs::read_to_string(cwd.join("shared.txt")).ok().as_ref() != Some(token) {
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("终端未在目标目录写入")?;
        svc.terminal_close(terminal).await?;
        paths.push(cwd);
    }
    ensure!(paths[0] != paths[1] && !repo.join("shared.txt").exists());
    for (index, path) in paths.iter().enumerate() {
        ensure!(fs::read_to_string(path.join("shared.txt"))? == jobs[index].1);
    }
    let context = svc.parent_context(&svc.get_task(parent).await?).await?;
    ensure!(jobs.iter().all(|(_, token)| context.contains(token)));
    svc.inner
        .store
        .finish(parent, turn, Finish::Stopped, false)
        .await?;
    svc.shutdown().await;
    drop(svc);
    let reopened = DesktopService::open(data, None).await?;
    for (id, _) in jobs {
        ensure!(reopened.get_task(id).await?.parent_id == Some(parent));
        reopened.task_root(id).await?;
    }
    reopened.shutdown().await;
    Ok(())
}

#[tokio::test]
#[ignore = "需要明确授权使用本机 CLI 的订阅"]
async fn native_image_roundtrip() -> Result<()> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    svc.inner
        .native_cli
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let provider = match std::env::var("SONNET_NATIVE_PROVIDER")?.as_str() {
        "codex" => Provider::Codex,
        "agy" => Provider::Antigravity,
        "pi" => Provider::Pi,
        _ => bail!("未知通道"),
    };
    let model = native_model(provider);
    let color = ["red", "green", "blue", "yellow"][Uuid::new_v4().as_bytes()[0] as usize % 4];
    let sample = std::process::Command::new("pwsh.exe")
        .current_dir(&repo)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            r#"Add-Type -AssemblyName System.Drawing
        $img=[System.Drawing.Bitmap]::new(96,96)
        $g=[System.Drawing.Graphics]::FromImage($img)
        $g.Clear([System.Drawing.Color]::FromName($env:FIXTURE_COLOR))
        $stream=[System.IO.MemoryStream]::new()
        $img.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
        [Convert]::ToBase64String($stream.ToArray())"#,
        ])
        .env("FIXTURE_COLOR", color)
        .output()?;
    ensure!(sample.status.success());
    let image = svc
        .stage_attachment(
            "clipboard.png".into(),
            String::from_utf8(sample.stdout)?.trim().into(),
        )
        .await?;
    let account = svc
        .add_profile(provider, "图片验收".into(), vec![model.clone()])
        .await?;
    let task = svc.create_task(ws.id).await?;
    svc.send_prompt(SendInput{task_id:task.id,profile_id:account.id,model,prompt:"Reply with the color of the supplied picture. Choose one word: red, green, blue, yellow. Do not use tools.".into(),refs:vec![image],effort:native_effort(provider,"medium"),mode:if provider==Provider::Codex{ApprovalMode::ReadOnly}else{ApprovalMode::Ask},dir:TaskDir::Current,conflict:None}).await?;
    let done = wait_for_native_task(&svc, task.id, 100).await?;
    svc.shutdown().await;
    ensure!(
        done.state == TaskState::Done && done.turns[0].reply.to_ascii_lowercase().contains(color),
        "图片未识别 {:?} {:?}",
        done.state,
        done.turns[0].error
    );
    Ok(())
}

#[tokio::test]
#[ignore = "需要授权使用本机 Codex，强制终止临时测试服务进程"]
async fn native_interrupt_while_waiting_for_answer() -> Result<()> {
    if let Some(dir) = std::env::var_os("SONNET_TEST_INTERRUPT_DIR") {
        let root = PathBuf::from(dir);
        let repo = root.join("repo");
        fs::create_dir(&repo)?;
        super::tests::init_repo(&repo);
        let svc = DesktopService::open(root.join("data"), None).await?;
        svc.inner
            .native_cli
            .store(true, std::sync::atomic::Ordering::Relaxed);
        let ws = svc.open_workspace(repo.display().to_string()).await?;
        let model = native_model(Provider::Codex);
        let profile = svc
            .add_profile(Provider::Codex, "中断验收".into(), vec![model.clone()])
            .await?;
        let id = svc.create_task(ws.id).await?.id;
        let input = |prompt: &str| SendInput {
            task_id: id,
            profile_id: profile.id,
            prompt: prompt.into(),
            refs: vec![],
            model: model.clone(),
            effort: native_effort(Provider::Codex, "medium"),
            mode: ApprovalMode::Plan,
            dir: TaskDir::Current,
            conflict: None,
        };
        svc.send_prompt(input("Call sonnet_ask_user now. Ask me to choose Green or Blue. Wait for my answer. Do not use other tools or access files.")).await?;
        let waiting = wait_for_native_task(&svc, id, 75).await?;
        ensure!(
            waiting.state == TaskState::Ask
                && waiting
                    .turns
                    .last()
                    .and_then(|t| t.approval.as_ref()?.questions.as_ref())
                    .is_some(),
            "没有进入真实追问状态"
        );
        svc.send_with_id(
            input("Follow up after confirmation only."),
            Uuid::new_v4(),
            Some("queue"),
        )
        .await?;
        ensure!(svc.get_task(id).await?.queue.len() == 1, "消息未入队");
        fs::write(root.join("ready"), id.to_string())?;
        sleep(Duration::from_secs(120)).await;
        bail!("测试进程未按预期终止")
    }
    let root = TempDir::new()?;
    let mut child = tokio::process::Command::new(std::env::current_exe()?)
        .args([
            "--exact",
            "service::native_tests::native_interrupt_while_waiting_for_answer",
            "--ignored",
            "--nocapture",
        ])
        .env("SONNET_TEST_INTERRUPT_DIR", root.path())
        .kill_on_drop(true)
        .spawn()?;
    let id = tokio::time::timeout(Duration::from_secs(100), async {
        loop {
            if let Ok(value) = fs::read_to_string(root.path().join("ready")) {
                if let Ok(id) = Uuid::parse_str(&value) {
                    return Ok::<_, anyhow::Error>(id);
                }
            }
            ensure!(child.try_wait()?.is_none(), "子进程未进入等待状态");
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await??;
    child.kill().await?;
    let svc = DesktopService::open(root.path().join("data"), None).await?;
    let task = svc.get_task(id).await?;
    ensure!(
        task.state == TaskState::Paused && task.turns.len() == 1,
        "重启后没有暂停"
    );
    let last = &task.turns[0];
    ensure!(
        last.native_session_id.is_some()
            && last.approval.is_none()
            && last.pending_approvals.is_empty()
            && last
                .error
                .as_deref()
                .is_some_and(|s| s.contains("审批") || s.contains("追问")),
        "重启后请求仍然可提交或缺少中断原因"
    );
    ensure!(
        task.queue.len() == 1 && task.queue[0].prompt == "Follow up after confirmation only.",
        "排队消息丢失"
    );
    ensure!(svc.inner.turns.lock().await.is_empty(), "重启后重放了请求");
    svc.shutdown().await;
    Ok(())
}

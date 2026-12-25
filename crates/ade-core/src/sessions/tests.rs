use super::*;
use tempfile::TempDir;

async fn setup() -> Result<(TempDir, SessionStore, Uuid, Uuid)> {
    let dir = tempfile::tempdir()?;
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    let ws = db.open_workspace(dir.path()).await?;
    let id = Uuid::new_v4();
    db.save_profile(&ProviderProfile {
        id,
        provider: Provider::Codex,
        label: "工作".into(),
        models: vec!["m".into(), "x".into()],
        auth_strategy: AuthStrategy::IsolatedHome,
        isolated_home: dir.path().join("home"),
        plan: "个人".into(),
    })
    .await?;
    Ok((dir, db, ws.id, id))
}

fn send(task_id: Uuid, profile_id: Uuid, prompt: &str) -> SendInput {
    SendInput {
        task_id,
        prompt: prompt.into(),
        refs: vec![],
        profile_id,
        model: "m".into(),
        effort: None,
        mode: ApprovalMode::Ask,
        dir: TaskDir::Current,
        conflict: None,
    }
}

fn start(outcome: SendOutcome) -> Task {
    let SendOutcome::Start { task } = outcome else {
        panic!("预期立即运行: {outcome:?}")
    };
    task
}

fn done() -> Finish {
    Finish::Done {
        files: vec![],
        changed_files: vec![],
    }
}
fn request(id: &str) -> ApprovalRequest {
    ApprovalRequest {
        id: id.into(),
        title: "执行".into(),
        details: "测试".into(),
        questions: None,
        can_remember: false,
    }
}

#[tokio::test]
async fn cancellation_and_persisted_rules_keep_their_scope() -> Result<()> {
    let (dir, db, workspace_id, profile_id) = setup().await?;
    let id = db.create_task(workspace_id).await?.id;
    let task = start(db.send(send(id, profile_id, "测试审批队列")).await?);
    let turn = task.turns[0].id;
    for id_in_turn in ["a", "b", "c"] {
        assert!(db.request_approval(id, turn, request(id_in_turn)).await?);
    }
    assert_eq!(
        db.resolve_request(id, turn, "b", "cancelled", false)
            .await?,
        TaskState::Ask
    );
    assert_eq!(
        db.resolve_request(id, turn, "a", "cancelled", false)
            .await?,
        TaskState::Ask
    );
    assert_eq!(
        db.task(id).await?.turns[0].approval.as_ref().unwrap().id,
        "c"
    );
    assert_eq!(
        db.resolve_request(id, turn, "c", "answered", false).await?,
        TaskState::Run
    );
    assert!(!db.request_approval(id, turn, request("b")).await?);
    db.finish(id, turn, done(), false).await?;

    let rule = ApprovalRule {
        id: Uuid::new_v4(),
        workspace_id: Some(workspace_id),
        profile_id,
        cwd: dir.path().to_path_buf(),
        title: "运行测试".into(),
    };
    db.remember_approval(&rule, "pnpm test").await?;
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert!(db.matches_approval(&rule, "pnpm test").await?);
    assert!(!db.matches_approval(&rule, "pnpm test --watch").await?);
    assert!(
        !db.matches_approval(
            &ApprovalRule {
                profile_id: Uuid::new_v4(),
                ..rule.clone()
            },
            "pnpm test"
        )
        .await?
    );
    let other_project = ApprovalRule {
        workspace_id: Some(Uuid::new_v4()),
        ..rule.clone()
    };
    assert!(!db.matches_approval(&other_project, "pnpm test").await?);
    db.remove_approval_rule(rule.id).await?;
    assert!(!db.matches_approval(&rule, "pnpm test").await?);
    let global = ApprovalRule {
        id: Uuid::new_v4(),
        workspace_id: None,
        ..rule.clone()
    };
    db.remember_approval(&global, "pnpm test").await?;
    assert!(db.matches_approval(&other_project, "pnpm test").await?);
    Ok(())
}
fn file() -> Reference {
    Reference::File {
        path: "sample.txt".into(),
    }
}

#[tokio::test]
async fn restart_pauses_run_ask_and_wait_without_resending() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let c = db.create_task(ws).await?.id;
    let t = start(db.send(send(a, p, "首轮")).await?).turns[0].id;
    db.append_text(a, t, "部分输出").await?;
    db.native_session(a, t, "session-id".into()).await?;
    db.request_approval(a, t, request("1")).await?;
    db.send(send(a, p, "下一轮")).await?;
    db.send(SendInput {
        conflict: Some(ConflictChoice::Wait),
        ..send(b, p, "等")
    })
    .await?;
    db.send(SendInput {
        dir: TaskDir::Tree,
        ..send(c, p, "并行")
    })
    .await?;
    #[cfg(windows)]
    assert!(SessionStore::open(dir.path().join("test.db"))
        .await
        .is_err());
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    let recovered = db.open_workspace(dir.path().join(".")).await?;
    assert_eq!(recovered.id, ws);
    assert_eq!(recovered.tasks.len(), 3);
    for task in recovered.tasks {
        assert_eq!(task.state, TaskState::Paused);
        assert_eq!(task.turns.len(), 1);
        assert_eq!(task.turns[0].state, TaskState::Paused);
        assert!(task.turns[0].approval.is_none());
        assert!(task.turns[0].error.is_some());
    }
    let task = db.task(a).await?;
    assert_eq!(task.queue[0].prompt, "下一轮");
    assert_eq!(task.turns[0].reply, "部分输出");
    assert_eq!(
        task.turns[0].native_session_id.as_deref(),
        Some("session-id")
    );
    assert!(db.append_text(a, t, "过期").await.is_err());
    assert!(db.finish(a, t, done(), false).await.is_err());
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_sends_lock_directory_and_preserve_updates() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let (x, y) = tokio::join!(db.send(send(a, p, "一")), db.send(send(b, p, "二")));
    let (running, blocked) = match (x?, y?) {
        (SendOutcome::Start { task }, SendOutcome::Conflict { task: other })
        | (SendOutcome::Conflict { task: other }, SendOutcome::Start { task }) => (task, other),
        other => panic!("目录锁失效: {other:?}"),
    };
    assert_eq!(running.id, blocked.id);
    let id = running.id;
    let t = running.turns[0].id;
    let mut joins = tokio::task::JoinSet::new();
    for i in 0..20 {
        let db = db.clone();
        joins.spawn(async move {
            db.append_text(id, t, "字").await?;
            let result = db.send(send(id, p, &format!("队列{i}"))).await?;
            assert!(matches!(result, SendOutcome::Queued { .. }));
            Ok::<_, anyhow::Error>(())
        });
    }
    while let Some(result) = joins.join_next().await {
        result??;
    }
    let task = db.task(id).await?;
    assert_eq!(task.queue.len(), 20);
    assert_eq!(task.turns[0].reply, "字".repeat(20));
    assert!(db.delete_profile(p).await.is_err());
    assert!(db
        .send(SendInput {
            model: "x".into(),
            ..send(id, p, "错误")
        })
        .await
        .is_err());
    assert!(db
        .update_task(id, |task| {
            task.id = Uuid::new_v4();
            Ok(())
        })
        .await
        .is_err());
    assert!(db
        .update_task(id, |task| {
            task.state = TaskState::Closed;
            Ok(())
        })
        .await
        .is_err());
    assert!(db.delete_task(id).await.is_err());
    Ok(())
}

#[tokio::test]
async fn queues_are_fifo_by_workspace_and_transactional_on_failure() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let other = tempfile::tempdir()?;
    let ws2 = db.open_workspace(other.path()).await?.id;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let c = db.create_task(ws).await?.id;
    let d = db.create_task(ws2).await?.id;
    let e = db.create_task(ws).await?.id;
    let ta = start(db.send(send(a, p, "主目录")).await?).turns[0].id;
    let td = start(db.send(send(d, p, "另一个工作区")).await?).turns[0].id;
    let te = start(
        db.send(SendInput {
            conflict: Some(ConflictChoice::Current),
            ..send(e, p, "确认并行")
        })
        .await?,
    )
    .turns[0]
        .id;
    for id in [c, b] {
        let result = db
            .send(SendInput {
                conflict: Some(ConflictChoice::Wait),
                ..send(id, p, "等主目录")
            })
            .await?;
        let SendOutcome::Waiting { task } = result else {
            panic!()
        };
        assert_eq!(task.branch, format!("task/queued-{id}"));
    }
    assert!(db.finish(d, td, done(), true).await?.start.is_none());
    assert!(db.task(d).await?.unread);
    assert!(db.finish(a, ta, done(), false).await?.start.is_none());
    sqlx::query("CREATE TRIGGER fail_start BEFORE UPDATE ON session_tasks WHEN old.waiting IS NOT NULL BEGIN SELECT RAISE(ABORT,'injected'); END").execute(db.pool()).await?;
    let err = db.finish(e, te, done(), false).await.unwrap_err();
    assert!(err.to_string().contains("injected"));
    assert_eq!(db.task(e).await?.state, TaskState::Run);
    assert_eq!(db.task(c).await?.state, TaskState::Wait);
    sqlx::query("DROP TRIGGER fail_start")
        .execute(db.pool())
        .await?;
    let next = db.finish(e, te, done(), false).await?.start.unwrap();
    assert_eq!(next.id, c);
    assert_eq!(db.workspace_id(next.id).await?, ws);
    assert_eq!(db.task(b).await?.state, TaskState::Wait);
    let next = db
        .finish(c, next.turns[0].id, Finish::Failed("进程错误".into()), true)
        .await?
        .start
        .unwrap();
    assert_eq!(next.id, b);
    assert_eq!(
        db.task(c).await?.turns[0].error.as_deref(),
        Some("进程错误")
    );
    Ok(())
}

#[tokio::test]
async fn cancelling_directory_wait_preserves_followups() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    for count in 0..=2 {
        let a = db.create_task(ws).await?.id;
        let b = db.create_task(ws).await?.id;
        let running = start(db.send(send(a, p, "占用目录")).await?);
        let SendOutcome::Waiting { task } = db
            .send(SendInput {
                conflict: Some(ConflictChoice::Wait),
                ..send(b, p, "等待目录")
            })
            .await?
        else {
            panic!("预期目录等待");
        };
        let waiting = task.turns[0].id;
        for index in 0..count {
            db.send(SendInput {
                refs: vec![file()],
                ..send(b, p, &format!("追问 {index}"))
            })
            .await?;
        }
        let before = db.task(b).await?;
        assert!(db.cancel_waiting_turn(a, waiting, false).await.is_err());
        assert!(db
            .cancel_waiting_turn(b, Uuid::new_v4(), false)
            .await
            .is_err());
        assert!(db.finish(b, waiting, Finish::Stopped, false).await.is_err());
        let (x, y) = tokio::join!(
            db.cancel_waiting_turn(b, waiting, false),
            db.cancel_waiting_turn(b, waiting, false)
        );
        assert_ne!(x.is_ok(), y.is_ok());
        assert!(x.or(y)?.start.is_none());
        assert!(db
            .finish(a, running.turns[0].id, done(), false)
            .await?
            .start
            .is_none());
        let stopped = db.task(b).await?;
        assert_eq!(stopped.state, TaskState::Stop);
        assert_eq!(stopped.turns.len(), 1);
        assert_eq!(stopped.turns[0].id, waiting);
        assert_eq!(stopped.started_at, None);
        assert_eq!(to_string(&stopped.queue)?, to_string(&before.queue)?);
        if count == 2 {
            db.withdraw(b, before.queue[1].id).await?;
            assert_eq!(
                to_string(&db.task(b).await?.queue)?,
                to_string(&before.queue[..1])?
            );
        }
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_release_and_wait_cancellation_have_one_winner() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    for release_first in [Some(true), Some(false), None] {
        let a = db.create_task(ws).await?.id;
        let b = db.create_task(ws).await?.id;
        let running = start(db.send(send(a, p, "占用目录")).await?);
        let SendOutcome::Waiting { task } = db
            .send(SendInput {
                conflict: Some(ConflictChoice::Wait),
                ..send(b, p, "等待目录")
            })
            .await?
        else {
            panic!("预期目录等待");
        };
        let turn = task.turns[0].id;
        let release = db.finish(a, running.turns[0].id, done(), false);
        let cancel = db.cancel_waiting_turn(b, turn, false);
        let (released, cancelled) = match release_first {
            Some(true) => (release.await, cancel.await),
            Some(false) => {
                let cancelled = cancel.await;
                (release.await, cancelled)
            }
            None => tokio::join!(release, cancel),
        };
        let current = db.task(b).await?;
        if let Some(started) = released?.start {
            assert_eq!(started.id, b);
            assert!(cancelled.unwrap_err().to_string().contains("已开始执行"));
            assert_eq!(current.state, TaskState::Run);
            assert!(current.started_at.is_some());
            db.finish(b, turn, done(), false).await?;
        } else {
            assert!(cancelled?.start.is_none());
            assert_eq!(current.state, TaskState::Stop);
            assert!(current.started_at.is_none());
        }
    }
    Ok(())
}

#[tokio::test]
async fn approvals_are_scoped_and_stop_does_not_advance_local_queue() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let ta = start(db.send(send(a, p, "任务")).await?).turns[0].id;
    let tree = start(
        db.send(SendInput {
            conflict: Some(ConflictChoice::Tree),
            ..send(b, p, "并行")
        })
        .await?,
    );
    assert_eq!(tree.branch, format!("sonnet/task-{b}"));
    let tb = tree.turns[0].id;
    assert!(db.request_approval(a, ta, request("1")).await?);
    assert!(!db.request_approval(a, ta, request("1")).await?);
    assert!(db.request_approval(b, tb, request("1")).await?);
    assert!(db.request_approval(a, ta, request("2")).await?);
    assert!(db
        .approve(a, tb, "1", ApprovalDecision::Deny)
        .await
        .is_err());
    assert!(db
        .approve(a, ta, "2", ApprovalDecision::Deny)
        .await
        .is_err());
    assert!(db.finish(a, ta, done(), false).await.is_err());
    let once = db.approve(a, ta, "1", ApprovalDecision::AllowOnce).await?;
    assert_eq!(once.task.mode, ApprovalMode::Ask);
    assert_eq!(once.task.state, TaskState::Ask);
    assert_eq!(once.task.turns[0].approval.as_ref().unwrap().id, "2");
    assert!(!db.request_approval(a, ta, request("1")).await?);
    assert!(!db.request_approval(a, ta, request("2")).await?);
    let always = db
        .approve(a, ta, "2", ApprovalDecision::AllowSession)
        .await?;
    assert_eq!(always.task.mode, ApprovalMode::Ask);
    for id in [a, b] {
        db.send(send(id, p, "保留")).await?;
    }
    db.append_text(b, tb, "现场").await?;
    let denied = db.approve(b, tb, "1", ApprovalDecision::Deny).await?;
    assert!(denied.start.is_none());
    assert_eq!(denied.task.turns[0].reply, "现场");
    assert!(denied.task.turns[0].denied);
    let stopped = db.finish(a, ta, Finish::Stopped, false).await?;
    assert!(stopped.start.is_none());
    assert!(!stopped.task.turns[0].denied);
    for id in [a, b] {
        let task = db.task(id).await?;
        assert_eq!(task.state, TaskState::Stop);
        assert_eq!(task.queue.len(), 1);
    }
    Ok(())
}

#[tokio::test]
async fn queue_edit_rollback_archive_and_undo() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    assert!(db.send(send(a, p, "   ")).await.is_err());
    let task = start(
        db.send(SendInput {
            refs: vec![file()],
            ..send(a, p, &"诗".repeat(30))
        })
        .await?,
    );
    assert_eq!(task.title, "诗".repeat(24));
    let t = task.turns[0].id;
    db.snapshot(a, t, "refs/hidden/1".into()).await?;
    assert!(db.rollback(a, t).await.is_err());
    let call = ToolCall {
        status: None,
        id: "1".into(),
        name: "读".into(),
        input: "文件".into(),
        output: None,
    };
    db.tool_call(a, t, call.clone()).await?;
    db.tool_call(
        a,
        t,
        ToolCall {
            output: Some("完成".into()),
            ..call
        },
    )
    .await?;
    db.send(send(a, p, "改写")).await?;
    db.send(send(a, p, "撤回")).await?;
    let mut queue = db.task(a).await?.queue;
    assert_eq!(
        db.withdraw(a, queue.pop().unwrap().id).await?.prompt,
        "撤回"
    );
    let mut entry = queue.pop().unwrap();
    entry.refs.push(file());
    entry.prompt.clear();
    db.edit_queue(a, entry).await?;
    db.save_draft(a, "尚未发送".into(), vec![]).await?;
    let next = db.finish(a, t, done(), false).await?.start.unwrap();
    assert_eq!(next.id, a);
    assert_eq!(next.draft, "尚未发送");
    assert_eq!(next.turns[0].steps.len(), 1);
    assert_eq!(next.turns[1].refs.len(), 1);
    assert!(db.append_text(a, t, "迟到").await.is_err());
    db.finish(a, next.turns[1].id, done(), false).await?;
    db.update_task(a, |task| {
        task.log.push(Commit {
            sha: "abc".into(),
            message: "提交".into(),
            time: Utc::now(),
            files: vec![],
        });
        Ok(())
    })
    .await?;
    let restored = db.rollback(a, t).await?;
    assert!(restored.turns.is_empty() && restored.log.is_empty());
    assert_eq!(restored.draft, "诗".repeat(30));
    assert_eq!(restored.refs.len(), 1);
    db.update_task(a, |task| {
        task.state = TaskState::Closed;
        Ok(())
    })
    .await?;
    let new = start(db.send(send(a, p, "新会话")).await?);
    assert_ne!(a, new.id);
    assert_eq!(db.task(a).await?.state, TaskState::Closed);
    db.delete_task(a).await?;
    assert!(db.task(a).await.is_err());
    assert_eq!(db.restore_task(a).await?.id, a);
    assert_eq!(db.workspace(ws).await?.tasks.len(), 2);
    Ok(())
}

#[tokio::test]
async fn metadata_is_isolated_and_persistent() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let other = tempfile::tempdir()?;
    let ws2 = db.open_workspace(other.path()).await?.id;
    let note = db
        .save_note(
            ws,
            Note {
                id: Uuid::new_v4(),
                title: "笔记".into(),
                body_md: "# 测试".into(),
                edited_at: Utc::now(),
            },
        )
        .await?;
    let auto = Automation {
        id: Uuid::new_v4(),
        profile_id: p,
        model: "m".into(),
        mode: ApprovalMode::Auto,
        title: "自动化".into(),
        trigger: Trigger::Daily0900,
        prompt: "运行".into(),
        enabled: true,
        last_run: None,
        runs: vec![],
    };
    db.save_automation(ws, auto.clone()).await?;
    db.save_setting("ui", &serde_json::json!({"light":true}))
        .await?;
    assert!(db.delete_note(ws2, note.id).await.is_err());
    assert!(db.delete_automation(ws2, auto.id).await.is_err());
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert_eq!(db.setting("ui").await?.unwrap()["light"], true);
    assert_eq!(db.workspaces().await?.len(), 2);
    assert_eq!(db.delete_automation(ws, auto.id).await?.profile_id, p);
    assert_eq!(db.delete_note(ws, note.id).await?.body_md, "# 测试");
    assert_eq!(db.profile(p).await?.label, "工作");
    db.delete_profile(p).await?;
    assert!(db.profiles().await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn settle_persists_across_restart_preserves_state_and_restores_position() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let c = db.create_task(ws).await?.id;
    let _turn = start(db.send(send(b, p, "运行中会话")).await?).turns[0].id;
    db.edit(b, |task| {
        task.unread = true;
        Ok(())
    })
    .await?;

    // Legacy JSON without `settled` must deserialize with `settled: false`.
    let mut legacy = serde_json::to_value(db.task(a).await?)?;
    legacy.as_object_mut().unwrap().remove("settled");
    let decoded: Task = serde_json::from_value(legacy)?;
    assert!(!decoded.settled);

    // Settling only updates sidebar metadata; live state stays Run.
    let before_order: Vec<Uuid> = db.workspaces().await?[0]
        .tasks
        .iter()
        .map(|t| t.id)
        .collect();
    let settled = db.set_settled(b, true, Some(false)).await?;
    assert!(settled.settled);
    assert!(!settled.unread);
    assert_eq!(settled.state, TaskState::Run);

    // Reopen database and confirm persistence + unchanged row ordering.
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    let reloaded = db.task(b).await?;
    assert!(reloaded.settled);
    assert!(!reloaded.unread);
    assert_eq!(reloaded.state, TaskState::Paused);
    let after_order: Vec<Uuid> = db.workspaces().await?[0]
        .tasks
        .iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(after_order, before_order);

    // Undo restores settled=false, unread=true, and exact original position.
    let undone = db.set_settled(b, false, Some(true)).await?;
    assert!(!undone.settled);
    assert!(undone.unread);
    let restored_order: Vec<Uuid> = db.workspaces().await?[0]
        .tasks
        .iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(restored_order, vec![c, b, a]);
    Ok(())
}

#[tokio::test]
async fn steer_front_advances_on_stop_and_child_tasks_persist() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let root = db.create_task(ws).await?;
    // Legacy JSON without effort/parent_id/kind must deserialize cleanly.
    let mut legacy = serde_json::to_value(&root)?;
    let obj = legacy.as_object_mut().unwrap();
    obj.remove("effort");
    obj.remove("parent_id");
    obj.remove("kind");
    let decoded: Task = serde_json::from_value(legacy)?;
    assert_eq!(decoded.effort, None);
    assert_eq!(decoded.parent_id, None);
    assert_eq!(decoded.kind, TaskKind::Root);

    let started = start(
        db.send(SendInput {
            effort: Some("high".into()),
            ..send(root.id, p, "first")
        })
        .await?,
    );
    let t1 = started.turns[0].id;
    assert_eq!(started.effort.as_deref(), Some("high"));
    assert_eq!(started.turns[0].effort.as_deref(), Some("high"));

    db.send(send(root.id, p, "later")).await?;
    db.enqueue_front_for_steer(send(root.id, p, "urgent"))
        .await?;
    let next = db
        .finish_with_steer(root.id, t1, Finish::Stopped, false, true)
        .await?
        .start
        .expect("steer should start queued front prompt");
    assert_eq!(next.turns.last().unwrap().prompt, "urgent");
    assert_eq!(next.queue.len(), 1);
    assert_eq!(next.queue[0].prompt, "later");

    let side = db
        .create_child_task(root.id, TaskKind::Side, Some("旁聊".into()))
        .await?;
    let sub = db
        .create_child_task(root.id, TaskKind::Subagent, None)
        .await?;
    assert_eq!(side.parent_id, Some(root.id));
    assert_eq!(side.kind, TaskKind::Side);
    assert_eq!(side.dir, TaskDir::Current);
    assert_eq!(side.effort.as_deref(), Some("high"));
    assert_eq!(sub.parent_id, Some(root.id));
    assert_eq!(sub.kind, TaskKind::Subagent);
    assert_eq!(sub.dir, TaskDir::Tree);
    assert!(db
        .create_child_task(side.id, TaskKind::Side, None)
        .await
        .is_err());

    db.finish(root.id, next.turns.last().unwrap().id, done(), false)
        .await?;
    start(
        db.send(SendInput {
            dir: TaskDir::Tree,
            ..send(sub.id, p, "sub work")
        })
        .await?,
    );
    assert!(db.delete_task(root.id).await.is_err());

    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    let loaded_side = db.task(side.id).await?;
    assert_eq!(loaded_side.parent_id, Some(root.id));
    assert_eq!(loaded_side.kind, TaskKind::Side);
    assert_eq!(loaded_side.effort.as_deref(), Some("high"));
    Ok(())
}

#[tokio::test]
async fn recovery_process_boundary() -> Result<()> {
    if let Ok(root) = std::env::var("SONNET_RECOVERY_CHILD") {
        let dir = std::path::Path::new(&root);
        let db = SessionStore::open(dir.join("recovery.db")).await?;
        let ws = db.open_workspace(dir).await?;
        let p = Uuid::new_v4();
        db.save_profile(&ProviderProfile {
            id: p,
            provider: Provider::Codex,
            label: "验收".into(),
            models: vec!["m".into()],
            auth_strategy: AuthStrategy::IsolatedHome,
            isolated_home: dir.join("account"),
            plan: String::new(),
        })
        .await?;
        for phase in [
            "pending", "sending", "accepted", "tool", "ask", "changed", "answer", "steering",
        ] {
            let id = db.create_task(ws.id).await?.id;
            let mut input = send(id, p, phase);
            input.dir = TaskDir::Tree;
            let t = start(db.send(input).await?).turns[0].id;
            if phase != "pending" {
                db.mark_delivery(t, "sending").await?;
            }
            if !matches!(phase, "pending" | "sending") {
                db.mark_delivery(t, "accepted").await?;
            }
            match phase {
                "tool" => {
                    db.tool_call(
                        id,
                        t,
                        ToolCall {
                            id: "a".into(),
                            name: "run".into(),
                            input: "work".into(),
                            output: None,
                            status: Some("running".into()),
                        },
                    )
                    .await?
                }
                "ask" => {
                    db.request_approval(id, t, request("q")).await?;
                }
                "changed" => std::fs::write(dir.join("local-change.txt"), "written once")?,
                "answer" => {
                    db.append_text(id, t, "partial🧭").await?;
                }
                "steering" => {
                    db.begin_steer(
                        id,
                        t,
                        &QueuedPrompt {
                            id: Uuid::new_v4(),
                            prompt: "follow-up".into(),
                            refs: vec![],
                        },
                        false,
                    )
                    .await?
                }
                _ => (),
            }
        }
        std::process::exit(78);
    }
    let dir = tempfile::tempdir()?;
    let status = std::process::Command::new(std::env::current_exe()?)
        .args(["--exact", "sessions::tests::recovery_process_boundary"])
        .env("SONNET_RECOVERY_CHILD", dir.path())
        .status()?;
    assert_eq!(status.code(), Some(78));
    let db = SessionStore::open(dir.path().join("recovery.db")).await?;
    let tasks = &db.workspace_summaries().await?[0].tasks;
    assert_eq!(tasks.len(), 8);
    for task in tasks {
        assert_eq!(task.state, TaskState::Paused);
        assert_eq!(task.turns.len(), 1);
        let last = &task.turns[0];
        assert!(last.approval.is_none());
        let reason = last.error.as_deref().unwrap();
        match last.prompt.as_str() {
            "pending" => assert!(reason.contains("尚未")),
            "sending" => assert!(reason.contains("不确定")),
            "ask" => assert!(reason.contains("审批")),
            "answer" => assert_eq!(last.reply, "partial🧭"),
            "changed" => assert_eq!(
                std::fs::read_to_string(dir.path().join("local-change.txt"))?,
                "written once"
            ),
            "steering" => assert_eq!(task.draft, "follow-up"),
            "tool" => assert_eq!(last.steps[0].name, "run"),
            "accepted" => assert!(reason.contains("已接收")),
            _ => unreachable!(),
        }
    }
    Ok(())
}

#[tokio::test]
async fn delivery_receipts_promote_queue_and_replay() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let id = db.create_task(ws).await?.id;
    let message = Uuid::new_v4();
    let t = start(db.send_once(send(id, p, "first"), message).await?);
    assert_eq!(t.turns[0].id, message);
    assert!(db.send_once(send(id, p, "first"), message).await.is_err());
    assert_eq!(db.append_text(id, message, "🧭").await?, 0);
    assert_eq!(db.append_text(id, message, "中").await?, 2);
    db.send(send(id, p, "second")).await?;
    db.send(send(id, p, "third")).await?;
    let q = db.task(id).await?.queue;
    db.move_queued(id, q[1].id, 0).await?;
    let mut stale = q[1].clone();
    stale.prompt = "changed".into();
    assert!(db.begin_steer(id, message, &stale, true).await.is_err());
    db.begin_steer(id, message, &q[1], true).await?;
    assert!(db.begin_steer(id, message, &q[1], true).await.is_err());
    db.finish_steer(id, message, &q[1], "accepted").await?;
    let next = db.finish(id, message, done(), false).await?.start.unwrap();
    assert_eq!(next.turns[1].prompt, "second");
    assert!(next.queue.is_empty());
    assert_eq!(next.turns[0].steps.len(), 1);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM session_events WHERE task=?")
        .bind(id)
        .fetch_one(&db.pool)
        .await?;
    assert!(count >= 6);
    Ok(())
}

#[tokio::test]
async fn history_window_load() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let id = db.create_task(ws).await?.id;
    let mut task = start(db.send(send(id, p, "0")).await?);
    let mut tx = db.write().await?;
    for _ in 1..1000 {
        insert(&mut tx, ws, &draft()).await?;
    }
    let mut template = task.turns[0].clone();
    template.reply = "结果".repeat(500);
    template.state = TaskState::Done;
    task.turns = (0..500)
        .map(|index| {
            let mut t = template.clone();
            t.id = Uuid::new_v4();
            t.prompt = index.to_string();
            t
        })
        .collect();
    task.state = TaskState::Done;
    save(&mut tx, &mut task).await?;
    tx.commit().await?;
    let start = std::time::Instant::now();
    let full = db.workspaces().await?;
    let full_bytes = to_string(&full)?.len();
    let full_time = start.elapsed();
    let start = std::time::Instant::now();
    let summary = db.workspace_summaries().await?;
    let summary_bytes = to_string(&summary)?.len();
    println!(
        "1000 tasks, 500 turns. full: {:?} {} bytes, summaries: {:?} {} bytes",
        full_time,
        full_bytes,
        start.elapsed(),
        summary_bytes
    );
    assert_eq!(full[0].tasks.len(), 1000);
    assert_eq!(
        full[0]
            .tasks
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .turns
            .len(),
        500
    );
    assert_eq!(summary[0].tasks.len(), 1000);
    assert!(summary_bytes < full_bytes);
    let page = db.task_window(id, 40).await?;
    assert_eq!(page.turns.len(), 40);
    assert_eq!(page.turns[0].prompt, "460");
    assert_eq!(page.has_earlier, Some(true));
    assert_eq!(db.task_window(id, 500).await?.turns.len(), 500);
    assert!(db.task_window(id, 500).await?.has_earlier.is_none());
    Ok(())
}

#[tokio::test]
async fn idle_compaction_requires_unchanged_empty_session() -> Result<()> {
    let (_dir, db, ws, profile) = setup().await?;
    let id = db.create_task(ws).await?.id;
    let task = start(db.send(send(id, profile, "hello")).await?);
    let turn = task.turns[0].id;
    db.native_session(id, turn, "native".into()).await?;
    db.finish(id, turn, done(), false).await?;
    let compact = || send(id, profile, "/compact");
    db.save_draft(id, "草稿".into(), vec![]).await?;
    assert!(db.compact_idle(compact(), turn).await.is_err());
    assert_eq!(db.task(id).await?.draft, "草稿");
    db.save_draft(id, String::new(), vec![]).await?;
    assert!(db.compact_idle(compact(), Uuid::new_v4()).await.is_err());
    let running = start(db.compact_idle(compact(), turn).await?);
    assert_eq!(running.turns.last().unwrap().prompt, "/compact");
    assert!(db.compact_idle(compact(), turn).await.is_err());
    assert!(db.task(id).await?.queue.is_empty());
    Ok(())
}

#[tokio::test]
async fn fts5_global_search_supports_cjk_and_settled_filter() -> Result<()> {
    let (_dir, db, ws, profile) = setup().await?;
    let active = db.create_task(ws).await?.id;
    let t = start(
        db.send(send(active, profile, "实现中文全文检索功能"))
            .await?,
    );
    db.finish(active, t.turns[0].id, done(), false).await?;
    db.rename(active, "数据库索引优化".into()).await?;

    let settled = db.create_task(ws).await?.id;
    db.rename(settled, "已归档中文会话".into()).await?;
    db.set_settled(settled, true, Some(false)).await?;

    db.save_note(
        ws,
        Note {
            id: Uuid::new_v4(),
            title: "架构备忘".into(),
            body_md: "使用 SQLite trigram 加速 SearchPipeline".into(),
            edited_at: Utc::now(),
        },
    )
    .await?;

    db.rebuild_search_index().await?;

    let cjk_long = db.global_search("全文检索", Some(ws), false, 20).await?;
    assert!(cjk_long
        .iter()
        .any(|h| h.kind == "message" && h.task_id == Some(active)));

    let cjk_short = db.global_search("索引", Some(ws), false, 20).await?;
    assert!(cjk_short
        .iter()
        .any(|h| h.kind == "task" && h.task_id == Some(active)));

    let ascii = db.global_search("SearchPipeline", None, false, 20).await?;
    assert!(ascii.iter().any(|h| h.kind == "note"));

    let without_settled = db.global_search("已归档", Some(ws), false, 20).await?;
    assert!(without_settled.is_empty());
    let with_settled = db.global_search("已归档", Some(ws), true, 20).await?;
    assert!(with_settled.iter().any(|h| h.task_id == Some(settled)));
    Ok(())
}

async fn user_version(db: &SessionStore) -> Result<i64> {
    Ok(sqlx::query_scalar::<_, i64>("PRAGMA user_version")
        .fetch_one(db.pool())
        .await?)
}

#[tokio::test]
async fn fresh_database_is_stamped_with_latest_schema_version() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert_eq!(user_version(&db).await?, migrations::LATEST);
    Ok(())
}

#[tokio::test]
async fn legacy_unversioned_database_upgrades_and_keeps_data() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.db");
    let db = SessionStore::open(&path).await?;
    let ws = db.open_workspace(dir.path()).await?;
    // 模拟引入版本号之前的旧库：表都在，但 user_version 还是 0。
    sqlx::raw_sql("PRAGMA user_version = 0")
        .execute(db.pool())
        .await?;
    db.pool().close().await;
    drop(db);

    let db = SessionStore::open(&path).await?;
    assert_eq!(user_version(&db).await?, migrations::LATEST);
    assert_eq!(db.open_workspace(dir.path()).await?.id, ws.id);
    Ok(())
}

#[tokio::test]
async fn database_from_newer_version_is_refused() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.db");
    let db = SessionStore::open(&path).await?;
    let newer = format!("PRAGMA user_version = {}", migrations::LATEST + 1);
    sqlx::raw_sql(&newer).execute(db.pool()).await?;
    db.pool().close().await;
    drop(db);

    let err = SessionStore::open(&path)
        .await
        .err()
        .expect("newer schema must be refused");
    assert!(err.to_string().contains("高于当前程序支持"), "{err}");
    Ok(())
}

#[tokio::test]
async fn reasoning_is_persisted_with_offsets_and_survives_archive() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let t = start(db.send(send(a, p, "首轮")).await?).turns[0].id;
    assert_eq!(db.append_reasoning(a, t, "先读代码", 120).await?, 0);
    assert_eq!(db.append_reasoning(a, t, "，再改", 480).await?, 4);
    db.append_text(a, t, "完成").await?;
    db.finish(a, t, done(), false).await?;
    // 第二轮把第一轮归档进 session_turns，推理字段要随 JSON 一起保留。
    let t2 = start(db.send(send(a, p, "第二轮")).await?)
        .turns
        .last()
        .unwrap()
        .id;
    let task = db.task(a).await?;
    let first = task.turns.iter().find(|turn| turn.id == t).unwrap();
    assert_eq!(first.reasoning.as_deref(), Some("先读代码，再改"));
    assert_eq!(first.reasoning_ms, Some(480));
    let second = task.turns.iter().find(|turn| turn.id == t2).unwrap();
    assert!(second.reasoning.is_none() && second.reasoning_ms.is_none());
    Ok(())
}

#[tokio::test]
async fn turn_feedback_is_scoped_to_task_and_survives_reopen() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let t1 = start(db.send(send(a, p, "首轮")).await?).turns[0].id;
    db.finish(a, t1, done(), false).await?;
    let t2 = start(db.send(send(a, p, "二轮")).await?)
        .turns
        .last()
        .unwrap()
        .id;
    // 已归档的第一轮与当前页的第二轮都能评价；别的会话不能评价它们。
    db.set_turn_feedback(a, t1, Some(TurnFeedback::Up)).await?;
    db.set_turn_feedback(a, t2, Some(TurnFeedback::Up)).await?;
    db.set_turn_feedback(a, t2, Some(TurnFeedback::Down))
        .await?;
    assert!(db
        .set_turn_feedback(b, t1, Some(TurnFeedback::Down))
        .await
        .is_err());
    assert!(db
        .set_turn_feedback(a, Uuid::new_v4(), Some(TurnFeedback::Up))
        .await
        .is_err());
    let mut got = db.turn_feedback(a).await?;
    got.sort_by_key(|(turn, _)| *turn != t1);
    assert_eq!(got, vec![(t1, TurnFeedback::Up), (t2, TurnFeedback::Down)]);
    assert!(db.turn_feedback(b).await?.is_empty());
    db.set_turn_feedback(a, t1, None).await?;
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert_eq!(db.turn_feedback(a).await?, vec![(t2, TurnFeedback::Down)]);
    Ok(())
}

/// 连续跑完三轮，返回各轮标识。
async fn three_turns(db: &SessionStore, a: Uuid, p: Uuid) -> Result<[Uuid; 3]> {
    let mut ids = [Uuid::nil(); 3];
    for (i, prompt) in ["一", "二", "三"].into_iter().enumerate() {
        let turn = start(db.send(send(a, p, prompt)).await?)
            .turns
            .last()
            .unwrap()
            .id;
        db.snapshot(a, turn, format!("refs/hidden/{i}")).await?;
        db.finish(a, turn, done(), false).await?;
        ids[i] = turn;
    }
    Ok(ids)
}

async fn feedback_rows(db: &SessionStore) -> Result<i64> {
    Ok(sqlx::query_scalar("SELECT count(*) FROM session_feedback")
        .fetch_one(db.pool())
        .await?)
}

#[tokio::test]
async fn rollback_drops_feedback_of_removed_turns_only() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let [t1, t2, t3] = three_turns(&db, a, p).await?;
    db.set_turn_feedback(a, t1, Some(TurnFeedback::Up)).await?;
    db.set_turn_feedback(a, t2, Some(TurnFeedback::Down))
        .await?;
    db.set_turn_feedback(a, t3, Some(TurnFeedback::Up)).await?;

    // 分叉不动源会话，保留下来的轮次换了新标识，评价随之搬到分叉会话。
    let fork = Uuid::new_v4();
    let forked = db
        .prepare_rollback(a, t3, true, Some(fork))
        .await?
        .commit()
        .await?;
    assert_eq!(db.turn_feedback(a).await?.len(), 3);
    let mut copied = db.turn_feedback(fork).await?;
    copied.sort_by_key(|(turn, _)| *turn != forked.turns[0].id);
    assert_eq!(
        copied,
        vec![
            (forked.turns[0].id, TurnFeedback::Up),
            (forked.turns[1].id, TurnFeedback::Down)
        ]
    );

    // 仅对话回滚到第三轮：第三轮的评价随轮次删除，前两轮保留。
    db.prepare_rollback(a, t3, false, None)
        .await?
        .commit()
        .await?;
    let mut got = db.turn_feedback(a).await?;
    got.sort_by_key(|(turn, _)| *turn != t1);
    assert_eq!(got, vec![(t1, TurnFeedback::Up), (t2, TurnFeedback::Down)]);
    assert!(db
        .set_turn_feedback(a, t3, Some(TurnFeedback::Up))
        .await
        .is_err());

    // 文件回滚到第二轮：只剩第一轮。
    db.rollback(a, t2).await?;
    assert_eq!(db.turn_feedback(a).await?, vec![(t1, TurnFeedback::Up)]);
    assert_eq!(feedback_rows(&db).await?, 3);

    // 未提交的回滚不留痕迹：评价与轮次一起回到原状。
    drop(db.prepare_rollback(a, t1, false, None).await?);
    assert_eq!(db.turn_feedback(a).await?, vec![(t1, TurnFeedback::Up)]);

    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert_eq!(db.turn_feedback(a).await?, vec![(t1, TurnFeedback::Up)]);
    assert_eq!(feedback_rows(&db).await?, 3);
    Ok(())
}

#[tokio::test]
async fn deleting_task_removes_its_feedback() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let b = db.create_task(ws).await?.id;
    let [t1, t2, _] = three_turns(&db, a, p).await?;
    let other = start(db.send(send(b, p, "别的会话")).await?).turns[0].id;
    db.finish(b, other, done(), false).await?;
    db.set_turn_feedback(a, t1, Some(TurnFeedback::Up)).await?;
    db.set_turn_feedback(a, t2, Some(TurnFeedback::Down))
        .await?;
    db.set_turn_feedback(b, other, Some(TurnFeedback::Up))
        .await?;

    // 删除时当场物理删除评价；撤销删除只恢复会话，评价不回来；其他会话不受影响。
    db.delete_task(a).await?;
    assert_eq!(feedback_rows(&db).await?, 1);
    assert!(db
        .set_turn_feedback(a, t1, Some(TurnFeedback::Down))
        .await
        .is_err());
    db.restore_task(a).await?;
    assert!(db.turn_feedback(a).await?.is_empty());
    assert_eq!(db.turn_feedback(b).await?, vec![(other, TurnFeedback::Up)]);
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    assert_eq!(feedback_rows(&db).await?, 1);

    // 会话行被硬删除时由外键级联清理（v3）。
    sqlx::query("DELETE FROM session_tasks WHERE id=?")
        .bind(b)
        .execute(db.pool())
        .await?;
    assert_eq!(feedback_rows(&db).await?, 0);
    Ok(())
}

#[tokio::test]
async fn v2_feedback_upgrades_to_cascade_and_drops_orphans() -> Result<()> {
    let (dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;
    let [t1, t2, t3] = three_turns(&db, a, p).await?;
    // 还原成 v2 结构，并塞入 v2 时期回滚 / 删除遗留的孤儿行。
    sqlx::raw_sql(
        "DROP TABLE session_feedback;
         CREATE TABLE session_feedback(turn BLOB PRIMARY KEY, task BLOB NOT NULL, value TEXT NOT NULL, updated TEXT NOT NULL);
         CREATE INDEX session_feedback_task ON session_feedback(task);
         PRAGMA user_version = 2;",
    )
    .execute(db.pool())
    .await?;
    let gone_task = Uuid::new_v4();
    let gone_turn = Uuid::new_v4();
    for (turn, task) in [(t1, a), (t3, a), (gone_turn, a), (t2, gone_task)] {
        sqlx::query("INSERT INTO session_feedback VALUES(?,?,'\"up\"',?)")
            .bind(turn)
            .bind(task)
            .bind(Utc::now())
            .execute(db.pool())
            .await?;
    }
    drop(db);
    let db = SessionStore::open(dir.path().join("test.db")).await?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(db.pool())
        .await?;
    assert_eq!(version, migrations::LATEST);
    let mut got = db.turn_feedback(a).await?;
    got.sort_by_key(|(turn, _)| *turn != t1);
    // t1 在归档表、t3 在当前页，均保留；不存在的轮次与会话被清掉。
    assert_eq!(got, vec![(t1, TurnFeedback::Up), (t3, TurnFeedback::Up)]);
    assert_eq!(feedback_rows(&db).await?, 2);
    let cascades: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_list('session_feedback') WHERE \"table\"='session_tasks' AND on_delete='CASCADE')",
    )
    .fetch_one(db.pool())
    .await?;
    assert!(cascades);
    Ok(())
}

#[tokio::test]
async fn settle_is_manual_read_state_never_moves_it() -> Result<()> {
    let (_dir, db, ws, p) = setup().await?;
    let a = db.create_task(ws).await?.id;

    // 打开（标为已读）不会让会话自动沉淀
    assert!(!db.mark_read(a).await?.settled);

    // 手动沉淀后，已读 / 未读都不改变沉淀状态
    assert!(db.set_settled(a, true, None).await?.settled);
    assert!(db.mark_read(a).await?.settled);
    let unread = db.mark_unread(a).await?;
    assert!(unread.settled);
    assert!(unread.unread);

    // 继续发消息 = 会话重新进行中，自动移回
    let resumed = start(db.send(send(a, p, "继续")).await?);
    assert!(!resumed.settled);
    Ok(())
}

#[tokio::test]
async fn removing_workspace_only_unregisters_and_reopening_restores_history() -> Result<()> {
    let (dir, db, ws, profile) = setup().await?;
    let marker = dir.path().join("keep.txt");
    std::fs::write(&marker, "x")?;
    let id = db.create_task(ws).await?.id;
    db.rename(id, "保留的历史会话".into()).await?;

    // 运行中的会话会阻止移除
    let running = start(db.send(send(id, profile, "跑一下")).await?);
    let err = db.remove_workspace(ws).await.expect_err("运行中不能移除");
    assert!(err.to_string().contains("正在运行"), "{err}");
    db.finish(id, running.turns[0].id, done(), false).await?;

    db.remove_workspace(ws).await?;
    assert!(db.workspaces().await?.is_empty());
    assert!(db.workspace_summaries().await?.is_empty());
    assert!(marker.exists(), "移除工作区不能删除磁盘文件");
    db.rebuild_search_index().await?;
    assert!(db
        .global_search("保留的历史", None, true, 20)
        .await?
        .is_empty());
    let all = db.workspaces_with_removed().await?;
    assert_eq!(all.len(), 1);
    assert!(all[0].1);

    // 再次打开同一文件夹：同一个 id，历史会话回来
    let back = db.open_workspace(dir.path()).await?;
    assert_eq!(back.id, ws);
    assert!(back.tasks.iter().any(|t| t.id == id));
    assert_eq!(db.workspaces().await?.len(), 1);

    let renamed = db.rename_workspace(ws, "  我的项目 ").await?;
    assert_eq!(renamed, "我的项目");
    assert_eq!(db.workspace(ws).await?.name, "我的项目");
    let reset = db.rename_workspace(ws, "").await?;
    assert_eq!(
        reset,
        dir.path().file_name().unwrap().to_string_lossy().as_ref()
    );
    Ok(())
}

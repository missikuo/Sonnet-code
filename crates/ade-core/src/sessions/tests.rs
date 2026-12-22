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
    }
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
    assert!(db.request_approval(a, ta, request("2")).await.is_err());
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
    assert!(!db.request_approval(a, ta, request("1")).await?);
    assert!(db.request_approval(a, ta, request("2")).await?);
    let always = db
        .approve(a, ta, "2", ApprovalDecision::AllowSession)
        .await?;
    assert_eq!(always.task.mode, ApprovalMode::Auto);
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

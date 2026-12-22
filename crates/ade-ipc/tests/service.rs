use ade_core::sessions::{SendOutcome, SessionStore};
use ade_core::{ApprovalMode, Provider, ProviderProfile, SendInput, TaskDir};
use ade_ipc::{DesktopService, Preferences, TaskEdit, Theme};
use std::{fs, path::Path, process::Command};
use tempfile::TempDir;

fn git_cmd(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .expect("git must run");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_repo(dir: &Path) {
    git_cmd(dir, &["init", "-b", "main"]);
    git_cmd(dir, &["config", "user.name", "Test"]);
    git_cmd(dir, &["config", "user.email", "test@sonnet.invalid"]);
    git_cmd(dir, &["config", "core.autocrlf", "false"]);
    fs::write(dir.join("hello.txt"), "hello world\n").unwrap();
    fs::create_dir_all(dir.join("sub")).unwrap();
    fs::write(dir.join("sub/nested.rs"), "fn main() {}\n").unwrap();
    git_cmd(dir, &["add", "."]);
    git_cmd(dir, &["commit", "-m", "init"]);
}

#[tokio::test]
async fn preferences_round_trip_and_profile_isolation() {
    let data = TempDir::new().unwrap();
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let prefs = Preferences {
        theme: Theme::Light,
        editor: "Cursor".into(),
        onboarded: true,
        ..Default::default()
    };
    svc.save_preferences(prefs).await.unwrap();

    let profile = svc
        .add_profile(Provider::Codex, "Work Codex".into(), vec!["gpt-5".into()])
        .await
        .unwrap();
    assert!(profile
        .isolated_home
        .starts_with(data.path().join("profiles")));
    assert!(profile.isolated_home.is_dir());

    let err = svc.login_profile(profile.id).await.unwrap_err().to_string();
    assert!(err.contains("CODEX_HOME="));
    assert!(err.contains(&profile.isolated_home.display().to_string()));

    let snap = svc.desktop_snapshot().await.unwrap();
    assert!(snap.preferences.onboarded);
    assert_eq!(snap.preferences.editor, "Cursor");
    assert_eq!(snap.profiles.len(), 1);
    assert_eq!(snap.profiles[0].id, profile.id);
}

#[tokio::test]
async fn list_and_read_files_reject_traversal_and_protected_dirs() {
    let data = TempDir::new().unwrap();
    let repo = TempDir::new().unwrap();
    init_repo(repo.path());
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let ws = svc
        .open_workspace(repo.path().to_string_lossy().into_owned())
        .await
        .unwrap();
    let task = svc.create_task(ws.id).await.unwrap();

    let files = svc.list_files(task.id, "".into()).await.unwrap();
    assert!(files.contains(&"hello.txt".to_owned()));
    assert!(files.contains(&"sub/nested.rs".to_owned()));
    let content = svc.read_file(task.id, "hello.txt".into()).await.unwrap();
    assert_eq!(content, "hello world\n");

    for bad in [
        "",
        "../outside.txt",
        "sub/../../outside.txt",
        "/etc/passwd",
        "C:\\Windows\\System32\\cmd.exe",
        ".git/config",
        ".ade-worktrees/foo",
        "hello.txt\0extra",
    ] {
        assert!(
            svc.read_file(task.id, bad.into()).await.is_err(),
            "expected error for {bad:?}"
        );
    }
}

#[tokio::test]
async fn task_options_and_git_commands_work() {
    let data = TempDir::new().unwrap();
    let repo = TempDir::new().unwrap();
    init_repo(repo.path());
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let ws = svc
        .open_workspace(repo.path().to_string_lossy().into_owned())
        .await
        .unwrap();
    let task = svc.create_task(ws.id).await.unwrap();
    let profile = svc
        .add_profile(Provider::Pi, "Test".into(), vec!["m1".into()])
        .await
        .unwrap();
    svc.edit_task(
        task.id,
        TaskEdit::Options {
            profile_id: Some(profile.id),
            model: Some("m1".into()),
            effort: Some("medium".into()),
            mode: ApprovalMode::Ask,
            dir: TaskDir::Current,
        },
    )
    .await
    .unwrap();
    let loaded = svc.get_task(task.id).await.unwrap();
    assert_eq!(loaded.profile_id, Some(profile.id));
    assert_eq!(loaded.model.as_deref(), Some("m1"));
    assert_eq!(loaded.mode, ApprovalMode::Ask);
    assert_eq!(loaded.dir, TaskDir::Current);

    fs::write(repo.path().join("hello.txt"), "hello updated\n").unwrap();
    let changes = svc.git_changes(task.id).await.unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].path, "hello.txt");
    let diff = svc
        .git_diff(task.id, "hello.txt".into(), None)
        .await
        .unwrap();
    assert!(diff.contains("+hello updated"));
    let sha = svc
        .git_commit(task.id, vec!["hello.txt".into()], "update hello".into())
        .await
        .unwrap();
    assert!(!sha.is_empty());
    let hist = svc.git_history(task.id, Some(10)).await.unwrap();
    assert_eq!(hist[0].subject, "update hello");
}

#[tokio::test]
async fn conflict_detection_uses_current_dir_lock() {
    let data = TempDir::new().unwrap();
    let repo = TempDir::new().unwrap();
    init_repo(repo.path());
    // 使用 SessionStore 直接验证目录锁，避免在单元测试中拉起真实 CLI 进程导致竞态。
    let store = SessionStore::open(data.path().join("sonnet.db"))
        .await
        .unwrap();
    let ws = store.open_workspace(repo.path()).await.unwrap();
    let profile = ProviderProfile {
        id: uuid::Uuid::new_v4(),
        provider: Provider::Codex,
        label: "Test".into(),
        models: vec!["m1".into()],
        auth_strategy: ade_core::AuthStrategy::IsolatedHome,
        isolated_home: data.path().join("profile-1"),
        plan: "local".into(),
    };
    fs::create_dir_all(&profile.isolated_home).unwrap();
    store.save_profile(&profile).await.unwrap();
    let t1 = store.create_task(ws.id).await.unwrap();
    let t2 = store.create_task(ws.id).await.unwrap();

    let r1 = store
        .send(SendInput {
            task_id: t1.id,
            prompt: "first".into(),
            refs: vec![],
            profile_id: profile.id,
            model: "m1".into(),
            effort: None,
            mode: ApprovalMode::Auto,
            dir: TaskDir::Current,
            conflict: None,
        })
        .await
        .unwrap();
    assert!(matches!(r1, SendOutcome::Start { task } if task.id == t1.id));

    let r2 = store
        .send(SendInput {
            task_id: t2.id,
            prompt: "second".into(),
            refs: vec![],
            profile_id: profile.id,
            model: "m1".into(),
            effort: None,
            mode: ApprovalMode::Auto,
            dir: TaskDir::Current,
            conflict: None,
        })
        .await
        .unwrap();
    assert!(matches!(r2, SendOutcome::Conflict { task } if task.id == t1.id));
}

#[tokio::test]
async fn settle_task_edit_persists_and_undoes_across_restart() {
    let data = TempDir::new().unwrap();
    let repo = TempDir::new().unwrap();
    init_repo(repo.path());
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let ws = svc
        .open_workspace(repo.path().to_string_lossy().into_owned())
        .await
        .unwrap();
    let task = svc.create_task(ws.id).await.unwrap();
    assert!(!task.settled);

    svc.edit_task(
        task.id,
        TaskEdit::Settle {
            settled: true,
            unread: Some(false),
        },
    )
    .await
    .unwrap();
    assert!(svc.get_task(task.id).await.unwrap().settled);
    assert_ne!(
        svc.get_task(task.id).await.unwrap().state,
        ade_core::TaskState::Closed
    );

    drop(svc);
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let reloaded = svc.get_task(task.id).await.unwrap();
    assert!(reloaded.settled);
    assert!(!reloaded.unread);

    svc.edit_task(
        task.id,
        TaskEdit::Settle {
            settled: false,
            unread: Some(true),
        },
    )
    .await
    .unwrap();
    let undone = svc.get_task(task.id).await.unwrap();
    assert!(!undone.settled);
    assert!(undone.unread);

    let child = svc
        .create_child_task(task.id, ade_core::TaskKind::Side, Some("旁聊验证".into()))
        .await
        .unwrap();
    assert_eq!(child.parent_id, Some(task.id));
    assert_eq!(child.kind, ade_core::TaskKind::Side);
    drop(svc);
    let svc = DesktopService::open(data.path().to_path_buf(), None)
        .await
        .unwrap();
    let loaded_child = svc.get_task(child.id).await.unwrap();
    assert_eq!(loaded_child.parent_id, Some(task.id));
    assert_eq!(loaded_child.kind, ade_core::TaskKind::Side);
}

use super::*;
use tempfile::{tempdir, TempDir};

fn fixture() -> Result<TempDir> {
    let dir = tempdir()?;
    let p = dir.path();
    git(p, &["init", "-b", "main"])?;
    for (k, v) in [
        ("user.name", "Test"),
        ("user.email", "test@sonnet.invalid"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
        ("core.hooksPath", ".disabled"),
    ] {
        git(p, &["config", k, v])?;
    }
    for name in ["a", "b"] {
        fs::write(p.join(name), "base\n")?;
    }
    fs::write(p.join(".gitignore"), "*.ignored\n")?;
    git(p, &["add", "."])?;
    git(p, &["commit", "-m", "initial"])?;
    Ok(dir)
}

#[test]
fn partial_commit() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    fs::write(p.join("a"), "staged")?;
    git(p, &["add", "a"])?;
    fs::write(p.join("a"), "unstaged")?;
    fs::remove_file(p.join("b"))?;
    fs::write(p.join("-中文 [1]"), "new\n")?;
    assert!(diff(p, "-中文 [1]")?.contains("+new"));
    assert!(diff(p, "b")?.contains("-base"));
    assert!(commit_selected(p, &["../a".into()], "invalid").is_err());
    commit_selected(p, &["-中文 [1]".into(), "b".into()], "partial")?;
    assert_eq!(history(p, 1)?[0].subject, "partial");
    assert_eq!(git(p, &["show", "HEAD:a"])?, "base");
    assert_eq!(git(p, &["show", ":a"])?, "staged");
    assert_eq!(git(p, &["status", "--porcelain"])?, "MM a");
    Ok(())
}

#[test]
fn review_patch_stages_and_restores_only_the_selected_hunk() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    let base = (1..=40)
        .map(|line| format!("line {line}\n"))
        .collect::<String>();
    fs::write(p.join("a"), &base)?;
    git(p, &["commit", "-am", "numbered lines"])?;
    let edited = base
        .replace("line 1\n", "first edit\n")
        .replace("line 40\n", "last edit\n");
    fs::write(p.join("a"), &edited)?;
    let change = changes(p)?.into_iter().next().unwrap();
    let preview = diff(p, "a")?;
    let hunks: Vec<_> = preview
        .lines()
        .filter(|line| line.starts_with("@@ "))
        .collect();
    assert_eq!(hunks.len(), 2);
    apply_worktree_hunk(p, &change, &preview, hunks[0], true)?;
    assert_eq!(git(p, &["diff", "--cached", "--name-only"])?, "a");
    assert!(git(p, &["show", ":a"])?.contains("first edit"));
    assert!(!git(p, &["show", ":a"])?.contains("last edit"));
    let change = changes(p)?.into_iter().next().unwrap();
    assert!(apply_worktree_hunk(p, &change, &preview, hunks[0], false).is_err());
    apply_worktree_hunk(p, &change, &preview, hunks[1], false)?;
    assert_eq!(
        fs::read_to_string(p.join("a"))?,
        base.replace("line 1\n", "first edit\n")
    );
    stage_file(p, &change, false)?;
    assert!(git(p, &["diff", "--cached", "--name-only"])?.is_empty());
    restore_file(p, &changes(p)?[0])?;
    assert_eq!(fs::read_to_string(p.join("a"))?, base);
    fs::write(p.join("a"), base.replace("line 1\n", "line   1\n"))?;
    assert!(diff(p, "a")?.contains("+line   1"));
    assert!(diff_with_whitespace(p, "a", true)?.is_empty());
    Ok(())
}

#[test]
fn review_preserves_rename_binary_and_deletion_metadata() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    let before = checkpoint(p)?;
    git(p, &["mv", "a", "renamed.txt"])?;
    fs::remove_file(p.join("b"))?;
    fs::write(p.join("binary.dat"), [0, 255])?;
    let after = checkpoint(p)?;
    let rename = diff(p, "renamed.txt")?;
    assert!(rename.contains("rename from a\nrename to renamed.txt"));
    let changes = checkpoint_changes(p, &before, &after)?;
    assert_eq!(changes.len(), 3);
    assert!(checkpoint_diff(p, &before, &after, "renamed.txt")?.contains("rename from a"));
    assert!(checkpoint_diff(p, &before, &after, "b")?.contains("deleted file mode"));
    assert!(checkpoint_diff(p, &before, &after, "binary.dat")?.contains("Binary files"));
    commit_selected(p, &["renamed.txt".into()], "rename")?;
    assert_eq!(git(p, &["show", "HEAD:renamed.txt"])?, "base");
    assert!(git(p, &["cat-file", "-e", "HEAD:a"]).is_err());
    assert_eq!(git(p, &["show", "HEAD:b"])?, "base");
    Ok(())
}

#[test]
fn recover_all_layers_and_external_changes() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    fs::write(p.join("a"), "index\n")?;
    git(p, &["add", "a"])?;
    fs::write(p.join("a"), "disk\r\n")?;
    fs::remove_file(p.join("b"))?;
    fs::write(p.join("x"), [0, 255])?;
    fs::write(p.join("x.ignored"), "secret")?;
    let before = checkpoint(p)?;
    assert_eq!(load_checkpoint(p, &before.reference)?, before);
    assert_eq!(git(p, &["rev-list", "--count", "HEAD"])?, "1");
    assert!(!git(p, &["ls-tree", "-r", &before.commit])?.contains("ignored"));
    git(p, &["commit", "-am", "later"])?;
    fs::remove_file(p.join("x"))?;
    fs::write(p.join("external"), "outside")?;
    fs::write(p.join("x.ignored"), "keep")?;
    let after = restore(p, &before)?;
    assert_eq!(changes(p)?, before.changes);
    assert_eq!(fs::read(p.join("x"))?, [0, 255]);
    assert_eq!(fs::read(p.join("a"))?, b"disk\r\n");
    assert_eq!(git(p, &["show", ":a"])?, "index");
    assert_eq!(fs::read_to_string(p.join("x.ignored"))?, "keep");
    assert!(!p.join("external").exists());
    restore(p, &after)?;
    assert_eq!(fs::read_to_string(p.join("external"))?, "outside");
    git(p, &["checkout", "-b", "wrong"])?;
    assert!(restore(p, &before).is_err());
    Ok(())
}

#[test]
fn ownership_queue_and_merge() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    assert!(create_worktree(p, "../bad", false).is_err());
    let t = create_worktree(p, "42", false)?;
    assert_eq!(t.branch, "sonnet/task-42");
    assert!(changes(p)?.is_empty());
    checkpoint(p)?;
    let old = prepare_merge(&t)?;
    fs::write(t.path.join("b"), "task")?;
    assert!(prepare_merge(&t).is_err());
    commit_selected(&t.path, &["b".into()], "task")?;
    assert!(merge(&old).is_err());
    merge(&prepare_merge(&t)?)?;
    assert_eq!(fs::read_to_string(p.join("b"))?, "task");
    git(&t.path, &["checkout", "-b", "external"])?;
    assert!(discard(&t).is_err());
    assert_eq!(
        queued_branch(p, "12")?.branch.as_deref(),
        Some("task/queued-12")
    );
    Ok(())
}

#[test]
fn conflict_is_non_mutating() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    let t = create_worktree(p, "job", true)?;
    assert_eq!(t.branch, "auto/job");
    for (path, text) in [(p, "main"), (t.path.as_path(), "task")] {
        fs::write(path.join("b"), text)?;
        git(path, &["commit", "-am", text])?;
    }
    let plan = prepare_merge(&t)?;
    assert!(merge(&plan).is_err());
    assert_eq!(repo(p)?.head.unwrap(), plan.main);
    assert!(changes(p)?.is_empty());
    ready(p)?;
    Ok(())
}

#[test]
fn merged_cleanup_preserves_local_files_and_unmerged_commits() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    let tree = create_worktree(p, "clean", false)?;
    fs::write(tree.path.join("a"), "feature\n")?;
    commit_selected(&tree.path, &["a".into()], "feature")?;
    assert!(remove_merged(&tree).is_err());
    assert_eq!(fs::read_to_string(tree.path.join("a"))?, "feature\n");

    merge(&prepare_merge(&tree)?)?;
    fs::write(tree.path.join("local.ignored"), "private\n")?;
    assert!(remove_merged(&tree).is_err());
    assert_eq!(
        fs::read_to_string(tree.path.join("local.ignored"))?,
        "private\n"
    );
    fs::remove_file(tree.path.join("local.ignored"))?;
    remove_merged(&tree)?;
    assert!(!tree.path.exists());
    Ok(())
}

#[test]
fn refuse_unrepresentable_and_ignored_collisions() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    fs::write(p.join("x.ignored"), "tracked")?;
    git(p, &["add", "-f", "x.ignored"])?;
    let target = checkpoint(p)?;
    git(p, &["restore", "--staged", "x.ignored"])?;
    fs::write(p.join("x.ignored"), "external")?;
    assert!(restore(p, &target).is_err());
    assert_eq!(fs::read_to_string(p.join("x.ignored"))?, "external");
    fs::write(p.join("new"), "new")?;
    git(p, &["add", "-N", "new"])?;
    assert!(checkpoint(p).is_err());
    Ok(())
}

#[test]
fn delayed_discard() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    let keep = create_worktree(p, "keep", false)?;
    let drop_tree = create_worktree(p, "drop", false)?;
    let token = discard(&keep)?;
    assert!(!token.remaining().is_zero());
    assert_eq!(token.undo(), keep);
    fs::write(drop_tree.path.join("local"), "dirty")?;
    let clean = discard(&drop_tree)?;
    let changed = discard(&keep)?;
    fs::write(keep.path.join("a"), "external")?;
    std::thread::sleep(changed.remaining());
    assert!(changed.finish().is_err());
    assert_eq!(fs::read_to_string(keep.path.join("a"))?, "external");
    let saved = clean.finish()?;
    assert!(!drop_tree.path.exists());
    assert_eq!(
        git(p, &["show", &format!("{}:local", saved.commit)])?,
        "dirty"
    );
    fs::write(keep.path.join("x.ignored"), "secret")?;
    let ignored_discard = discard(&keep)?;
    std::thread::sleep(ignored_discard.remaining());
    ignored_discard.finish()?;
    assert!(!keep.path.exists());
    Ok(())
}

#[test]
fn restore_handles_file_and_directory_replacement_and_cleans_recovery() -> Result<()> {
    let d = fixture()?;
    let p = d.path();
    fs::create_dir_all(p.join("swap"))?;
    fs::write(p.join("swap/nested.txt"), "nested\n")?;
    git(p, &["add", "swap/nested.txt"])?;
    git(p, &["commit", "-m", "dir state"])?;
    let dir_cp = checkpoint(p)?;

    fs::remove_dir_all(p.join("swap"))?;
    fs::write(p.join("swap"), "file content\n")?;
    git(p, &["add", "-A"])?;
    git(p, &["commit", "-m", "file state"])?;
    let file_cp = checkpoint(p)?;

    restore(p, &dir_cp)?;
    assert!(p.join("swap").is_dir());
    assert_eq!(fs::read_to_string(p.join("swap/nested.txt"))?, "nested\n");

    restore(p, &file_cp)?;
    assert!(p.join("swap").is_file());
    assert_eq!(fs::read_to_string(p.join("swap"))?, "file content\n");

    let git_dir = absolute(p, "--git-common-dir")?;
    let leftovers: Vec<_> = fs::read_dir(git_dir)?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("sonnet-recovery-")
        })
        .collect();
    assert!(leftovers.is_empty(), "recovery dirs leaked: {leftovers:?}");
    Ok(())
}

#[test]
fn merge_supports_master_default_branch() -> Result<()> {
    let dir = tempdir()?;
    let p = dir.path();
    git(p, &["init", "-b", "master"])?;
    for (k, v) in [
        ("user.name", "Test"),
        ("user.email", "test@sonnet.invalid"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
        ("core.hooksPath", ".disabled"),
    ] {
        git(p, &["config", k, v])?;
    }
    fs::write(p.join("a"), "base\n")?;
    git(p, &["add", "."])?;
    git(p, &["commit", "-m", "initial"])?;

    assert_eq!(default_branch(p)?, "master");
    let wt = create_worktree(p, "m1", false)?;
    fs::write(wt.path.join("a"), "from-worktree\n")?;
    commit_selected(&wt.path, &["a".into()], "wt change")?;
    let plan = prepare_merge(&wt)?;
    merge(&plan)?;
    assert_eq!(fs::read_to_string(p.join("a"))?, "from-worktree\n");
    remove_merged(&wt)?;
    assert!(!wt.path.exists());
    Ok(())
}

#[test]
fn worktree_base_is_independent_of_checkout() -> Result<()> {
    let local = fixture()?;
    let root = local.path();
    git(root, &["branch", "release"])?;
    fs::write(root.join("release"), "same name as the branch")?;
    git(root, &["add", "release"])?;
    git(root, &["commit", "-m", "local only"])?;
    let tree = create_worktree_from(root, "base-test", "refs/heads/release")?;
    assert!(!tree.verified_path()?.join("release").exists());
    assert!(root.join("release").exists());
    assert!(create_worktree_from(root, "bad-base", "--detach").is_err());
    assert_eq!(switch_branch(root, "release", false, None)?, "release");
    Ok(())
}

#[test]
fn refs_sync_and_worktree_restore() -> Result<()> {
    let bare_dir = tempdir()?;
    git(bare_dir.path(), &["init", "--bare", "-b", "main"])?;
    let local = fixture()?;
    let p = local.path();
    git(
        p,
        &[
            "remote",
            "add",
            "origin",
            &bare_dir.path().to_string_lossy(),
        ],
    )?;
    push_branch(p, true)?;
    fetch_remote(p, Some("origin"))?;

    let refs = list_refs(p)?;
    assert!(refs.iter().any(|r| !r.remote
        && r.current
        && r.name == "main"
        && r.upstream.as_deref() == Some("origin/main")
        && r.ahead == 0
        && r.behind == 0));
    assert!(refs.iter().any(|r| r.remote && r.name == "origin/main"));

    fs::write(p.join("ahead.txt"), "one\n")?;
    git(p, &["add", "ahead.txt"])?;
    git(p, &["commit", "-m", "ahead commit"])?;
    let refs = list_refs(p)?;
    assert!(refs
        .iter()
        .any(|r| r.current && r.ahead == 1 && r.behind == 0));
    push_branch(p, false)?;
    assert_eq!(
        switch_branch(p, "feat/demo", true, Some("main"))?,
        "feat/demo"
    );
    assert_eq!(switch_branch(p, "main", false, None)?, "main");
    pull_branch(p)?;

    let wt = create_worktree(p, "restore-case", false)?;
    let branch = wt.branch.clone();
    let wt_path = wt.path.clone();
    fs::remove_dir_all(&wt_path)?;
    assert!(!wt_path.exists());
    let restored = restore_worktree(p, &branch)?;
    assert_eq!(restored.branch, branch);
    assert!(restored.path.is_dir());
    Ok(())
}

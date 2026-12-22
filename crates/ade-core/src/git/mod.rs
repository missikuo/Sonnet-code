use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};
use uuid::Uuid;

mod snapshot;
mod worktree;
pub use snapshot::{
    checkpoint, checkpoint_changes, checkpoint_diff, commits_since, inspect_workspace,
    load_checkpoint, restore, restore_inherited, Checkpoint, WorkspaceState,
};
pub use worktree::{
    create_worktree, default_branch, discard, fork_worktree, merge, prepare_merge, queued_branch,
    remove_merged, restore_worktree, Discard, MergePlan, Worktree,
};
#[cfg(test)]
mod tests;

const TREES: &str = ".ade-worktrees";
const SCOPE: &str = ":(exclude,top,icase).ade-worktrees";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Repository {
    pub root: PathBuf,
    pub branch: Option<String>,
    pub head: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Change {
    pub path: String,
    #[serde(default)]
    pub old_path: Option<String>,
    pub index: char,
    pub worktree: char,
}

fn command(root: &Path) -> Command {
    let mut c = Command::new("git");
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") {
            c.env_remove(k);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.current_dir(root)
        .stdin(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .args(["-c", "core.fsmonitor=false", "-c", "color.ui=false"]);
    c
}

fn checked(out: Output) -> Result<Vec<u8>> {
    ensure!(
        out.status.success(),
        "Git {}: {}{}",
        out.status,
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    );
    Ok(out.stdout)
}

fn run(c: &mut Command) -> Result<String> {
    Ok(String::from_utf8_lossy(&checked(c.output()?)?)
        .trim_end_matches(['\r', '\n'])
        .to_owned())
}

fn git(root: &Path, args: &[&str]) -> Result<String> {
    run(command(root).args(args)).with_context(|| format!("git {} ({})", args[0], root.display()))
}

fn lines0(s: &str) -> impl Iterator<Item = &str> {
    s.split_terminator('\0')
}

fn absolute(root: &Path, flag: &str) -> Result<PathBuf> {
    Ok(crate::strip_verbatim(PathBuf::from(git(
        root,
        &["rev-parse", "--path-format=absolute", flag],
    )?)))
}

pub fn discover(path: &Path) -> Result<Repository> {
    let root = absolute(path, "--show-toplevel")?;
    let branch = command(&root)
        .args(["symbolic-ref", "-q", "HEAD"])
        .output()?;
    let branch = if branch.status.code() == Some(1) {
        None
    } else {
        let name = String::from_utf8_lossy(&checked(branch)?).into_owned();
        Some(
            name.trim_end()
                .strip_prefix("refs/heads/")
                .context("HEAD 未指向本地分支")?
                .to_owned(),
        )
    };
    let head = command(&root)
        .args(["rev-parse", "--verify", "-q", "HEAD^{commit}"])
        .output()?;
    let head = if head.status.code() == Some(1) && branch.is_some() {
        None
    } else {
        Some(
            String::from_utf8_lossy(&checked(head)?)
                .trim_end()
                .to_owned(),
        )
    };
    Ok(Repository { root, branch, head })
}

fn repo(root: &Path) -> Result<Repository> {
    let r = discover(root)?;
    ensure!(
        root.canonicalize()? == r.root.canonicalize()?,
        "必须指定仓库根目录"
    );
    Ok(r)
}

fn ready(root: &Path) -> Result<PathBuf> {
    let admin = absolute(root, "--git-dir")?;
    for marker in [
        "MERGE_HEAD",
        "REBASE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_LOG",
        "index.lock",
    ] {
        ensure!(
            !admin.join(marker).try_exists()?,
            "仓库操作未结束: {marker}"
        );
    }
    ensure!(
        git(root, &["ls-files", "-u", "-z"])?.is_empty(),
        "存在未解决冲突"
    );
    Ok(admin)
}

fn validate(path: &str) -> Result<()> {
    ensure!(
        !path.contains(['\\', ':', '\n', '\r', '\0', '"'])
            && !path.split('/').any(|p| p.is_empty()
                || p == "."
                || p == ".."
                || p.eq_ignore_ascii_case(".git")
                || p.ends_with([' ', '.']))
            && !path.split('/').next().unwrap().eq_ignore_ascii_case(TREES),
        "不支持的路径: {path}"
    );
    Ok(())
}

pub fn changes(root: &Path) -> Result<Vec<Change>> {
    repo(root)?;
    let status = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
            "--find-renames",
            "--",
            ".",
            SCOPE,
        ],
    )?;
    let mut fields = lines0(&status);
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        let path = entry.get(3..).context("无效的 Git 状态")?;
        validate(path)?;
        let index = entry.as_bytes()[0] as char;
        let worktree = entry.as_bytes()[1] as char;
        let old_path = if matches!(index, 'R' | 'C') || matches!(worktree, 'R' | 'C') {
            let old = fields.next().context("缺少原文件路径")?;
            validate(old)?;
            Some(old.into())
        } else {
            None
        };
        changes.push(Change {
            path: path.into(),
            old_path,
            index,
            worktree,
        });
    }
    Ok(changes)
}

pub fn diff(root: &Path, path: &str) -> Result<String> {
    diff_with_whitespace(root, path, false)
}

pub fn diff_with_whitespace(root: &Path, path: &str, ignore_whitespace: bool) -> Result<String> {
    let r = repo(root)?;
    let change = changes(root)?
        .into_iter()
        .find(|c| c.path == path)
        .context("文件不在变更列表")?;
    patch_worktree(root, r.head.as_deref(), &change, ignore_whitespace)
}

pub fn worktree_diff(root: &Path, head: Option<&str>, change: &Change) -> Result<String> {
    patch_worktree(root, head, change, false)
}

fn patch_command(root: &Path, ignore_whitespace: bool) -> Command {
    let mut command = command(root);
    command.args([
        "-c",
        "core.quotePath=false",
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--full-index",
        "--find-renames",
    ]);
    if ignore_whitespace {
        command.arg("--ignore-all-space");
    }
    command
}

fn patch_worktree(
    root: &Path,
    head: Option<&str>,
    change: &Change,
    ignore_whitespace: bool,
) -> Result<String> {
    let path = &change.path;
    validate(path)?;
    let mut c = patch_command(root, ignore_whitespace);
    let new = change.index == '?';
    if new {
        c.args(["--no-index", "--", "/dev/null", path]);
    } else {
        let base = match head {
            Some(id) => id.to_owned(),
            None => git(root, &["mktree"])?,
        };
        c.args([&base, "--", path]);
        if let Some(old) = &change.old_path {
            validate(old)?;
            c.arg(old);
        }
    }
    let o = c.output()?;
    let bytes = if new && o.status.code() == Some(1) {
        o.stdout
    } else {
        checked(o)?
    };
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn range_changes(root: &Path, from: &str, to: &str) -> Result<Vec<Change>> {
    let records = git(
        root,
        &[
            "diff",
            "--find-renames",
            "--name-status",
            "-z",
            from,
            to,
            "--",
            ".",
            SCOPE,
        ],
    )?;
    let mut fields = lines0(&records);
    let mut changes = Vec::new();
    while let Some(kind) = fields.next() {
        let worktree = kind.chars().next().context("缺少变更类型")?;
        let mut path = fields.next().context("缺少文件路径")?;
        validate(path)?;
        let old_path = if matches!(worktree, 'R' | 'C') {
            let old = path.to_owned();
            path = fields.next().context("缺少重命名目标路径")?;
            validate(path)?;
            Some(old)
        } else {
            None
        };
        changes.push(Change {
            path: path.into(),
            old_path,
            index: ' ',
            worktree,
        });
    }
    Ok(changes)
}

pub fn range_diff(
    root: &Path,
    from: &str,
    to: &str,
    change: &Change,
    ignore_whitespace: bool,
) -> Result<String> {
    validate(&change.path)?;
    let mut command = patch_command(root, ignore_whitespace);
    command.args([from, to, "--", &change.path]);
    if let Some(old) = &change.old_path {
        validate(old)?;
        command.arg(old);
    }
    Ok(String::from_utf8_lossy(&checked(command.output()?)?).into_owned())
}

pub fn commit_range(root: &Path, commit: &str) -> Result<(String, String)> {
    ensure!(
        matches!(commit.len(), 40 | 64) && commit.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效的提交 ID"
    );
    let commit = git(
        root,
        &["rev-parse", "--verify", &format!("{commit}^{{commit}}")],
    )?;
    let parents = git(root, &["rev-list", "--parents", "-1", &commit])?;
    let from = match parents.split_ascii_whitespace().nth(1) {
        Some(parent) => parent.to_owned(),
        None => git(root, &["mktree"])?,
    };
    Ok((from, commit))
}

fn status_paths(change: &Change) -> impl Iterator<Item = &str> {
    std::iter::once(change.path.as_str()).chain(change.old_path.as_deref())
}

pub fn stage_file(root: &Path, change: &Change, staged: bool) -> Result<()> {
    let repository = repo(root)?;
    ready(root)?;
    for path in status_paths(change) {
        validate(path)?;
    }
    let mut command = command(root);
    command.arg("--literal-pathspecs");
    if staged {
        command.args(["add", "-A", "--"]);
    } else if repository.head.is_some() {
        command.args(["restore", "--staged", "--"]);
    } else {
        command.args(["rm", "--force", "--cached", "--"]);
    }
    run(command.args(status_paths(change)))?;
    Ok(())
}

pub fn restore_file(root: &Path, change: &Change) -> Result<()> {
    validate(&change.path)?;
    let current = checkpoint(root)?;
    current.matches(root)?;
    let mut command = command(root);
    command.arg("--literal-pathspecs");
    if change.index == '?' {
        ensure!(!root.join(&change.path).is_dir(), "不能删除整个目录");
        command.args(["clean", "-f", "--", &change.path]);
    } else {
        ensure!(change.worktree != ' ', "文件没有未暂存变更");
        command.args(["restore", "--worktree", "--", &change.path]);
    }
    run(&mut command)
        .with_context(|| format!("恢复文件失败，操作前转折点 {}", current.reference))?;
    Ok(())
}

fn patch_hunk(patch: &str, header: &str) -> Result<String> {
    let first = patch
        .find("\n@@ ")
        .context("此文件没有可操作的文本差异块")?
        + 1;
    let mut parts = patch[first..].split_inclusive('\n');
    let selected = parts
        .find(|line| line.trim_end_matches(['\r', '\n']) == header)
        .context("差异块已变化，请刷新后重试")?;
    let mut result = patch[..first].to_owned();
    result.push_str(selected);
    for line in parts.take_while(|line| !line.starts_with("@@ ")) {
        result.push_str(line);
    }
    Ok(result)
}

pub fn apply_worktree_hunk(
    root: &Path,
    change: &Change,
    preview: &str,
    header: &str,
    stage: bool,
) -> Result<()> {
    validate(&change.path)?;
    ensure!(
        change.worktree == 'M' && change.old_path.is_none(),
        "按块操作适用于未暂存的文本修改"
    );
    let admin = ready(root)?;
    let selected = patch_hunk(preview, header)?;
    let unstaged = String::from_utf8_lossy(&checked(
        patch_command(root, false)
            .args(["--", &change.path])
            .output()?,
    )?)
    .into_owned();
    let selected_body = selected
        .split_once("\n@@ ")
        .and_then(|(_, hunk)| hunk.split_once('\n'))
        .map(|(_, body)| body)
        .context("缺少差异块正文")?;
    let mut candidates = unstaged
        .lines()
        .filter(|line| line.starts_with("@@ "))
        .map(|line| patch_hunk(&unstaged, line))
        .filter_map(Result::ok)
        .filter(|patch| {
            patch
                .split_once("\n@@ ")
                .and_then(|(_, hunk)| hunk.split_once('\n'))
                .is_some_and(|(_, body)| body == selected_body)
        });
    let patch = candidates
        .next()
        .context("该差异块已暂存或与其他差异块重叠")?;
    ensure!(
        candidates.next().is_none(),
        "存在多个相同差异块，请按文件处理"
    );
    let mut command = command(root);
    command.args(["apply", "--whitespace=nowarn"]);
    if stage {
        command.arg("--cached");
    } else {
        let current = checkpoint(root)?;
        current.matches(root)?;
        command.arg("--reverse");
    }
    snapshot::input(&admin, command.arg("-"), &patch)?;
    Ok(())
}

struct Scratch(PathBuf);
impl Scratch {
    fn publish(mut self, destination: &Path) -> Result<()> {
        let mut last_err = None;
        for attempt in 0..6 {
            match fs::rename(&self.0, destination) {
                Ok(()) => {
                    self.0.clear();
                    return Ok(());
                }
                Err(err) if attempt < 5 && err.kind() == std::io::ErrorKind::PermissionDenied => {
                    last_err = Some(err);
                    std::thread::sleep(std::time::Duration::from_millis(25 * (attempt + 1)));
                }
                Err(err) => return Err(err.into()),
            }
        }
        Err(last_err
            .map(anyhow::Error::from)
            .unwrap_or_else(|| anyhow::anyhow!("无法更新文件: {}", destination.display())))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

fn index_command(root: &Path, index: &Path) -> Command {
    let mut c = command(root);
    c.env("GIT_INDEX_FILE", index).arg("--literal-pathspecs");
    c
}

pub fn commit_selected(root: &Path, paths: &[String], message: &str) -> Result<String> {
    ensure!(
        !message.trim().is_empty() && !paths.is_empty(),
        "请选择文件并填写提交信息"
    );
    let r = repo(root)?;
    ensure!(r.branch.is_some(), "HEAD 已分离");
    let admin = ready(root)?;
    let changed = changes(root)?;
    let mut selected = BTreeSet::new();
    for path in paths {
        ensure!(!root.join(path).is_dir(), "不能提交整个目录");
        let change = changed
            .iter()
            .find(|change| change.path == *path)
            .context("选择包含无效或未变更的文件")?;
        selected.insert(path.as_str());
        selected.extend(change.old_path.as_deref());
    }
    let lock = admin.join("index.lock");
    File::create_new(&lock)?;
    let lock = Scratch(lock);
    let index = admin.join("index");
    let temp = Scratch(admin.join(format!("sonnet-{}", Uuid::new_v4())));
    if index.try_exists()? {
        fs::copy(&index, &lock.0)?;
    } else {
        run(index_command(root, &temp.0).args(["read-tree", "--empty"]))?;
        fs::copy(&temp.0, &lock.0)?;
    }
    run(index_command(root, &temp.0).args(["read-tree", r.head.as_deref().unwrap_or("--empty")]))?;
    run(index_command(root, &temp.0)
        .args(["add", "-A", "--"])
        .args(&selected))?;
    let tree = run(index_command(root, &temp.0).arg("write-tree"))?;
    run(index_command(root, &lock.0)
        .args(["reset", "-q", &tree, "--"])
        .args(&selected))?;
    ensure!(repo(root)? == r, "分支已变化");
    let backup_index = if index.try_exists()? {
        let b = Scratch(admin.join(format!("sonnet-idx-bak-{}", Uuid::new_v4())));
        fs::copy(&index, &b.0)?;
        Some(b)
    } else {
        None
    };
    run(index_command(root, &temp.0).args(["commit", "-m", message]))?;
    if let Err(err) = lock.publish(&index) {
        if let Some(bak) = backup_index {
            let _ = bak.publish(&index);
        }
        return Err(err).context("已提交，更新索引失败（请刷新或检查文件占用）");
    }
    git(root, &["rev-parse", "HEAD"])
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Commit {
    pub id: String,
    pub timestamp: i64,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BranchRef {
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: String,
}

fn parse_track(track: &str) -> (u32, u32) {
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let inner = track
        .trim()
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or("");
    for part in inner.split(',') {
        let part = part.trim();
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.trim().parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

pub fn list_refs(root: &Path) -> Result<Vec<BranchRef>> {
    repo(root)?;
    let out = git(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%09%(HEAD)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let mut refs = Vec::new();
    for line in out.lines() {
        let mut fields = line.splitn(5, '\t');
        let Some(refname) = fields.next() else {
            continue;
        };
        if refname.ends_with("/HEAD") {
            continue;
        }
        let (name, remote) = if let Some(local) = refname.strip_prefix("refs/heads/") {
            (local.to_owned(), false)
        } else if let Some(rem) = refname.strip_prefix("refs/remotes/") {
            (rem.to_owned(), true)
        } else {
            continue;
        };
        let current = fields.next() == Some("*");
        let upstream = fields.next().filter(|s| !s.is_empty()).map(str::to_owned);
        let (ahead, behind) = parse_track(fields.next().unwrap_or(""));
        let last_commit = fields.next().unwrap_or("").to_owned();
        refs.push(BranchRef {
            name,
            remote,
            current,
            upstream,
            ahead,
            behind,
            last_commit,
        });
    }
    Ok(refs)
}

pub fn switch_branch(root: &Path, name: &str, create: bool, base: Option<&str>) -> Result<String> {
    let name = name.trim();
    ensure!(
        !name.is_empty() && !name.starts_with('-') && !name.contains(char::is_control),
        "分支名无效"
    );
    git(root, &["check-ref-format", "--branch", name]).context("分支名不符合 Git 规范")?;
    repo(root)?;
    ensure!(
        changes(root)?.is_empty(),
        "工作区有未提交更改，请先提交或暂存"
    );
    if create {
        let mut args = vec!["checkout", "-b", name];
        if let Some(base_ref) = base.map(str::trim).filter(|s| !s.is_empty()) {
            ensure!(!base_ref.starts_with('-'), "基准分支名无效");
            args.push(base_ref);
        }
        git(root, &args)?;
    } else {
        git(root, &["checkout", "--", name]).or_else(|_| git(root, &["checkout", name]))?;
    }
    git(root, &["symbolic-ref", "--short", "HEAD"])
}

pub fn fetch_remote(root: &Path, remote: Option<&str>) -> Result<String> {
    repo(root)?;
    let target = remote
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("origin");
    ensure!(
        !target.starts_with('-') && !target.contains(char::is_control),
        "远程仓库名无效"
    );
    git(root, &["fetch", "--prune", target])
}

pub fn pull_branch(root: &Path) -> Result<String> {
    let r = repo(root)?;
    ensure!(r.branch.is_some(), "当前为分离 HEAD，无法拉取");
    ensure!(
        changes(root)?.is_empty(),
        "工作区有未提交更改，请先提交或暂存"
    );
    git(root, &["pull", "--ff-only"])
}

pub fn push_branch(root: &Path, set_upstream: bool) -> Result<String> {
    let r = repo(root)?;
    let branch = r.branch.context("当前为分离 HEAD，无法推送")?;
    if set_upstream {
        git(root, &["push", "--set-upstream", "origin", &branch])
    } else {
        git(root, &["push"])
    }
}

pub fn history(root: &Path, limit: usize) -> Result<Vec<Commit>> {
    if repo(root)?.head.is_none() || limit == 0 {
        return Ok(Vec::new());
    }
    let log = git(
        root,
        &[
            "log",
            "--no-show-signature",
            "--format=%H%x09%ct%x09%s",
            &format!("-n{limit}"),
            "HEAD",
            "--",
        ],
    )?;
    log.lines()
        .map(|line| {
            let mut fields = line.splitn(3, '\t');
            let id = fields.next().context("缺少提交 ID")?.to_owned();
            let timestamp = fields.next().context("缺少时间")?.parse()?;
            let subject = fields.next().context("缺少提交标题")?.to_owned();
            Ok(Commit {
                id,
                timestamp,
                subject,
            })
        })
        .collect()
}

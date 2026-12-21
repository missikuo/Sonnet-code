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
pub use snapshot::{checkpoint, load_checkpoint, restore, Checkpoint};
pub use worktree::{
    create_worktree, default_branch, discard, merge, prepare_merge, queued_branch, remove_merged,
    Discard, MergePlan, Worktree,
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
            "--no-renames",
            "--",
            ".",
            SCOPE,
        ],
    )?;
    lines0(&status)
        .map(|s| {
            let path = s.get(3..).context("无效的 Git 状态")?;
            validate(path)?;
            Ok(Change {
                path: path.into(),
                index: s.as_bytes()[0] as char,
                worktree: s.as_bytes()[1] as char,
            })
        })
        .collect()
}

pub fn diff(root: &Path, path: &str) -> Result<String> {
    let r = repo(root)?;
    let change = changes(root)?
        .into_iter()
        .find(|c| c.path == path)
        .context("文件不在变更列表")?;
    let mut c = command(root);
    c.args([
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ]);
    let new = change.index == '?';
    if new {
        c.args(["--no-index", "--", "/dev/null", path]);
    } else {
        let base = match r.head {
            Some(id) => id,
            None => git(root, &["mktree"])?,
        };
        c.args([&base, "--", path]);
    }
    let o = c.output()?;
    let bytes = if new && o.status.code() == Some(1) {
        o.stdout
    } else {
        checked(o)?
    };
    Ok(String::from_utf8_lossy(&bytes).into_owned())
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
    let changed = changes(root)?
        .into_iter()
        .map(|c| c.path)
        .collect::<BTreeSet<_>>();
    ensure!(
        paths.iter().all(|p| changed.contains(p)),
        "选择包含无效或未变更的文件"
    );
    for path in paths {
        ensure!(!root.join(path).is_dir(), "不能提交整个目录");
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
        .args(paths))?;
    let tree = run(index_command(root, &temp.0).arg("write-tree"))?;
    run(index_command(root, &lock.0)
        .args(["reset", "-q", &tree, "--"])
        .args(paths))?;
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

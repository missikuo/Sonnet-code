use super::*;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 串行化工作树目录创建与 `git worktree add`，避免并行子任务同时建树时发生目录/Git 锁竞争。
static WORKTREE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Worktree {
    pub project: PathBuf,
    pub path: PathBuf,
    pub branch: String,
    owner: String,
}

fn identifier(id: &str) -> Result<()> {
    ensure!(
        !id.is_empty()
            && id.len() <= 96
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "无效的任务 ID"
    );
    Ok(())
}

fn container(root: &Path) -> Result<PathBuf> {
    let dir = root.join(TREES);
    ensure!(
        snapshot::ordinary(&dir)?.is_dir()
            && dir.canonicalize()?.parent() == Some(&root.canonicalize()?),
        "工作树目录不受控"
    );
    Ok(dir)
}

fn reserved(root: &Path, revision: &str) -> Result<()> {
    let names = git(root, &["ls-tree", "-z", "--name-only", revision])?;
    ensure!(
        !lines0(&names).any(|n| n.eq_ignore_ascii_case(TREES)),
        "分支占用受控目录"
    );
    Ok(())
}

pub fn create_worktree(project: &Path, id: &str, automation: bool) -> Result<Worktree> {
    create(
        project,
        id,
        if automation { "auto/" } else { "sonnet/task-" },
        None,
    )
}

pub fn create_worktree_from(project: &Path, id: &str, base: &str) -> Result<Worktree> {
    let refs = list_refs(project)?;
    let branch = refs
        .iter()
        .find(|r| {
            let prefix = if r.remote {
                "refs/remotes/"
            } else {
                "refs/heads/"
            };
            base == format!("{prefix}{}", r.name) || (base == r.name && !base.starts_with("refs/"))
        })
        .context("基准分支已不存在，请重新选择")?;
    let namespace = if branch.remote { "remotes" } else { "heads" };
    let reference = format!("refs/{namespace}/{}", branch.name);
    let commit = git(project, &["rev-parse", "--verify", &reference])?;
    create(project, id, "sonnet/task-", Some(commit.trim()))
}

fn create(project: &Path, id: &str, prefix: &str, base: Option<&str>) -> Result<Worktree> {
    let _guard = WORKTREE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    identifier(id)?;
    let r = repo(project)?;
    let head = r.head.as_deref().context("需要初始提交")?;
    ensure!(r.branch.is_some(), "HEAD 已分离");
    ready(project)?;
    let head = base.unwrap_or(head);
    reserved(project, head)?;
    ensure!(
        git(project, &["ls-files", "-z", "--", ":(icase).ade-worktrees"])?.is_empty(),
        "索引占用受控目录"
    );
    let branch = format!("{prefix}{id}");
    let dir = r.root.join(TREES);
    if !dir.try_exists()? {
        fs::create_dir(&dir)?;
    }
    let path = container(&r.root)?.join(branch.replace('/', "-"));
    ensure!(
        fs::symlink_metadata(&path).is_err() && !path.try_exists()?,
        "工作树路径已存在"
    );
    run(command(project)
        .args(["worktree", "add", "-b", &branch])
        .arg(&path)
        .arg(head))?;
    let owner = Uuid::new_v4().to_string();
    let tree = Worktree {
        project: r.root,
        path,
        branch,
        owner,
    };
    let admin = tree.check_registration()?;
    File::create_new(admin.join("sonnet-owner"))?.write_all(tree.marker().as_bytes())?;
    Ok(tree)
}

pub fn restore_worktree(project: &Path, branch: &str) -> Result<Worktree> {
    let _guard = WORKTREE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let id = branch
        .strip_prefix("auto/")
        .or_else(|| branch.strip_prefix("sonnet/task-"))
        .context("非 Sonnet 托管分支")?;
    identifier(id)?;
    let r = repo(project)?;
    ensure!(
        command(project)
            .args([
                "show-ref",
                "--verify",
                "-q",
                &format!("refs/heads/{branch}")
            ])
            .status()?
            .success(),
        "保留分支不存在"
    );
    let _ = git(project, &["worktree", "prune"]);
    let dir = r.root.join(TREES);
    if !dir.try_exists()? {
        fs::create_dir(&dir)?;
    }
    let path = container(&r.root)?.join(branch.replace('/', "-"));
    ensure!(
        fs::symlink_metadata(&path).is_err() && !path.try_exists()?,
        "工作树路径已存在"
    );
    run(command(project)
        .args(["worktree", "add"])
        .arg(&path)
        .arg(branch))?;
    let owner = Uuid::new_v4().to_string();
    let tree = Worktree {
        project: r.root,
        path,
        branch: branch.to_owned(),
        owner,
    };
    let admin = tree.check_registration()?;
    let marker = admin.join("sonnet-owner");
    fs::write(marker, tree.marker().as_bytes())?;
    Ok(tree)
}

pub fn fork_worktree(
    project: &Path,
    id: &str,
    source: &Path,
    target: &Checkpoint,
) -> Result<Worktree> {
    repo(source)?;
    ensure!(
        absolute(source, "--git-common-dir")?.canonicalize()?
            == absolute(project, "--git-common-dir")?.canonicalize()?,
        "转折点属于其他仓库"
    );
    ensure!(
        &load_checkpoint(source, &target.reference)? == target,
        "转折点元数据不匹配"
    );
    let tree = create(
        project,
        id,
        "sonnet/task-",
        target.repository.head.as_deref(),
    )?;
    snapshot::restore_fork(&tree.path, target)
        .with_context(|| format!("分叉恢复未完成，隔离工作树保留于 {}", tree.path.display()))?;
    Ok(tree)
}

impl Worktree {
    fn marker(&self) -> String {
        format!(
            "{}\n{}\n{}",
            self.owner,
            self.branch,
            self.project.display()
        )
    }

    fn check_registration(&self) -> Result<PathBuf> {
        identifier(
            self.branch
                .strip_prefix("auto/")
                .or_else(|| self.branch.strip_prefix("sonnet/task-"))
                .context("非 Sonnet 分支")?,
        )?;
        ensure!(
            self.project == repo(&self.project)?.root
                && self.path == container(&self.project)?.join(self.branch.replace('/', "-")),
            "工作树路径不匹配"
        );
        ensure!(
            snapshot::ordinary(&self.path)?.is_dir()
                && snapshot::ordinary(&self.path.join(".git"))?.is_file(),
            "工作树目录已替换"
        );
        let r = repo(&self.path)?;
        ensure!(r.branch.as_ref() == Some(&self.branch), "工作树分支已变化");
        let admin = absolute(&self.path, "--git-dir")?;
        let common = absolute(&self.project, "--git-common-dir")?;
        ensure!(
            admin.canonicalize()?.parent() == Some(&common.join("worktrees").canonicalize()?)
                && absolute(&self.path, "--git-common-dir")?.canonicalize()?
                    == common.canonicalize()?,
            "工作树仓库不匹配"
        );
        let link = PathBuf::from(fs::read_to_string(admin.join("gitdir"))?.trim_end());
        let link = if link.is_absolute() {
            link
        } else {
            admin.join(link)
        };
        ensure!(
            link.canonicalize()? == self.path.join(".git").canonicalize()?,
            "工作树注册信息不匹配"
        );
        Ok(admin)
    }

    fn verify(&self) -> Result<()> {
        self.verified_path()?;
        ready(&self.path)?;
        Ok(())
    }

    pub fn verified_path(&self) -> Result<PathBuf> {
        let admin = self.check_registration()?;
        ensure!(
            fs::read_to_string(admin.join("sonnet-owner"))? == self.marker(),
            "工作树归属不匹配"
        );
        Ok(self.path.clone())
    }
}

pub fn queued_branch(project: &Path, id: &str) -> Result<Repository> {
    identifier(id)?;
    let r = repo(project)?;
    let branch = format!("task/queued-{id}");
    ensure!(r.branch.is_some() && r.head.is_some(), "需要已有本地分支");
    ready(project)?;
    if r.branch.as_deref() == Some(&branch) {
        return Ok(r);
    }
    ensure!(changes(project)?.is_empty(), "主目录有未提交变更");
    git(project, &["checkout", "-b", &branch])?;
    repo(project)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MergePlan {
    pub worktree: Worktree,
    pub source: String,
    pub main: String,
}

pub fn default_branch(root: &Path) -> Result<String> {
    if let Ok(out) = git(
        root,
        &["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"],
    ) {
        if let Some(name) = out.strip_prefix("origin/") {
            if !name.is_empty() {
                return Ok(name.to_owned());
            }
        }
    }
    for candidate in ["main", "master"] {
        let out = command(root)
            .args([
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{candidate}"),
            ])
            .output()?;
        if out.status.success() {
            return Ok(candidate.to_owned());
        }
    }
    repo(root)?
        .branch
        .filter(|b| {
            !b.starts_with("sonnet/task-")
                && !b.starts_with("auto/")
                && !b.starts_with("task/queued-")
        })
        .context("无法检测默认分支，请先切换到目标主分支")
}

pub fn prepare_merge(tree: &Worktree) -> Result<MergePlan> {
    tree.verify()?;
    let main = repo(&tree.project)?;
    let target = default_branch(&tree.project)?;
    ensure!(
        main.branch.as_deref() == Some(target.as_str()),
        "请先在项目目录切换到 {target}"
    );
    ready(&tree.project)?;
    reserved(&tree.project, "HEAD")?;
    ensure!(
        git(
            &tree.project,
            &["ls-files", "-z", "--", ":(icase).ade-worktrees"]
        )?
        .is_empty(),
        "主目录索引占用受控目录"
    );
    ensure!(
        changes(&tree.path)?.is_empty() && changes(&tree.project)?.is_empty(),
        "请先提交全部变更"
    );
    let source = git(&tree.path, &["rev-parse", "HEAD"])?;
    reserved(&tree.path, &source)?;
    Ok(MergePlan {
        worktree: tree.clone(),
        source,
        main: main.head.context("缺少 main 提交")?,
    })
}

pub fn merge(confirmed: &MergePlan) -> Result<String> {
    let tree = &confirmed.worktree;
    ensure!(
        &prepare_merge(tree)? == confirmed,
        "合并条件已变化，请重新确认"
    );
    git(
        &tree.project,
        &[
            "merge-tree",
            "--write-tree",
            &confirmed.main,
            &confirmed.source,
        ],
    )
    .context("合并预检失败，请处理冲突")?;
    git(
        &tree.project,
        &[
            "merge",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-edit",
            "--no-ff",
            &confirmed.source,
        ],
    )?;
    git(&tree.project, &["rev-parse", "HEAD"])
}

#[derive(Debug)]
pub struct Discard {
    tree: Worktree,
    backup: Checkpoint,
    deadline: Instant,
}

fn removable(root: &Path) -> Result<()> {
    let admin = absolute(root, "--git-dir")?;
    ensure!(!admin.join("locked").try_exists()?, "工作树已锁定");
    ensure!(
        !root.join(TREES).try_exists()?,
        "存在嵌套工作树，保留原目录"
    );
    Ok(())
}

pub fn remove_merged(tree: &Worktree) -> Result<()> {
    tree.verify()?;
    removable(&tree.path)?;
    ensure!(changes(&tree.path)?.is_empty(), "工作树仍有未提交变更");
    ensure!(
        git(
            &tree.path,
            &[
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "-z"
            ]
        )?
        .is_empty(),
        "工作树保留了本地忽略文件"
    );
    let target = format!("refs/heads/{}", default_branch(&tree.project)?);
    git(
        &tree.path,
        &["merge-base", "--is-ancestor", "HEAD", &target],
    )
    .context("工作树当前提交尚未合并")?;
    run(command(&tree.project)
        .args(["worktree", "remove"])
        .arg(&tree.path))?;
    let _ = git(&tree.project, &["branch", "-d", &tree.branch]);
    Ok(())
}

pub fn discard(tree: &Worktree) -> Result<Discard> {
    tree.verify()?;
    removable(&tree.path)?;
    let backup = checkpoint(&tree.path)?;
    Ok(Discard {
        tree: tree.clone(),
        backup,
        deadline: Instant::now() + Duration::from_secs(6),
    })
}

impl Discard {
    pub fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }
    pub fn undo(self) -> Worktree {
        self.tree
    }
    pub fn finish(self) -> Result<Checkpoint> {
        ensure!(self.remaining().is_zero(), "仍在撤销期");
        self.tree.verify()?;
        removable(&self.tree.path)?;
        self.backup.matches(&self.tree.path)?;
        // 先移动到随机目录，避免复核后继续删除原路径上的新文件。
        let isolated = container(&self.tree.project)?.join(format!("retiring-{}", Uuid::new_v4()));
        let relocate = |from: &Path, to: &Path| {
            run(command(&self.tree.project)
                .args(["worktree", "move"])
                .arg(from)
                .arg(to))
        };
        relocate(&self.tree.path, &isolated)?;
        let remove = || -> Result<()> {
            let mut expected = self.backup.clone();
            expected.repository.root = isolated.clone();
            expected.matches(&isolated)?;
            removable(&isolated)?;
            let mut cmd = command(&self.tree.project);
            cmd.args(["worktree", "remove", "--force"]);
            run(cmd.arg(&isolated))?;
            Ok(())
        };
        if let Err(error) = remove() {
            if !self.tree.path.try_exists()? && relocate(&isolated, &self.tree.path).is_ok() {
                return Err(error);
            }
            return Err(error.context(format!(
                "请检查隔离目录 {}，备份 {}",
                isolated.display(),
                self.backup.reference
            )));
        }
        Ok(self.backup)
    }
}

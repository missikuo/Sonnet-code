use super::*;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Checkpoint {
    pub repository: Repository,
    pub reference: String,
    pub commit: String,
    pub index_tree: String,
    pub files_tree: String,
    pub changes: Vec<Change>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceState {
    pub repository: Repository,
    pub index_tree: String,
    pub files_tree: String,
}

pub fn inspect_workspace(root: &Path) -> Result<WorkspaceState> {
    let repository = repo(root)?;
    let admin = ready(root)?;
    let index_tree = git(root, &["write-tree"])?;
    let files_tree = raw_tree(root, &admin)?;
    ensure!(repo(root)? == repository, "分支已变化");
    Ok(WorkspaceState {
        repository,
        index_tree,
        files_tree,
    })
}

pub fn commits_since(root: &Path, from: &str, to: &str) -> Result<usize> {
    git(root, &["rev-list", "--count", &format!("{from}..{to}")])?
        .parse()
        .map_err(Into::into)
}

pub(super) fn ordinary(path: &Path) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            m.file_attributes() & 0x400 == 0,
            "拒绝重解析点: {}",
            path.display()
        );
    }
    ensure!(
        m.is_dir() || m.is_file(),
        "不支持链接或特殊文件: {}",
        path.display()
    );
    Ok(m)
}

fn file_at(root: &Path, name: &str) -> Result<bool> {
    validate(name)?;
    let mut p = root.to_owned();
    for part in name.split('/') {
        p.push(part);
        match fs::symlink_metadata(&p) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            result => {
                result?;
            }
        }
        let m = ordinary(&p)?;
        if m.is_file() {
            ensure!(p == root.join(name), "文件与目录冲突: {name}");
            return Ok(true);
        }
    }
    bail!("不支持嵌套仓库或目录替换: {name}")
}

pub(super) fn input(admin: &Path, c: &mut Command, data: &str) -> Result<String> {
    let path = admin.join(format!("sonnet-input-{}", Uuid::new_v4()));
    let mut f = File::create_new(&path)?;
    let path = Scratch(path);
    f.write_all(data.as_bytes())?;
    drop(f);
    run(c.stdin(File::open(&path.0)?))
}

fn raw_tree(root: &Path, admin: &Path) -> Result<String> {
    let tracked = git(root, &["ls-files", "-v", "--stage", "-z"])?;
    let mut paths = BTreeMap::new();
    for entry in lines0(&tracked) {
        let (meta, name) = entry.split_once('\t').context("无效索引")?;
        ensure!(
            meta.starts_with("H 100644 ") || meta.starts_with("H 100755 "),
            "不支持稀疏索引、子模块、链接或隐藏索引项: {name}"
        );
        validate(name)?;
        paths.insert(name, &meta[2..8]);
    }
    let others = git(
        root,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
            SCOPE,
        ],
    )?;
    for name in lines0(&others) {
        paths.insert(name, "100644");
    }
    let mut files = Vec::new();
    let mut names = String::new();
    for (name, mode) in paths {
        if file_at(root, name)? {
            #[cfg(unix)]
            let mode = {
                use std::os::unix::fs::PermissionsExt;
                let _ = mode;
                if root.join(name).metadata()?.permissions().mode() & 0o111 != 0 {
                    "100755"
                } else {
                    "100644"
                }
            };
            names.push_str(name);
            names.push('\n');
            files.push((name, mode));
        }
    }
    // 绕过 clean 过滤器，保留工作区的原始字节和换行符。
    let ids = input(
        admin,
        command(root).args(["hash-object", "-w", "--no-filters", "--stdin-paths"]),
        &names,
    )?;
    ensure!(files.len() == ids.lines().count(), "工作区快照不完整");
    let mut records = String::new();
    for ((name, mode), id) in files.into_iter().zip(ids.lines()) {
        records.push_str(&format!("{mode} {id}\t{name}\0"));
    }
    let index = Scratch(admin.join(format!("sonnet-{}", Uuid::new_v4())));
    input(
        admin,
        index_command(root, &index.0).args(["update-index", "-z", "--index-info"]),
        &records,
    )?;
    run(index_command(root, &index.0).arg("write-tree"))
}

fn internal(root: &Path) -> Command {
    let mut cmd = command(root);
    cmd.args([
        "-c",
        "user.name=Sonnet",
        "-c",
        "user.email=snapshot@sonnet.invalid",
        "commit-tree",
    ]);
    cmd
}

impl Checkpoint {
    pub(super) fn matches(&self, root: &Path) -> Result<()> {
        let admin = ready(root)?;
        ensure!(
            repo(root)? == self.repository
                && git(root, &["write-tree"])? == self.index_tree
                && raw_tree(root, &admin)? == self.files_tree,
            "分支、暂存区或工作区已变化"
        );
        Ok(())
    }

    fn verify(&self, root: &Path) -> Result<()> {
        ensure!(
            &load_checkpoint(root, &self.reference)? == self,
            "转折点元数据不匹配"
        );
        Ok(())
    }
}

pub fn load_checkpoint(root: &Path, reference: &str) -> Result<Checkpoint> {
    let id = reference
        .strip_prefix("refs/sonnet/checkpoints/")
        .context("无效的转折点引用")?;
    Uuid::parse_str(id)?;
    let commit = git(root, &["rev-parse", "--verify", reference])?;
    let record = git(
        root,
        &[
            "show",
            "--no-notes",
            "--no-show-signature",
            "-s",
            "--format=%T%n%P%n%B",
            &commit,
        ],
    )?;
    let mut fields = record.splitn(3, '\n');
    let files_tree = fields.next().context("缺少工作区树")?.to_owned();
    let (head, index) = fields
        .next()
        .and_then(|s| s.split_once(' '))
        .context("缺少转折点父提交")?;
    let index_tree = git(
        root,
        &["rev-parse", "--verify", &format!("{index}^{{tree}}")],
    )?;
    let (repository, changes): (Repository, Vec<Change>) =
        serde_json::from_str(fields.next().context("缺少转折点记录")?)?;
    ensure!(
        repository.head.as_deref() == Some(head) && repository.branch.is_some(),
        "转折点分支或提交不匹配"
    );
    Ok(Checkpoint {
        repository,
        reference: reference.into(),
        commit,
        index_tree,
        files_tree,
        changes,
    })
}

pub fn checkpoint(root: &Path) -> Result<Checkpoint> {
    let repository = repo(root)?;
    let head = repository
        .head
        .as_deref()
        .context("创建转折点需要初始提交")?;
    ensure!(repository.branch.is_some(), "HEAD 已分离");
    let admin = ready(root)?;
    let changes = changes(root)?;
    ensure!(
        git(
            root,
            &[
                "diff",
                "--cached",
                "--name-only",
                "-z",
                "--ita-visible-in-index"
            ]
        )? == git(
            root,
            &[
                "diff",
                "--cached",
                "--name-only",
                "-z",
                "--ita-invisible-in-index"
            ]
        )?,
        "暂不支持 intent-to-add 索引项"
    );
    let index_tree = git(root, &["write-tree"])?;
    let files_tree = raw_tree(root, &admin)?;
    let index = run(internal(root).args([&index_tree, "-p", head, "-m", "Sonnet index"]))?;
    let msg = serde_json::to_string(&(&repository, &changes))?;
    let commit = input(
        &admin,
        internal(root).args([&files_tree, "-p", head, "-p", &index]),
        &msg,
    )?;
    let reference = format!("refs/sonnet/checkpoints/{}", Uuid::new_v4());
    ensure!(repo(root)? == repository, "分支已变化");
    git(root, &["update-ref", &reference, &commit, ""])?;
    Ok(Checkpoint {
        repository,
        reference,
        commit,
        index_tree,
        files_tree,
        changes,
    })
}

pub fn checkpoint_changes(root: &Path, from: &Checkpoint, to: &Checkpoint) -> Result<Vec<Change>> {
    range_changes(root, &from.files_tree, &to.files_tree)
}

pub fn checkpoint_diff(
    root: &Path,
    from: &Checkpoint,
    to: &Checkpoint,
    path: &str,
) -> Result<String> {
    let change = checkpoint_changes(root, from, to)?
        .into_iter()
        .find(|change| change.path == path)
        .context("文件不在转折点变更列表")?;
    range_diff(root, &from.files_tree, &to.files_tree, &change, false)
}

type Tree = BTreeMap<String, (String, String)>;
fn entries(root: &Path, tree: &str) -> Result<Tree> {
    let mut entries = Tree::new();
    for item in lines0(&git(root, &["ls-tree", "-rz", tree])?) {
        let (meta, name) = item.split_once('\t').context("无效树对象")?;
        validate(name)?;
        let (mode, id) = meta.split_once(" blob ").context("不支持子模块")?;
        ensure!(matches!(mode, "100644" | "100755"), "不支持特殊文件");
        entries.insert(name.to_owned(), (mode.to_owned(), id.to_owned()));
    }
    Ok(entries)
}

pub fn restore(root: &Path, target: &Checkpoint) -> Result<Checkpoint> {
    let current = repo(root)?;
    ensure!(
        current.root == target.repository.root && current.branch == target.repository.branch,
        "转折点属于其他工作树或分支"
    );
    target.verify(root)?;
    restore_at(root, target, current)
}

pub fn restore_inherited(tree: &Worktree, target: &Checkpoint) -> Result<Checkpoint> {
    let root = tree.verified_path()?;
    target.verify(&root)?;
    restore_at(&root, target, repo(&root)?)
}

pub(super) fn restore_fork(root: &Path, target: &Checkpoint) -> Result<Checkpoint> {
    let current = repo(root)?;
    ensure!(
        current.head == target.repository.head && changes(root)?.is_empty(),
        "分叉目录已变化"
    );
    restore_at(root, target, current)
}

fn restore_at(root: &Path, target: &Checkpoint, current: Repository) -> Result<Checkpoint> {
    let backup = checkpoint(root)?;
    let from = entries(root, &backup.files_tree)?;
    let to = entries(root, &target.files_tree)?;
    let paths = from
        .keys()
        .chain(to.keys())
        .filter(|n| from.get(*n) != to.get(*n))
        .collect::<BTreeSet<_>>();
    let descendant_in_from = |name: &str| {
        let prefix = format!("{name}/");
        from.keys().any(|k| k.starts_with(&prefix))
    };
    let ancestor_in_from = |name: &str| {
        let mut cur = name;
        while let Some((parent, _)) = cur.rsplit_once('/') {
            if from.contains_key(parent) {
                return true;
            }
            cur = parent;
        }
        false
    };
    for name in &paths {
        if from.contains_key(*name) {
            ensure!(file_at(root, name)?, "文件已消失: {name}");
        } else if descendant_in_from(name) || ancestor_in_from(name) {
            // 文件与目录互换：将在第一阶段移除旧文件并清理空目录后复核。
            let p = root.join(name);
            if fs::symlink_metadata(&p).is_ok() {
                let _ = ordinary(&p)?;
            }
        } else {
            ensure!(!file_at(root, name)?, "路径已被其他文件占用: {name}");
        }
    }
    let admin = ready(root)?;
    backup.matches(root)?;
    let index_path = admin.join("index");
    let prev_index = if index_path.try_exists()? {
        let p = Scratch(admin.join(format!("sonnet-prev-idx-{}", Uuid::new_v4())));
        fs::copy(&index_path, &p.0)?;
        Some(p)
    } else {
        None
    };
    let lock = admin.join("index.lock");
    let mut handle = File::create_new(&lock)?;
    let lock = Scratch(lock);
    let tmp = Scratch(admin.join(format!("sonnet-{}", Uuid::new_v4())));
    run(index_command(root, &tmp.0).args(["read-tree", &target.index_tree]))?;
    std::io::copy(&mut File::open(&tmp.0)?, &mut handle)?;
    drop(handle);
    let saved = absolute(root, "--git-common-dir")?.join(format!(
        "sonnet-recovery-{}",
        backup.reference.rsplit('/').next().unwrap()
    ));
    fs::create_dir(&saved)?;
    let mut moved = Vec::new();
    let mut written = Vec::new();
    let mut index_published = false;
    let mut branch_updated = false;
    let branch = format!("refs/heads/{}", current.branch.as_deref().unwrap());
    let apply = (|| -> Result<()> {
        // 第一阶段：移走所有变更/删除的旧文件并自下而上清理变空的目录。
        let mut parent_dirs = BTreeSet::new();
        for name in &paths {
            let path = root.join(name);
            if let Some((_, id)) = from.get(*name) {
                ensure!(file_at(root, name)?, "文件已消失: {name}");
                let old = saved.join(name);
                fs::create_dir_all(old.parent().unwrap())?;
                fs::rename(&path, &old)?;
                moved.push(*name);
                ensure!(
                    run(command(root)
                        .args(["hash-object", "--no-filters", "--"])
                        .arg(&old))?
                        == *id,
                    "文件已被外部修改: {name}"
                );
                let mut cur = path.parent();
                while let Some(dir) = cur {
                    if dir == root {
                        break;
                    }
                    parent_dirs.insert(dir.to_path_buf());
                    cur = dir.parent();
                }
            }
        }
        for dir in parent_dirs.into_iter().rev() {
            let _ = fs::remove_dir(&dir);
        }
        // 第二阶段：写入所有新增/恢复的目标文件。
        for name in &paths {
            if let Some((_mode, id)) = to.get(*name) {
                let path = root.join(name);
                ensure!(!file_at(root, name)?, "文件已存在: {name}");
                let bytes = checked(command(root).args(["cat-file", "blob", id]).output()?)?;
                fs::create_dir_all(path.parent().unwrap())?;
                let mut new_file = File::create_new(&path)?;
                written.push((*name, id));
                new_file.write_all(&bytes)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if _mode == "100755" {
                        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
                    }
                }
            }
        }
        ensure!(repo(root)? == backup.repository, "分支已变化");
        lock.publish(&index_path)?;
        index_published = true;
        git(
            root,
            &[
                "update-ref",
                &branch,
                target.repository.head.as_deref().unwrap(),
                backup.repository.head.as_deref().unwrap(),
            ],
        )?;
        branch_updated = true;
        let mut expected = target.clone();
        expected.repository.root = current.root;
        expected.repository.branch = current.branch;
        expected.matches(root)
    })();
    if let Err(error) = apply {
        let recover = (|| -> Result<()> {
            if branch_updated {
                git(
                    root,
                    &[
                        "update-ref",
                        &branch,
                        backup.repository.head.as_deref().unwrap(),
                        target.repository.head.as_deref().unwrap(),
                    ],
                )?;
            }
            if index_published {
                ensure!(
                    git(root, &["write-tree"])? == target.index_tree,
                    "恢复后的暂存区已被修改"
                );
                if let Some(prev) = prev_index {
                    prev.publish(&index_path)?;
                } else {
                    fs::remove_file(&index_path)?;
                }
            }
            for (name, id) in written.into_iter().rev() {
                let path = root.join(name);
                ensure!(file_at(root, name)?, "恢复后文件已消失: {name}");
                ensure!(
                    run(command(root)
                        .args(["hash-object", "--no-filters", "--"])
                        .arg(&path))?
                        == *id,
                    "恢复后文件已被修改: {name}"
                );
                fs::remove_file(&path)?;
                let mut parent = path.parent();
                while let Some(dir) = parent {
                    if dir == root || fs::remove_dir(dir).is_err() {
                        break;
                    }
                    parent = dir.parent();
                }
            }
            for name in moved {
                ensure!(!file_at(root, name)?, "文件路径已被占用: {name}");
                let path = root.join(name);
                fs::create_dir_all(path.parent().unwrap())?;
                fs::rename(saved.join(name), path)?;
            }
            Ok(())
        })();
        if let Err(recovery) = recover {
            return Err(error.context(format!(
                "恢复未完成：{recovery}；备份 {}，原始文件 {}",
                backup.reference,
                saved.display()
            )));
        }
        let _ = fs::remove_dir_all(&saved);
        return Err(error.context(format!(
            "恢复失败，已撤销本次文件操作；备份 {}",
            backup.reference
        )));
    }
    let _ = fs::remove_dir_all(saved);
    Ok(backup)
}

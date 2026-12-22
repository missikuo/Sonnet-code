//! 工作区文件：列目录、读文件、搜索、外部打开。

use super::*;

impl DesktopService {
    pub async fn list_files(&self, task_id: Uuid, query: String) -> Result<Vec<String>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || walk_files(&root, &query)).await?
    }

    pub async fn read_file(&self, task_id: Uuid, path: String) -> Result<String> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || {
            let target = resolve_safe_file(&root, &path)?;
            let meta = fs::metadata(&target)?;
            ensure!(meta.len() <= MAX_READ_BYTES, "文件过大，暂不支持预览");
            let bytes = fs::read(&target)?;
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        })
        .await?
    }

    pub async fn open_external(&self, task_id: Uuid, target: String) -> Result<()> {
        self.open_external_at(task_id, target, None, None).await
    }

    pub async fn open_external_at(
        &self,
        task_id: Uuid,
        target: String,
        path: Option<String>,
        line: Option<u32>,
    ) -> Result<()> {
        let (_, _, root) = self.task_root(task_id).await?;
        let canonical = strip_verbatim(root.canonicalize().context("工作区目录不可访问")?);
        let file_target = path
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .map(|rel| resolve_safe_file(&canonical, rel).map(strip_verbatim))
            .transpose()?;
        match target.as_str() {
            "folder" => {
                let mut cmd = Command::new("explorer.exe");
                if let Some(file) = file_target {
                    cmd.arg("/select,").arg(file);
                } else {
                    cmd.arg(&canonical);
                }
                cmd.spawn().context("无法打开文件夹")?;
            }
            "editor" => {
                let editor = self
                    .inner
                    .store
                    .setting(PREFERENCES_KEY)
                    .await?
                    .and_then(|v| serde_json::from_value::<Preferences>(v).ok())
                    .map(|p| p.editor)
                    .unwrap_or_else(|| "VS Code".into());
                let key = editor.trim().to_ascii_lowercase();
                let candidates: &[&str] = match key.as_str() {
                    "cursor" => &["cursor.cmd", "cursor.exe"],
                    "windsurf" => &["windsurf.cmd", "windsurf.exe"],
                    "zed" => &["zed.exe", "zed.cmd"],
                    "neovim" | "nvim" => &["nvim.exe", "nvim.cmd"],
                    "vs code" | "vscode" | "code" => &["code.cmd", "code.exe"],
                    other => bail!("不支持的编辑器: {other}"),
                };
                let exe = candidates.iter().find_map(|name| find_on_path(name));
                let Some(exe) = exe else {
                    bail!("未在 PATH 中找到 {editor}，请先安装或切换其他编辑器");
                };
                let mut cmd = Command::new(exe);
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                if let Some(file) = file_target {
                    if matches!(
                        key.as_str(),
                        "vs code" | "vscode" | "code" | "cursor" | "windsurf"
                    ) {
                        let loc = match line {
                            Some(n) if n > 0 => format!("{}:{n}", file.display()),
                            _ => file.display().to_string(),
                        };
                        cmd.args(["-g", &loc]);
                    } else if matches!(key.as_str(), "neovim" | "nvim") {
                        if let Some(n) = line.filter(|&n| n > 0) {
                            cmd.arg(format!("+{n}"));
                        }
                        cmd.arg(&file);
                    } else {
                        let loc = match line {
                            Some(n) if n > 0 => format!("{}:{n}", file.display()),
                            _ => file.display().to_string(),
                        };
                        cmd.arg(loc);
                    }
                } else {
                    cmd.arg(&canonical);
                }
                cmd.spawn().context("无法打开编辑器")?;
            }
            _ => bail!("不支持的外部打开目标: {target}"),
        }
        Ok(())
    }

    pub async fn global_search(
        &self,
        query: String,
        workspace_id: Option<Uuid>,
        include_settled: bool,
        limit: usize,
    ) -> Result<Vec<ade_core::SearchHit>> {
        self.inner.store.rebuild_search_index().await?;
        self.inner
            .store
            .global_search(&query, workspace_id, include_settled, limit)
            .await
    }

    pub async fn list_dir_entries(
        &self,
        task_id: Uuid,
        rel_dir: String,
    ) -> Result<Vec<crate::FileEntry>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || crate::files::list_dir(&root, &rel_dir)).await?
    }

    pub async fn search_file_contents(
        &self,
        task_id: Uuid,
        query: String,
        limit: usize,
    ) -> Result<Vec<crate::ContentMatch>> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        Ok(
            tokio::task::spawn_blocking(move || {
                crate::files::search_contents(&root, &query, limit)
            })
            .await?,
        )
    }

    pub async fn read_file_range(
        &self,
        task_id: Uuid,
        path: String,
        start_line: usize,
        line_count: usize,
    ) -> Result<crate::FileRange> {
        let (_, _, root) = self.resolve_task_root(task_id, true).await?;
        tokio::task::spawn_blocking(move || {
            crate::files::read_range(&root, &path, start_line, line_count)
        })
        .await?
    }
}

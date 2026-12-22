use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::Path,
};
use ts_rs::TS;

const MAX_RANGE_LINES: usize = 500;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const MAX_DIR_ENTRIES: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[ts(type = "number")]
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct ContentMatch {
    pub path: String,
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct FileRange {
    pub path: String,
    pub start_line: u32,
    pub total_lines: u32,
    pub is_binary: bool,
    pub text: String,
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | ".ade-worktrees" | "node_modules" | "target" | "dist" | ".next" | "__pycache__"
    )
}

fn rel_string(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .to_string_lossy()
        .replace('\\', "/")
}

pub(super) fn list_dir(root: &Path, rel_dir: &str) -> Result<Vec<FileEntry>> {
    let base = if rel_dir.trim().is_empty() {
        root.to_path_buf()
    } else {
        crate::service::resolve_safe_dir(root, rel_dir)?
    };
    let mut entries = Vec::new();
    for entry in fs::read_dir(&base).context("无法读取目录")? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_ignored_dir(&name) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        entries.push(FileEntry {
            name,
            path: rel_string(root, &entry.path()),
            is_dir: meta.is_dir(),
            size: if meta.is_file() { meta.len() } else { 0 },
        });
        if entries.len() >= MAX_DIR_ENTRIES {
            break;
        }
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(entries)
}

fn walk_for_search(
    dir: &Path,
    root: &Path,
    needle: &str,
    out: &mut Vec<ContentMatch>,
    limit: usize,
) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= limit {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_ignored_dir(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            walk_for_search(&path, root, needle, out, limit);
            continue;
        }
        if !meta.is_file() || meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(mut f) = fs::File::open(&path) else {
            continue;
        };
        let mut probe = [0u8; 512];
        let n = f.read(&mut probe).unwrap_or(0);
        if probe[..n].contains(&0) {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        let rel = rel_string(root, &path);
        for (idx, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(needle) {
                let mut trimmed = line.trim().to_owned();
                if trimmed.len() > 240 {
                    let end = trimmed.floor_char_boundary(240);
                    trimmed.truncate(end);
                    trimmed.push('…');
                }
                out.push(ContentMatch {
                    path: rel.clone(),
                    line: (idx + 1) as u32,
                    text: trimmed,
                });
                if out.len() >= limit {
                    return;
                }
            }
        }
    }
}

pub(super) fn search_contents(root: &Path, query: &str, limit: usize) -> Vec<ContentMatch> {
    let q = query.trim().to_lowercase();
    if q.is_empty() || limit == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    walk_for_search(root, root, &q, &mut out, limit.min(200));
    out
}

pub(super) fn read_range(
    root: &Path,
    rel_path: &str,
    start_line: usize,
    line_count: usize,
) -> Result<FileRange> {
    let target = crate::service::resolve_safe_file(root, rel_path)?;
    let mut f = fs::File::open(&target)?;
    let mut probe = [0u8; 512];
    let n = f.read(&mut probe)?;
    if probe[..n].contains(&0) {
        return Ok(FileRange {
            path: rel_path.to_owned(),
            start_line: 1,
            total_lines: 0,
            is_binary: true,
            text: String::new(),
        });
    }
    let start = start_line.max(1);
    let count = line_count.clamp(1, MAX_RANGE_LINES);
    let reader = BufReader::new(fs::File::open(&target)?);
    let mut total = 0usize;
    let mut lines = Vec::new();
    for line in reader.lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => bail!("文件不是有效的 UTF-8 文本"),
        };
        total += 1;
        if total >= start && lines.len() < count {
            lines.push(line);
        }
    }
    Ok(FileRange {
        path: rel_path.to_owned(),
        start_line: start as u32,
        total_lines: total as u32,
        is_binary: false,
        text: lines.join("\n"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn dir_content_search_and_range_skip_binary() {
        let dir = TempDir::new().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(
            dir.path().join("src/main.rs"),
            "fn a() {}\n// 中文检索标记\nfn b() {}\n",
        )
        .unwrap();
        fs::write(dir.path().join("bin.dat"), b"\x00\x01\x02hello").unwrap();

        let entries = list_dir(dir.path(), "").unwrap();
        assert!(entries[0].is_dir && entries[0].name == "src");

        let hits = search_contents(dir.path(), "中文检索", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].path, "src/main.rs");
        assert_eq!(hits[0].line, 2);

        let range = read_range(dir.path(), "src/main.rs", 2, 1).unwrap();
        assert_eq!(range.total_lines, 3);
        assert!(!range.is_binary);
        assert_eq!(range.text, "// 中文检索标记");

        let bin = read_range(dir.path(), "bin.dat", 1, 10).unwrap();
        assert!(bin.is_binary);
    }
}

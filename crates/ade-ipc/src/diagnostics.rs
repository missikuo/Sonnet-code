use ade_core::{providers::ProviderKind, Provider};
use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use ts_rs::TS;
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct ProviderDiagnostic {
    pub provider: Provider,
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub install_source: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct HostDiagnostics {
    pub pid: u32,
    pub logical_cpus: usize,
    #[ts(type = "number")]
    pub memory_total_bytes: u64,
    #[ts(type = "number")]
    pub memory_available_bytes: u64,
    pub memory_load_pct: u8,
    #[ts(type = "number")]
    pub process_working_set_bytes: u64,
    #[ts(type = "number")]
    pub data_disk_free_bytes: u64,
    #[ts(type = "number")]
    pub data_disk_total_bytes: u64,
    pub running_turns: usize,
    pub active_terminals: usize,
    pub collected_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct WorkspaceStorageItem {
    pub workspace_id: Uuid,
    pub name: String,
    pub path: String,
    #[ts(type = "number")]
    pub worktrees_bytes: u64,
    pub tracked_worktrees: usize,
    pub orphan_worktrees: Vec<String>,
    pub total_checkpoints: usize,
    pub orphan_checkpoints: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct StorageReport {
    pub data_dir: String,
    #[ts(type = "number")]
    pub db_bytes: u64,
    #[ts(type = "number")]
    pub wal_bytes: u64,
    pub attachment_count: usize,
    #[ts(type = "number")]
    pub attachment_bytes: u64,
    pub orphan_attachments: usize,
    pub task_count: usize,
    pub live_task_count: usize,
    pub closed_task_count: usize,
    pub workspaces: Vec<WorkspaceStorageItem>,
}

#[derive(Debug, Clone, Deserialize, TS)]
pub struct CleanupOptions {
    pub dry_run: bool,
    pub remove_orphan_checkpoints: bool,
    pub remove_orphan_worktrees: bool,
    pub remove_orphan_attachments: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct CleanupResult {
    pub dry_run: bool,
    pub removed_checkpoints: usize,
    pub removed_worktrees: usize,
    pub removed_attachments: usize,
    #[ts(type = "number")]
    pub reclaimed_bytes_estimate: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct DatabaseMaintenanceResult {
    pub integrity_ok: bool,
    pub integrity_message: String,
    #[ts(type = "number")]
    pub db_bytes_before: u64,
    #[ts(type = "number")]
    pub db_bytes_after: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct UpdateCheckReport {
    pub app_version: String,
    pub update_channel: String,
    pub checked_at: DateTime<Utc>,
    pub note: String,
    pub providers: Vec<ProviderDiagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
pub struct DiagnosticsExport {
    pub generated_at: DateTime<Utc>,
    pub report_json: String,
}

fn provider_kind(p: Provider) -> ProviderKind {
    match p {
        Provider::Codex => ProviderKind::Codex,
        Provider::Antigravity => ProviderKind::Antigravity,
        Provider::Pi => ProviderKind::Pi,
    }
}

fn classify_install_source(path: &Path, data_dir: &Path) -> String {
    let text = path.to_string_lossy().to_ascii_lowercase();
    let data = data_dir.to_string_lossy().to_ascii_lowercase();
    if !data.is_empty() && text.starts_with(&data) {
        return "managed".into();
    }
    if text.contains("node_modules") || text.contains("\\npm\\") || text.contains("/npm/") {
        return "npm_global".into();
    }
    "system".into()
}

fn probe_cli_version(provider: Provider, exe: &Path) -> Result<Option<String>, String> {
    let mut cmd = Command::new(exe);
    if provider == Provider::Pi
        && exe
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("node.exe"))
    {
        if let Some(script) = ade_core::providers::pi_cli_script() {
            cmd.arg(script);
        }
    }
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("版本探测超时".into());
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let line = stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(|s| redact_secrets(s));
    Ok(line)
}

pub(super) fn probe_providers(data_dir: &Path) -> Vec<ProviderDiagnostic> {
    [Provider::Codex, Provider::Antigravity, Provider::Pi]
        .into_iter()
        .map(|provider| match provider_kind(provider).executable() {
            Ok(exe) => {
                let install_source = classify_install_source(&exe, data_dir);
                match probe_cli_version(provider, &exe) {
                    Ok(version) => ProviderDiagnostic {
                        provider,
                        available: true,
                        path: Some(exe.display().to_string()),
                        version,
                        install_source,
                        error: None,
                    },
                    Err(error) => ProviderDiagnostic {
                        provider,
                        available: true,
                        path: Some(exe.display().to_string()),
                        version: None,
                        install_source,
                        error: Some(error),
                    },
                }
            }
            Err(err) => ProviderDiagnostic {
                provider,
                available: false,
                path: None,
                version: None,
                install_source: "missing".into(),
                error: Some(err.to_string()),
            },
        })
        .collect()
}

pub(super) fn collect_host_diagnostics(
    data_dir: &Path,
    running_turns: usize,
    active_terminals: usize,
) -> HostDiagnostics {
    let logical_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let (memory_total_bytes, memory_available_bytes, memory_load_pct) = memory_status();
    let process_working_set_bytes = process_working_set();
    let (data_disk_free_bytes, data_disk_total_bytes) = disk_space(data_dir);

    HostDiagnostics {
        pid: std::process::id(),
        logical_cpus,
        memory_total_bytes,
        memory_available_bytes,
        memory_load_pct,
        process_working_set_bytes,
        data_disk_free_bytes,
        data_disk_total_bytes,
        running_turns,
        active_terminals,
        collected_at: Utc::now(),
    }
}

#[cfg(windows)]
fn memory_status() -> (u64, u64, u8) {
    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }
    extern "system" {
        fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx {
        dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
        dw_memory_load: 0,
        ull_total_phys: 0,
        ull_avail_phys: 0,
        ull_total_page_file: 0,
        ull_avail_page_file: 0,
        ull_total_virtual: 0,
        ull_avail_virtual: 0,
        ull_avail_extended_virtual: 0,
    };
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok == 0 {
        return (0, 0, 0);
    }
    (
        status.ull_total_phys,
        status.ull_avail_phys,
        status.dw_memory_load.min(100) as u8,
    )
}

#[cfg(not(windows))]
fn memory_status() -> (u64, u64, u8) {
    (0, 0, 0)
}

#[cfg(windows)]
fn process_working_set() -> u64 {
    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    extern "system" {
        fn GetCurrentProcess() -> *mut core::ffi::c_void;
        fn K32GetProcessMemoryInfo(
            process: *mut core::ffi::c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }
    let mut counters = ProcessMemoryCounters {
        cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
        page_fault_count: 0,
        peak_working_set_size: 0,
        working_set_size: 0,
        quota_peak_paged_pool_usage: 0,
        quota_paged_pool_usage: 0,
        quota_peak_non_paged_pool_usage: 0,
        quota_non_paged_pool_usage: 0,
        pagefile_usage: 0,
        peak_pagefile_usage: 0,
    };
    let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
    if ok == 0 {
        0
    } else {
        counters.working_set_size as u64
    }
}

#[cfg(not(windows))]
fn process_working_set() -> u64 {
    0
}

#[cfg(windows)]
fn disk_space(path: &Path) -> (u64, u64) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    extern "system" {
        fn GetDiskFreeSpaceExW(
            directory_name: *const u16,
            free_bytes_available_to_caller: *mut u64,
            total_number_of_bytes: *mut u64,
            total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    if ok == 0 {
        (0, 0)
    } else {
        (avail, total)
    }
}

#[cfg(not(windows))]
fn disk_space(_path: &Path) -> (u64, u64) {
    (0, 0)
}

pub(super) fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            total = total.saturating_add(dir_size_bytes(&p));
        } else if meta.is_file() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

pub(super) fn list_checkpoint_refs(repo_root: &Path) -> Vec<String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(repo_root).args([
        "for-each-ref",
        "--format=%(refname)",
        "refs/sonnet/checkpoints/",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| s.starts_with("refs/sonnet/checkpoints/"))
        .map(str::to_owned)
        .collect()
}

pub(super) fn delete_checkpoint_ref(repo_root: &Path, reference: &str) -> Result<()> {
    anyhow::ensure!(
        reference.starts_with("refs/sonnet/checkpoints/"),
        "仅允许删除 Sonnet 快照引用"
    );
    let mut cmd = Command::new("git");
    cmd.current_dir(repo_root)
        .args(["update-ref", "-d", reference]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let status = cmd.status()?;
    anyhow::ensure!(status.success(), "删除快照引用失败: {reference}");
    Ok(())
}

pub(super) fn inspect_workspace_storage(
    workspace_id: Uuid,
    name: String,
    root: &Path,
    tracked_paths: &HashSet<PathBuf>,
    referenced_refs: &HashSet<String>,
) -> WorkspaceStorageItem {
    let wt_dir = root.join(".ade-worktrees");
    let mut worktrees_bytes = 0u64;
    let mut tracked_worktrees = 0usize;
    let mut orphan_worktrees = Vec::new();
    if wt_dir.is_dir() {
        worktrees_bytes = dir_size_bytes(&wt_dir);
        if let Ok(entries) = fs::read_dir(&wt_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let canon = p.canonicalize().unwrap_or_else(|_| p.clone());
                if tracked_paths.contains(&canon) {
                    tracked_worktrees += 1;
                } else {
                    orphan_worktrees.push(p.display().to_string());
                }
            }
        }
    }
    orphan_worktrees.sort();

    let refs = list_checkpoint_refs(root);
    let total_checkpoints = refs.len();
    let orphan_checkpoints: Vec<String> = refs
        .into_iter()
        .filter(|r| !referenced_refs.contains(r))
        .collect();

    WorkspaceStorageItem {
        workspace_id,
        name,
        path: root.display().to_string(),
        worktrees_bytes,
        tracked_worktrees,
        orphan_worktrees,
        total_checkpoints,
        orphan_checkpoints,
    }
}

pub(super) fn redact_secrets(input: &str) -> String {
    let mut out = input.to_owned();
    for prefix in ["sk-ant-", "sk-proj-", "sk-", "ghp_", "gho_", "github_pat_"] {
        while let Some(pos) = out.find(prefix) {
            let end = out[pos..]
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
                .map(|i| pos + i)
                .unwrap_or(out.len());
            if end > pos + prefix.len() {
                out.replace_range(pos..end, "[REDACTED]");
            } else {
                break;
            }
        }
    }
    for marker in ["bearer ", "token=", "api_key=", "password=", "secret="] {
        let mut search_from = 0usize;
        while let Some(rel) = out[search_from..].to_ascii_lowercase().find(marker) {
            let start = search_from + rel + marker.len();
            let end = out[start..]
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '&'))
                .map(|i| start + i)
                .unwrap_or(out.len());
            if end > start && &out[start..end] != "[REDACTED]" {
                out.replace_range(start..end, "[REDACTED]");
                search_from = start + "[REDACTED]".len();
            } else {
                search_from = end.max(start + 1);
            }
            if search_from >= out.len() {
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn redacts_common_secret_tokens() {
        let raw = "Authorization: Bearer abc.def.ghi api_key=mysecret sk-proj-1234567890 ghp_abcdef012345";
        let redacted = redact_secrets(raw);
        assert!(!redacted.contains("abc.def.ghi"));
        assert!(!redacted.contains("mysecret"));
        assert!(!redacted.contains("1234567890"));
        assert!(!redacted.contains("abcdef012345"));
        assert!(redacted.contains("[REDACTED]"));
    }

    #[test]
    fn detects_orphan_worktrees_without_touching_tracked() {
        let root = TempDir::new().unwrap();
        let wt_parent = root.path().join(".ade-worktrees");
        let tracked = wt_parent.join("sonnet-task-live");
        let orphan = wt_parent.join("sonnet-task-old");
        fs::create_dir_all(&tracked).unwrap();
        fs::create_dir_all(&orphan).unwrap();
        fs::write(orphan.join("junk.bin"), vec![0u8; 64]).unwrap();

        let mut tracked_set = HashSet::new();
        tracked_set.insert(tracked.canonicalize().unwrap());

        let item = inspect_workspace_storage(
            Uuid::new_v4(),
            "demo".into(),
            root.path(),
            &tracked_set,
            &HashSet::new(),
        );
        assert_eq!(item.tracked_worktrees, 1);
        assert_eq!(item.orphan_worktrees.len(), 1);
        assert!(item.orphan_worktrees[0].contains("sonnet-task-old"));
        assert_eq!(item.worktrees_bytes, 64);
    }

    #[test]
    fn collects_real_host_diagnostics() {
        let dir = TempDir::new().unwrap();
        let diag = collect_host_diagnostics(dir.path(), 2, 1);
        assert_eq!(diag.pid, std::process::id());
        assert!(diag.logical_cpus >= 1);
        assert_eq!(diag.running_turns, 2);
        assert_eq!(diag.active_terminals, 1);
        #[cfg(windows)]
        {
            assert!(diag.memory_total_bytes > 0);
            assert!(diag.process_working_set_bytes > 0);
            assert!(diag.data_disk_total_bytes > 0);
        }
    }
}

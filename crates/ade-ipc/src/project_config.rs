use crate::Preferences;
use ade_core::{ApprovalMode, TaskDir};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;
use uuid::Uuid;

pub(super) const KEY_PREFIX: &str = "workspace_config:";

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(default)]
pub struct WorkspaceConfig {
    pub workspace_id: Uuid,
    pub display_name: Option<String>,
    pub icon: Option<String>,
    pub default_profile_id: Option<Uuid>,
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
    pub default_mode: Option<ApprovalMode>,
    pub default_dir: Option<TaskDir>,
    pub default_base_branch: Option<String>,
    pub worktree_init_script: Option<String>,
    pub editor: Option<String>,
    pub git_identity_name: Option<String>,
    pub git_identity_email: Option<String>,
    pub allowed_mcp_servers: Option<Vec<String>>,
    pub allowed_skills: Option<Vec<String>>,
    pub extra_repos: Vec<String>,
    pub env_keys: Vec<String>,
    /// 仓库自己的默认分支（origin/HEAD → main → master），只读、不入库；不是 Git 仓库时为空。
    pub detected_base_branch: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(default)]
pub struct WorkspaceConfigInput {
    pub display_name: Option<String>,
    pub icon: Option<String>,
    pub default_profile_id: Option<Uuid>,
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
    pub default_mode: Option<ApprovalMode>,
    pub default_dir: Option<TaskDir>,
    pub default_base_branch: Option<String>,
    pub worktree_init_script: Option<String>,
    pub editor: Option<String>,
    pub git_identity_name: Option<String>,
    pub git_identity_email: Option<String>,
    pub allowed_mcp_servers: Option<Vec<String>>,
    pub allowed_skills: Option<Vec<String>>,
    pub extra_repos: Vec<String>,
    pub env_vars: Option<BTreeMap<String, String>>,
    pub remove_env_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct ResolvedWorkspaceDefaults {
    pub profile_id: Option<Uuid>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mode: ApprovalMode,
    pub dir: TaskDir,
    pub base_branch: Option<String>,
    pub editor: String,
    pub source_mode: String,
    pub source_dir: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct StoredWorkspaceConfig {
    pub config: WorkspaceConfig,
    pub env_vars: BTreeMap<String, String>,
}

impl StoredWorkspaceConfig {
    pub(super) fn public_summary(&self, workspace_id: Uuid) -> WorkspaceConfig {
        let mut out = self.config.clone();
        out.workspace_id = workspace_id;
        out.env_keys = self.env_vars.keys().cloned().collect();
        out
    }
}

pub(super) fn settings_key(workspace_id: Uuid) -> String {
    format!("{KEY_PREFIX}{workspace_id}")
}

fn clean_opt(value: Option<String>, max_len: usize, label: &str) -> Result<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    ensure!(
        trimmed.len() <= max_len
            && !trimmed
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t'),
        "{label}格式无效或超出长度限制"
    );
    Ok(Some(trimmed.to_owned()))
}

fn clean_single_line(value: Option<String>, max_len: usize, label: &str) -> Result<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    ensure!(
        trimmed.len() <= max_len && !trimmed.chars().any(char::is_control),
        "{label}不能包含控制字符或超出长度限制"
    );
    Ok(Some(trimmed.to_owned()))
}

fn clean_list(items: Option<Vec<String>>) -> Result<Option<Vec<String>>> {
    let Some(list) = items else {
        return Ok(None);
    };
    let mut out = Vec::new();
    for item in list {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        ensure!(
            trimmed.len() <= 160 && !trimmed.chars().any(char::is_control),
            "配置列表项无效"
        );
        if !out.contains(&trimmed.to_owned()) {
            out.push(trimmed.to_owned());
        }
    }
    Ok(Some(out))
}

pub(super) fn apply_input(
    workspace_id: Uuid,
    existing: Option<StoredWorkspaceConfig>,
    input: WorkspaceConfigInput,
) -> Result<StoredWorkspaceConfig> {
    let mut stored = existing.unwrap_or_default();
    let base_branch = clean_single_line(input.default_base_branch, 200, "默认基准分支")?;
    if let Some(ref b) = base_branch {
        ensure!(
            !b.starts_with('-') && !b.contains("..") && !b.contains(char::is_whitespace),
            "默认基准分支名称不合法"
        );
    }
    let effort = clean_single_line(input.default_effort, 32, "默认推理力度")?;
    if let Some(ref e) = effort {
        ensure!(
            matches!(
                e.as_str(),
                "none"
                    | "minimal"
                    | "low"
                    | "medium"
                    | "high"
                    | "xhigh"
                    | "max"
                    | "ultra"
                    | "persistent"
            ),
            "默认推理力度值无效"
        );
    }
    let mut extra_repos = Vec::new();
    for repo in input.extra_repos {
        let trimmed = repo.trim();
        if trimmed.is_empty() {
            continue;
        }
        ensure!(
            trimmed.len() <= 512 && !trimmed.chars().any(char::is_control),
            "关联仓库路径无效"
        );
        if !extra_repos.contains(&trimmed.to_owned()) {
            extra_repos.push(trimmed.to_owned());
        }
    }
    for key in input.remove_env_keys {
        stored.env_vars.remove(key.trim());
    }
    if let Some(vars) = input.env_vars {
        for (k, v) in vars {
            let key = k.trim();
            ensure!(
                !key.is_empty()
                    && key.len() <= 128
                    && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                "环境变量名称无效: {key}"
            );
            ensure!(
                v.len() <= 8192 && !v.contains('\0'),
                "环境变量值无效: {key}"
            );
            stored.env_vars.insert(key.to_owned(), v);
        }
    }

    stored.config = WorkspaceConfig {
        workspace_id,
        display_name: clean_single_line(input.display_name, 120, "项目显示名称")?,
        icon: clean_single_line(input.icon, 32, "项目图标")?,
        default_profile_id: input.default_profile_id,
        default_model: clean_single_line(input.default_model, 160, "默认模型")?,
        default_effort: effort,
        default_mode: input.default_mode,
        default_dir: input.default_dir,
        default_base_branch: base_branch,
        worktree_init_script: clean_opt(input.worktree_init_script, 4096, "工作树初始化脚本")?,
        editor: clean_single_line(input.editor, 160, "默认编辑器")?,
        git_identity_name: clean_single_line(input.git_identity_name, 120, "Git 用户名")?,
        git_identity_email: clean_single_line(input.git_identity_email, 200, "Git 邮箱")?,
        allowed_mcp_servers: clean_list(input.allowed_mcp_servers)?,
        allowed_skills: clean_list(input.allowed_skills)?,
        extra_repos,
        env_keys: stored.env_vars.keys().cloned().collect(),
        detected_base_branch: None,
    };
    Ok(stored)
}

pub(super) fn resolve_defaults(
    prefs: &Preferences,
    project: Option<&WorkspaceConfig>,
    task_profile: Option<Uuid>,
    task_model: Option<String>,
    task_effort: Option<String>,
    task_mode: Option<ApprovalMode>,
    task_dir: Option<TaskDir>,
) -> ResolvedWorkspaceDefaults {
    let app_dir = if prefs.worktree {
        TaskDir::Tree
    } else {
        TaskDir::Current
    };
    let (mode, source_mode) = if let Some(m) = task_mode {
        (m, "session")
    } else if let Some(m) = project.and_then(|p| p.default_mode) {
        (m, "project")
    } else {
        (prefs.default_mode, "app")
    };
    let (dir, source_dir) = if let Some(d) = task_dir {
        (d, "session")
    } else if let Some(d) = project.and_then(|p| p.default_dir) {
        (d, "project")
    } else {
        (app_dir, "app")
    };
    ResolvedWorkspaceDefaults {
        profile_id: task_profile.or_else(|| project.and_then(|p| p.default_profile_id)),
        model: task_model.or_else(|| project.and_then(|p| p.default_model.clone())),
        effort: task_effort.or_else(|| project.and_then(|p| p.default_effort.clone())),
        mode,
        dir,
        base_branch: project.and_then(|p| p.default_base_branch.clone()),
        editor: project
            .and_then(|p| p.editor.clone())
            .unwrap_or_else(|| prefs.editor.clone()),
        source_mode: source_mode.into(),
        source_dir: source_dir.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_env_values_and_validates_fields() {
        let ws_id = Uuid::new_v4();
        let mut env = BTreeMap::new();
        env.insert("OPENAI_API_KEY".into(), "sk-secret-123".into());
        let stored = apply_input(
            ws_id,
            None,
            WorkspaceConfigInput {
                display_name: Some("  Sonnet App  ".into()),
                default_base_branch: Some("main".into()),
                default_effort: Some("high".into()),
                default_mode: Some(ApprovalMode::Ask),
                default_dir: Some(TaskDir::Current),
                env_vars: Some(env),
                ..Default::default()
            },
        )
        .unwrap();
        let summary = stored.public_summary(ws_id);
        assert_eq!(summary.display_name.as_deref(), Some("Sonnet App"));
        assert_eq!(summary.env_keys, vec!["OPENAI_API_KEY"]);
        assert!(!serde_json::to_string(&summary)
            .unwrap()
            .contains("sk-secret-123"));

        // Invalid env key rejected
        let mut bad_env = BTreeMap::new();
        bad_env.insert("BAD-KEY".into(), "v".into());
        assert!(apply_input(
            ws_id,
            Some(stored.clone()),
            WorkspaceConfigInput {
                env_vars: Some(bad_env),
                ..Default::default()
            },
        )
        .is_err());

        // Merge keeps existing secret key and remove_env_keys deletes only the requested key
        let mut extra_env = BTreeMap::new();
        extra_env.insert("SECOND_KEY".into(), "val-2".into());
        let merged = apply_input(
            ws_id,
            Some(stored),
            WorkspaceConfigInput {
                env_vars: Some(extra_env),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            merged.public_summary(ws_id).env_keys,
            vec!["OPENAI_API_KEY", "SECOND_KEY"]
        );
        let removed = apply_input(
            ws_id,
            Some(merged),
            WorkspaceConfigInput {
                remove_env_keys: vec!["OPENAI_API_KEY".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(removed.public_summary(ws_id).env_keys, vec!["SECOND_KEY"]);

        // Invalid base branch rejected
        assert!(apply_input(
            ws_id,
            None,
            WorkspaceConfigInput {
                default_base_branch: Some("--exec".into()),
                ..Default::default()
            },
        )
        .is_err());
    }

    #[test]
    fn resolves_precedence_app_then_project_then_session() {
        let prefs = Preferences {
            default_mode: ApprovalMode::Auto,
            worktree: true,
            editor: "VS Code".into(),
            ..Preferences::default()
        };
        let pid = Uuid::new_v4();
        let project = WorkspaceConfig {
            default_profile_id: Some(pid),
            default_model: Some("gpt-5".into()),
            default_effort: Some("medium".into()),
            default_mode: Some(ApprovalMode::Plan),
            default_dir: Some(TaskDir::Current),
            default_base_branch: Some("develop".into()),
            editor: Some("Cursor".into()),
            ..Default::default()
        };

        let app_only = resolve_defaults(&prefs, None, None, None, None, None, None);
        assert_eq!(app_only.mode, ApprovalMode::Auto);
        assert_eq!(app_only.dir, TaskDir::Tree);
        assert_eq!(app_only.source_mode, "app");

        let from_project = resolve_defaults(&prefs, Some(&project), None, None, None, None, None);
        assert_eq!(from_project.profile_id, Some(pid));
        assert_eq!(from_project.model.as_deref(), Some("gpt-5"));
        assert_eq!(from_project.mode, ApprovalMode::Plan);
        assert_eq!(from_project.dir, TaskDir::Current);
        assert_eq!(from_project.editor, "Cursor");
        assert_eq!(from_project.source_mode, "project");
        assert_eq!(from_project.source_dir, "project");

        let from_session = resolve_defaults(
            &prefs,
            Some(&project),
            None,
            Some("custom-model".into()),
            Some("high".into()),
            Some(ApprovalMode::Ask),
            Some(TaskDir::Tree),
        );
        assert_eq!(from_session.profile_id, Some(pid));
        assert_eq!(from_session.model.as_deref(), Some("custom-model"));
        assert_eq!(from_session.effort.as_deref(), Some("high"));
        assert_eq!(from_session.mode, ApprovalMode::Ask);
        assert_eq!(from_session.dir, TaskDir::Tree);
        assert_eq!(from_session.source_mode, "session");
        assert_eq!(from_session.source_dir, "session");
    }
}

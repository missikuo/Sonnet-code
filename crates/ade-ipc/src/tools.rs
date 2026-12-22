use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::Path};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct McpServerInfo {
    pub name: String,
    pub source: String,
    pub transport: String,
    pub enabled: bool,
    pub env_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub source: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct SlashCommandInfo {
    pub name: String,
    pub kind: String,
    pub source: String,
    pub description: String,
}

fn parse_skill_frontmatter(raw: &str, fallback_name: &str) -> (String, String) {
    let mut name = fallback_name.to_owned();
    let mut desc = String::new();
    let Some(rest) = raw
        .strip_prefix("---")
        .map(|s| s.trim_start_matches(['\r', '\n']))
    else {
        return (name, desc);
    };
    let Some((front, _)) = rest.split_once("\n---") else {
        return (name, desc);
    };
    for line in front.lines() {
        let line = line.trim();
        if let Some(val) = line.strip_prefix("name:") {
            let v = val.trim().trim_matches(['"', '\'']);
            if !v.is_empty() {
                name = v.to_owned();
            }
        } else if let Some(val) = line.strip_prefix("description:") {
            let v = val.trim().trim_matches(['"', '\'']);
            if !v.is_empty() && v != ">" && v != "|" {
                desc = v.to_owned();
            }
        }
    }
    (name, desc)
}

fn scan_skills_dir(dir: &Path, source: &str, out: &mut Vec<SkillInfo>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let skill_file = entry.path().join("SKILL.md");
        if !skill_file.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&skill_file) else {
            continue;
        };
        let fallback = entry.file_name().to_string_lossy().into_owned();
        let (name, description) = parse_skill_frontmatter(&raw, &fallback);
        if out.iter().any(|s| s.name == name) {
            continue;
        }
        out.push(SkillInfo {
            name,
            description,
            source: source.to_owned(),
            path: skill_file.display().to_string(),
        });
    }
}

fn parse_codex_mcp_toml(raw: &str, source: &str) -> Vec<McpServerInfo> {
    let mut servers: Vec<McpServerInfo> = Vec::new();
    let mut current: Option<(String, bool)> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            let section = &trimmed[1..trimmed.len() - 1];
            if let Some(rest) = section.strip_prefix("mcp_servers.") {
                let (name, is_env) = if let Some(base) = rest.strip_suffix(".env") {
                    (base, true)
                } else {
                    (rest, false)
                };
                let name = name.trim_matches('"');
                if !name.is_empty() && !name.contains('.') {
                    if !servers.iter().any(|s| s.name == name) {
                        servers.push(McpServerInfo {
                            name: name.to_owned(),
                            source: source.to_owned(),
                            transport: "stdio".into(),
                            enabled: true,
                            env_keys: Vec::new(),
                        });
                    }
                    current = Some((name.to_owned(), is_env));
                    continue;
                }
            }
            current = None;
            continue;
        }
        let Some((ref name, is_env)) = current else {
            continue;
        };
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();
        if let Some(srv) = servers.iter_mut().find(|s| &s.name == name) {
            if is_env {
                if !key.is_empty() && !srv.env_keys.contains(&key.to_owned()) {
                    srv.env_keys.push(key.to_owned());
                }
            } else if key == "url" {
                srv.transport = "http".into();
            } else if key == "enabled" {
                srv.enabled = val != "false";
            }
        }
    }
    servers
}

fn parse_mcp_json(raw: &str, source: &str) -> Vec<McpServerInfo> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(obj) = val["mcpServers"].as_object() else {
        return Vec::new();
    };
    obj.iter()
        .map(|(name, cfg)| {
            let transport = if cfg["url"].is_string() {
                "http"
            } else {
                "stdio"
            };
            let env_keys = cfg["env"]
                .as_object()
                .map(|m| m.keys().cloned().collect())
                .unwrap_or_default();
            McpServerInfo {
                name: name.clone(),
                source: source.to_owned(),
                transport: transport.into(),
                enabled: cfg["disabled"] != true,
                env_keys,
            }
        })
        .collect()
}

pub(super) fn discover_mcp_servers(workspace_root: &Path) -> Vec<McpServerInfo> {
    let mut out = Vec::new();
    if let Ok(raw) = fs::read_to_string(workspace_root.join(".mcp.json")) {
        out.extend(parse_mcp_json(&raw, "workspace .mcp.json"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from) {
        if let Ok(raw) = fs::read_to_string(home.join(".codex/config.toml")) {
            out.extend(parse_codex_mcp_toml(&raw, "codex config.toml"));
        }
        if let Ok(raw) = fs::read_to_string(home.join(".pi/agent/mcp.json")) {
            out.extend(parse_mcp_json(&raw, "pi mcp.json"));
        }
    }
    out
}

pub(super) fn discover_skills(workspace_root: &Path) -> Vec<SkillInfo> {
    let mut out = Vec::new();
    scan_skills_dir(
        &workspace_root.join(".agents/skills"),
        "workspace",
        &mut out,
    );
    if let Some(home) = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from) {
        scan_skills_dir(&home.join(".gemini/config/skills"), "antigravity", &mut out);
        scan_skills_dir(&home.join(".codex/skills"), "codex", &mut out);
        scan_skills_dir(&home.join(".pi/agent/skills"), "pi", &mut out);
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub(super) fn discover_slash_commands(workspace_root: &Path) -> Vec<SlashCommandInfo> {
    let mut out = vec![
        SlashCommandInfo {
            name: "/compact".into(),
            kind: "builtin".into(),
            source: "Sonnet".into(),
            description: "压缩当前会话上下文".into(),
        },
        SlashCommandInfo {
            name: "/review".into(),
            kind: "builtin".into(),
            source: "Sonnet".into(),
            description: "打开代码审阅视图".into(),
        },
        SlashCommandInfo {
            name: "/plan".into(),
            kind: "builtin".into(),
            source: "Sonnet".into(),
            description: "切换到计划模式".into(),
        },
    ];
    for skill in discover_skills(workspace_root) {
        out.push(SlashCommandInfo {
            name: format!("/{}", skill.name),
            kind: "skill".into(),
            source: skill.source,
            description: skill.description,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parses_mcp_without_leaking_secrets_and_parses_skill_frontmatter() {
        let toml = r#"
[mcp_servers.demo]
command = "npx"
enabled = true

[mcp_servers.demo.env]
API_TOKEN = "super-secret-value"

[mcp_servers.remote]
url = "https://example.com/mcp"
enabled = false
"#;
        let servers = parse_codex_mcp_toml(toml, "codex");
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].env_keys, vec!["API_TOKEN"]);
        assert!(!format!("{servers:?}").contains("super-secret-value"));
        assert_eq!(servers[1].transport, "http");
        assert!(!servers[1].enabled);

        let dir = TempDir::new().unwrap();
        let skill_dir = dir.path().join(".agents/skills/demo-skill");
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: demo-skill\ndescription: Run demo check\n---\n# Body",
        )
        .unwrap();
        let cmds = discover_slash_commands(dir.path());
        assert!(cmds
            .iter()
            .any(|c| c.name == "/compact" && c.kind == "builtin"));
        assert!(cmds
            .iter()
            .any(|c| c.name == "/demo-skill" && c.kind == "skill"));
    }
}

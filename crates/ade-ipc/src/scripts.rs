use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::Path};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct ProjectScriptInfo {
    pub id: String,
    pub label: String,
    pub command: String,
    pub source: String,
}

fn push_unique(
    out: &mut Vec<ProjectScriptInfo>,
    id: &str,
    label: &str,
    command: &str,
    source: &str,
) {
    if out.len() >= 12 || out.iter().any(|item| item.command == command) {
        return;
    }
    out.push(ProjectScriptInfo {
        id: id.to_owned(),
        label: label.to_owned(),
        command: command.to_owned(),
        source: source.to_owned(),
    });
}

fn detect_node_pm(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").is_file() {
        "pnpm"
    } else if root.join("yarn.lock").is_file() {
        "yarn"
    } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        "bun"
    } else {
        "npm"
    }
}

pub(super) fn detect_scripts(root: &Path) -> Vec<ProjectScriptInfo> {
    let mut out = Vec::new();

    if let Ok(raw) = fs::read_to_string(root.join("package.json")) {
        if let Ok(pkg) = serde_json::from_str::<Value>(&raw) {
            let pm = detect_node_pm(root);
            if let Some(scripts) = pkg["scripts"].as_object() {
                for key in ["dev", "test", "build", "lint", "typecheck", "start"] {
                    if scripts.contains_key(key) {
                        let cmd = if pm == "npm" && !matches!(key, "test" | "start") {
                            format!("npm run {key}")
                        } else {
                            format!("{pm} {key}")
                        };
                        push_unique(&mut out, &format!("node:{key}"), key, &cmd, "package.json");
                    }
                }
            }
        }
    }

    if root.join("Cargo.toml").is_file() {
        push_unique(
            &mut out,
            "rust:check",
            "cargo check",
            "cargo check",
            "Cargo.toml",
        );
        push_unique(
            &mut out,
            "rust:test",
            "cargo test",
            "cargo test",
            "Cargo.toml",
        );
        push_unique(
            &mut out,
            "rust:build",
            "cargo build",
            "cargo build",
            "Cargo.toml",
        );
        if root.join("src/main.rs").is_file() {
            push_unique(&mut out, "rust:run", "cargo run", "cargo run", "Cargo.toml");
        }
    }

    if root.join("go.mod").is_file() {
        push_unique(&mut out, "go:test", "go test", "go test ./...", "go.mod");
        push_unique(&mut out, "go:build", "go build", "go build ./...", "go.mod");
    }

    if root.join("pyproject.toml").is_file() {
        if root.join("tests").is_dir() {
            push_unique(&mut out, "py:test", "pytest", "pytest", "pyproject.toml");
        }
        push_unique(
            &mut out,
            "py:build",
            "python build",
            "python -m build",
            "pyproject.toml",
        );
    }

    if let Ok(entries) = fs::read_dir(root) {
        let has_dotnet = entries.filter_map(|e| e.ok()).any(|e| {
            let name = e.file_name().to_string_lossy().to_ascii_lowercase();
            name.ends_with(".sln") || name.ends_with(".csproj")
        });
        if has_dotnet {
            push_unique(
                &mut out,
                "dotnet:build",
                "dotnet build",
                "dotnet build",
                ".NET",
            );
            push_unique(
                &mut out,
                "dotnet:test",
                "dotnet test",
                "dotnet test",
                ".NET",
            );
        }
    }

    if let Ok(raw) = fs::read_to_string(root.join("Makefile")) {
        for line in raw.lines() {
            if out.len() >= 12 {
                break;
            }
            if line.starts_with([' ', '\t', '#', '.']) || !line.contains(':') {
                continue;
            }
            let target = line.split(':').next().unwrap_or("").trim();
            if !target.is_empty()
                && target
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            {
                push_unique(
                    &mut out,
                    &format!("make:{target}"),
                    target,
                    &format!("make {target}"),
                    "Makefile",
                );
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
    fn detects_polyglot_project_scripts() {
        let dir = TempDir::new().unwrap();
        fs::write(
            dir.path().join("package.json"),
            r#"{"scripts":{"dev":"vite","test":"vitest","build":"vite build","typecheck":"tsc"}}"#,
        )
        .unwrap();
        fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        fs::write(dir.path().join("Cargo.toml"), "[package]\nname=\"demo\"\n").unwrap();
        fs::write(dir.path().join("go.mod"), "module example.com/demo\n").unwrap();
        fs::write(dir.path().join("Makefile"), "fmt:\n\techo fmt\n").unwrap();

        let scripts = detect_scripts(dir.path());
        let cmds: Vec<_> = scripts.iter().map(|s| s.command.as_str()).collect();
        assert!(cmds.contains(&"pnpm dev"));
        assert!(cmds.contains(&"pnpm typecheck"));
        assert!(cmds.contains(&"cargo test"));
        assert!(cmds.contains(&"go test ./..."));
        assert!(cmds.contains(&"make fmt"));
    }
}

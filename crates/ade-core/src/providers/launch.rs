use super::{Mode, ProviderKind, SessionConfig};
use anyhow::{ensure, Result};
use std::{collections::BTreeMap, env, ffi::OsString, fs::File, io::Read, path::PathBuf};

#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub exe: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: BTreeMap<OsString, OsString>,
    pub remove_env: Vec<OsString>,
}

/// Pi 的配置目录，规则与 pi 自身一致：`PI_CODING_AGENT_DIR`（支持 `~` 开头），否则为 `~/.pi/agent`。
pub fn pi_agent_dir() -> Option<PathBuf> {
    let home = env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    resolve_pi_agent_dir(env::var_os("PI_CODING_AGENT_DIR"), home)
}

pub fn resolve_pi_agent_dir(
    configured: Option<OsString>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    match configured.filter(|v| !v.is_empty()) {
        Some(raw) => {
            let text = raw.to_string_lossy();
            let expanded = if text == "~" {
                home?
            } else if let Some(rest) = text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\"))
            {
                home?.join(rest)
            } else {
                PathBuf::from(raw)
            };
            expanded.is_absolute().then_some(expanded)
        }
        None => Some(home?.join(".pi").join("agent")),
    }
}

pub fn agy_data_dir(home: &std::path::Path) -> &'static str {
    if home.join("antigravity-acp").exists() {
        "antigravity-acp"
    } else {
        "antigravity-cli"
    }
}

pub fn pi_cli_script() -> Option<PathBuf> {
    let appdata = env::var_os("APPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())?;
    let script =
        appdata.join("npm/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
    script
        .is_file()
        .then_some(script)
        .filter(|p| !p.symlink_metadata().is_ok_and(|m| m.is_symlink()))
}

impl ProviderKind {
    fn valid_exe(exe: &std::path::Path) -> bool {
        if exe.symlink_metadata().is_ok_and(|m| m.is_symlink()) {
            return false;
        }
        let mut header = [0; 2];
        File::open(exe)
            .and_then(|mut f| f.read_exact(&mut header))
            .is_ok()
            && &header == b"MZ"
    }

    pub fn executable(self) -> Result<PathBuf> {
        if self == Self::Pi {
            if let Some(script) = pi_cli_script() {
                if let Some(path_var) = env::var_os("PATH") {
                    for dir in env::split_paths(&path_var) {
                        let node = dir.join("node.exe");
                        if node.is_file() && Self::valid_exe(&node) {
                            return Ok(node);
                        }
                    }
                }
                for fallback in [
                    PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
                    script
                        .parent()
                        .and_then(|p| p.parent())
                        .unwrap_or(&script)
                        .join("node.exe"),
                ] {
                    if fallback.is_file() && Self::valid_exe(&fallback) {
                        return Ok(fallback);
                    }
                }
            }
            if let Some(path_var) = env::var_os("PATH") {
                for dir in env::split_paths(&path_var) {
                    let candidate = dir.join("pi.exe");
                    if candidate.is_file() && Self::valid_exe(&candidate) {
                        return Ok(candidate);
                    }
                }
            }
            anyhow::bail!("找不到 Pi 原生程序（已检查 npm 全局包与 PATH）");
        }
        let (base, path, bin_name) = match self {
            Self::Codex => (
                "APPDATA",
                "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
                "codex.exe",
            ),
            Self::Antigravity => ("LOCALAPPDATA", "agy/bin/agy.exe", "agy.exe"),
            Self::Pi => unreachable!(),
        };
        if let Some(base_dir) = env::var_os(base)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            let exe = base_dir.join(path);
            if Self::valid_exe(&exe) {
                return Ok(exe);
            }
        }
        if let Some(path_var) = env::var_os("PATH") {
            for dir in env::split_paths(&path_var) {
                let candidate = dir.join(bin_name);
                if candidate.is_file() && Self::valid_exe(&candidate) {
                    return Ok(candidate);
                }
            }
        }
        anyhow::bail!("找不到 {self:?} 原生程序（已检查默认路径与 PATH）")
    }
}

impl SessionConfig {
    pub(super) fn validate(&self) -> Result<()> {
        for dir in [&self.cwd, &self.isolated_home] {
            ensure!(
                dir.is_absolute() && dir.is_dir() && dir.to_str().is_some(),
                "工作目录与账号目录必须是有效的绝对路径"
            );
        }
        let cwd = self.cwd.canonicalize()?;
        let home = self.isolated_home.canonicalize()?;
        ensure!(
            !cwd.starts_with(&home) && !home.starts_with(&cwd),
            "账号目录与工作目录不能重叠"
        );
        if let Some(user) = env::var_os("USERPROFILE") {
            let user = PathBuf::from(user);
            for dir in [".codex", ".pi", ".gemini"] {
                ensure!(
                    !self
                        .isolated_home
                        .as_os_str()
                        .eq_ignore_ascii_case(user.join(dir).as_os_str()),
                    "禁止使用默认账号目录"
                );
            }
        }
        ensure!(
            !self.model.trim().is_empty()
                && !self.model.starts_with('-')
                && !self.model.contains(char::is_control),
            "模型标识无效"
        );
        ensure!(
            !self.system_config || self.provider == ProviderKind::Pi,
            "只有 Pi 可以直接使用本机配置"
        );
        if let Some(effort) = &self.effort {
            ensure!(
                matches!(
                    effort.as_str(),
                    "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
                ) || (self.provider == ProviderKind::Codex
                    && matches!(effort.as_str(), "ultra" | "persistent")),
                "推理力度参数无效"
            );
        }
        if let Some(id) = &self.native_session_id {
            ensure!(
                !id.is_empty()
                    && !id.starts_with('-')
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
                "原生会话标识无效"
            );
        }
        ensure!(
            self.provider == ProviderKind::Codex || self.mode != Mode::ReadOnly,
            "此通道无法保证只读隔离"
        );
        Ok(())
    }

    pub fn launch_spec(&self) -> Result<LaunchSpec> {
        self.validate()?;
        Ok(self.spec_for(self.provider.executable()?))
    }

    pub(super) fn spec_for(&self, exe: PathBuf) -> LaunchSpec {
        let mut env: BTreeMap<OsString, OsString> = BTreeMap::new();
        let home = self.isolated_home.as_os_str();
        let shared = self.system_config && self.provider == ProviderKind::Pi;
        if !shared {
            for key in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"] {
                env.insert(key.into(), home.into());
            }
        }
        let mut owned_args: Vec<OsString> = Vec::new();
        match self.provider {
            ProviderKind::Codex => {
                env.insert("CODEX_HOME".into(), home.into());
                for arg in [
                    "app-server",
                    "--stdio",
                    "-c",
                    "cli_auth_credentials_store=\"file\"",
                    "-c",
                    "windows.sandbox=\"unelevated\"",
                ] {
                    owned_args.push(arg.into());
                }
            }
            ProviderKind::Antigravity => {
                env.insert("GEMINI_HOME".into(), home.into());
                env.insert("AGY_CLI_FORCE_FILE_TOKEN_STORAGE".into(), "1".into());
                env.insert("AGY_ACP_FORCE_FILE_STORAGE".into(), "1".into());
                env.insert("AGY_UNIFIED_LOGIN".into(), "false".into());
                env.insert("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into());
                for arg in [
                    "acp",
                    "--gemini-dir",
                    home.to_str().expect("validated home"),
                    "--app-data-dir",
                    agy_data_dir(&self.isolated_home),
                    "--disable-telemetry",
                ] {
                    owned_args.push(arg.into());
                }
            }
            ProviderKind::Pi => {
                let sessions_dir = self.isolated_home.join("sessions");
                env.insert("PI_CODING_AGENT_DIR".into(), home.into());
                env.insert(
                    "PI_CODING_AGENT_SESSION_DIR".into(),
                    sessions_dir.clone().into(),
                );
                if exe
                    .file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("node.exe"))
                {
                    if let Some(script) = pi_cli_script() {
                        owned_args.push(script.into());
                    }
                }
                owned_args.extend([
                    "--mode".into(),
                    "rpc".into(),
                    "--session-dir".into(),
                    sessions_dir.into(),
                    "--no-themes".into(),
                    "--no-prompt-templates".into(),
                ]);
                let (provider, model_id) = super::Protocol::pi_split_model(&self.model);
                if let Some(provider) = provider {
                    owned_args.extend(["--provider".into(), provider.into()]);
                }
                owned_args.extend(["--model".into(), model_id.into()]);
                if let Some(effort) = &self.effort {
                    owned_args.extend(["--thinking".into(), effort.into()]);
                }
                if let Some(id) = &self.native_session_id {
                    owned_args.extend(["--session-id".into(), id.into()]);
                }
            }
        }
        // 本机 Pi 配置与终端里直接运行 `pi` 一致：保留用户环境（含提供方 API Key）。
        let remove_env = env::vars_os()
            .map(|(k, _)| k)
            .filter(|_| !shared)
            .filter(|k| {
                !env.keys().any(|key| key.eq_ignore_ascii_case(k))
                    && !matches!(
                        k.to_string_lossy().to_ascii_uppercase().as_str(),
                        "SYSTEMROOT"
                            | "SYSTEMDRIVE"
                            | "WINDIR"
                            | "TEMP"
                            | "TMP"
                            | "PATH"
                            | "PATHEXT"
                            | "COMSPEC"
                            | "PROGRAMFILES"
                            | "PROGRAMFILES(X86)"
                            | "PROGRAMW6432"
                            | "PROGRAMDATA"
                            | "ALLUSERSPROFILE"
                            | "COMMONPROGRAMFILES"
                            | "COMMONPROGRAMFILES(X86)"
                            | "COMMONPROGRAMW6432"
                            | "PUBLIC"
                            | "PROCESSOR_ARCHITECTURE"
                            | "NUMBER_OF_PROCESSORS"
                            | "OS"
                            | "USERNAME"
                            | "COMPUTERNAME"
                            | "USERDOMAIN"
                            | "USERDOMAIN_ROAMINGPROFILE"
                            | "HOMEDRIVE"
                            | "HOMEPATH"
                            | "HTTP_PROXY"
                            | "HTTPS_PROXY"
                            | "ALL_PROXY"
                            | "NO_PROXY"
                            | "SSL_CERT_FILE"
                            | "SSL_CERT_DIR"
                            | "NODE_EXTRA_CA_CERTS"
                            | "REQUESTS_CA_BUNDLE"
                            | "CURL_CA_BUNDLE"
                            | "CARGO_HOME"
                            | "RUSTUP_HOME"
                            | "PNPM_HOME"
                            | "NPM_CONFIG_REGISTRY"
                            | "GOPATH"
                            | "VIRTUAL_ENV"
                            | "CONDA_PREFIX"
                            | "UV_CACHE_DIR"
                    )
            })
            .collect();
        LaunchSpec {
            exe,
            args: owned_args,
            cwd: self.cwd.clone(),
            env,
            remove_env,
        }
    }
}

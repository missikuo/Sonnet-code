use super::*;
use serde_json::json;
use tauri::State;
use tauri_plugin_opener::OpenerExt;
use tokio::{io::AsyncReadExt, time::timeout};

const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum AccountState {
    MissingCli,
    SignedOut,
    Connected,
    Expired,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct ModelCapability {
    default_effort: Option<String>,
    input_types: Vec<String>,
    service_tiers: Vec<String>,
    context_window: Option<u64>,
    id: String,
    label: String,
    efforts: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountStatus {
    state: AccountState,
    version: Option<String>,
    identity: Option<String>,
    models: Option<Vec<ModelCapability>>,
    message: Option<&'static str>,
}

impl AccountStatus {
    fn new(state: AccountState) -> Self {
        Self {
            state,
            version: None,
            identity: None,
            models: None,
            message: None,
        }
    }
}

#[derive(Default)]
pub(super) struct Accounts {
    active: HashMap<Uuid, AccountOperation>,
}

enum AccountOperation {
    Login(Login),
    Logout,
}

struct Login {
    process: Cancellation,
    authorization_url: Option<String>,
    opened: bool,
    submit: mpsc::Sender<String>,
    cancelled: bool,
}

/// 登录过程中捕获到的授权地址，以及它是否已在系统浏览器中打开。
#[derive(Debug, Clone, Serialize)]
pub struct LoginPrompt {
    url: String,
    opened: bool,
    needs_code: bool,
}

/// 只接受提供方自己的授权页：https、无端口与用户信息、主机名精确匹配。
fn login_url(provider: Provider, line: &str) -> Option<String> {
    let hosts: &[&str] = match provider {
        Provider::Codex => &["auth.openai.com"],
        Provider::Antigravity => &["accounts.google.com"],
        Provider::Pi => return None,
    };
    let start = line.find("https://")?;
    let url = line[start..].split_whitespace().next()?;
    if url.len() > 8192 || url.contains(char::is_control) {
        return None;
    }
    let rest = &url["https://".len()..];
    let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    hosts
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
        .then(|| url.to_owned())
}

/// Codex CLI 打印授权地址的同时会自己打开浏览器；Antigravity 在 `--login` 模式下只打印地址。
fn cli_opens_browser(provider: Provider) -> bool {
    provider == Provider::Codex
}

#[derive(Debug, Clone, Serialize)]
pub struct PiCredential {
    provider: String,
    kind: &'static str,
}

/// 本机 Pi 配置的概况，只含提供方名称与凭据类型，不含任何密钥。
#[derive(Debug, Clone, Serialize)]
pub struct PiLocalConfig {
    agent_dir: Option<PathBuf>,
    from_env: bool,
    exists: bool,
    cli_installed: bool,
    credentials: Vec<PiCredential>,
    custom_providers: Vec<String>,
    env_keys: Vec<String>,
    default_model: Option<String>,
    profile_id: Option<Uuid>,
}

const PI_ENV_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "DEEPSEEK_API_KEY",
    "GROQ_API_KEY",
    "XAI_API_KEY",
    "MISTRAL_API_KEY",
];

fn read_json(path: &Path) -> Option<Value> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

fn pi_provider_name(name: &str) -> Option<String> {
    let name = name.trim();
    (!name.is_empty() && name.len() <= 100 && !name.contains(char::is_control))
        .then(|| name.to_owned())
}

/// 读取 Pi 配置目录：auth.json 的提供方与凭据类型、models.json 的自定义提供方、settings.json 的默认模型。
fn read_pi_config(dir: &Path) -> (Vec<PiCredential>, Vec<String>, Option<String>) {
    let mut credentials: Vec<PiCredential> = read_json(&dir.join("auth.json"))
        .as_ref()
        .and_then(Value::as_object)
        .map(|auth| {
            auth.iter()
                .filter_map(|(name, entry)| {
                    Some(PiCredential {
                        provider: pi_provider_name(name)?,
                        kind: match entry["type"].as_str() {
                            Some("oauth") => "oauth",
                            Some("api_key") => "api_key",
                            _ => "other",
                        },
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    credentials.sort_by(|a, b| a.provider.cmp(&b.provider));
    let mut custom: Vec<String> = read_json(&dir.join("models.json"))
        .and_then(|models| {
            models["providers"]
                .as_object()
                .map(|p| p.keys().filter_map(|k| pi_provider_name(k)).collect())
        })
        .unwrap_or_default();
    custom.sort();
    let settings = read_json(&dir.join("settings.json")).unwrap_or(Value::Null);
    let default_model = match (
        settings["defaultProvider"]
            .as_str()
            .and_then(pi_provider_name),
        settings["defaultModel"].as_str().and_then(pi_provider_name),
    ) {
        (Some(provider), Some(model)) => Some(format!("{provider}/{model}")),
        (None, Some(model)) => Some(model),
        _ => None,
    };
    (credentials, custom, default_model)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| strip_verbatim(p.canonicalize().unwrap_or_else(|_| p.to_path_buf()));
    canon(a)
        .as_os_str()
        .eq_ignore_ascii_case(canon(b).as_os_str())
}

fn pi_login_hint(profile: &ProviderProfile) -> String {
    if matches!(profile.auth_strategy, AuthStrategy::SystemConfig) {
        "Pi 没有单独的登录命令：在终端运行 `pi`，输入 `/login` 完成登录后回到这里点「重新检测」"
            .into()
    } else {
        format!(
            "Pi 没有单独的登录命令：在终端设置 PI_CODING_AGENT_DIR={} 后运行 `pi` 并输入 `/login`；也可以改用「使用本机 Pi 配置」",
            profile.isolated_home.display()
        )
    }
}

fn command_spec(launch: ade_core::providers::LaunchSpec) -> CommandSpec {
    CommandSpec {
        program: launch.exe,
        cwd: launch.cwd,
        args: launch.args,
        env: launch.env,
        remove_env: launch.remove_env,
    }
}

async fn capture(spec: &CommandSpec) -> Result<(u32, Vec<u8>)> {
    let Cli {
        mut session,
        stdout,
        mut stderr,
        ..
    } = Cli::spawn(spec)?;
    let (code, output, _) = timeout(PROBE_TIMEOUT, async {
        let mut output = Vec::new();
        let read = async {
            stdout.take(1024 * 1024).read_to_end(&mut output).await?;
            Ok::<_, std::io::Error>(output)
        };
        let discard = async {
            tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await?;
            Ok::<_, anyhow::Error>(())
        };
        tokio::try_join!(session.wait(), async { Ok(read.await?) }, discard)
    })
    .await
    .context("CLI 检测超时")??;
    Ok((code, output))
}

async fn response(
    lines: &mut tokio::io::Lines<BufReader<tokio::fs::File>>,
    matches: impl Fn(&Value) -> bool,
) -> Result<Value> {
    while let Some(line) = lines.next_line().await? {
        if let Ok(message) = serde_json::from_str::<Value>(&line) {
            if matches(&message) {
                return Ok(message);
            }
        }
    }
    bail!("CLI 未返回检测结果");
}

fn model(
    id: Option<&str>,
    label: Option<&str>,
    efforts: impl IntoIterator<Item = String>,
) -> Option<ModelCapability> {
    let id = id?.trim();
    if id.is_empty() || id.starts_with('-') || id.contains(char::is_control) {
        return None;
    }
    Some(ModelCapability {
        default_effort: None,
        input_types: vec![],
        service_tiers: vec![],
        context_window: None,
        id: id.into(),
        label: label.filter(|s| !s.trim().is_empty()).unwrap_or(id).into(),
        efforts: efforts
            .into_iter()
            .filter(|s| {
                matches!(
                    s.as_str(),
                    "none"
                        | "minimal"
                        | "low"
                        | "medium"
                        | "high"
                        | "xhigh"
                        | "max"
                        | "ultra"
                        | "persistent"
                )
            })
            .collect(),
    })
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

async fn protocol_status(
    spec: &CommandSpec,
    provider: Provider,
    status: &mut AccountStatus,
) -> Result<()> {
    let Cli {
        session: _session,
        mut stdin,
        stdout,
        mut stderr,
    } = Cli::spawn(spec)?;
    let drain = tokio::spawn(async move {
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
    });
    let mut lines = BufReader::new(stdout).lines();
    let result = timeout(PROBE_TIMEOUT, async {
        if provider == Provider::Pi {
            stdin
                .send(&json!({"id":"1","type":"get_available_models"}))
                .await?;
            let reply = response(&mut lines, |v| v["id"] == "1" && v["type"] == "response").await?;
            ensure!(reply["success"] == true, "Pi 无法读取模型目录");
            let items: Vec<_> = array(&reply["data"]["models"])
                .iter()
                .filter_map(|m| {
                    let prov = m["provider"].as_str()?;
                    let mid = m["id"].as_str()?;
                    let full_id = format!("{prov}/{mid}");
                    let efforts: Vec<String> = if let Some(map) = m["thinkingLevelMap"].as_object()
                    {
                        ["minimal", "low", "medium", "high", "xhigh", "max"]
                            .into_iter()
                            .filter(|k| map.get(*k).is_some_and(|v| !v.is_null()))
                            .map(str::to_owned)
                            .collect()
                    } else if m["reasoning"] == true {
                        ["low", "medium", "high"]
                            .into_iter()
                            .map(str::to_owned)
                            .collect()
                    } else {
                        Vec::new()
                    };
                    let mut entry = model(Some(&full_id), m["name"].as_str(), efforts)?;
                    entry.context_window = m["contextWindow"].as_u64();
                    entry.input_types = array(&m["input"])
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    entry.default_effort = entry
                        .efforts
                        .iter()
                        .find(|e| e.as_str() == "medium")
                        .or_else(|| entry.efforts.first())
                        .cloned();
                    Some(entry)
                })
                .collect();
            if items.is_empty() {
                status.state = AccountState::SignedOut;
            } else {
                status.state = AccountState::Connected;
                status.models = Some(items);
            }
            return Ok(());
        }

        let initialize = match provider {
            Provider::Codex => json!({"clientInfo":{"name":"sonnet","version":"0.1.0"}}),
            _ => json!({"protocolVersion":1,"clientCapabilities":{}}),
        };
        stdin.send(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":initialize})).await?;
        let hello = response(&mut lines, |v| v["id"] == 1).await?;
        ensure!(hello["error"].is_null(), "CLI 初始化失败");

        if provider == Provider::Antigravity {
            stdin.send(&json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{
                "cwd":spec.cwd, "mcpServers":[]
            }})).await?;
            let session = response(&mut lines, |v| v["id"] == 2).await?;
            if session["error"]["code"] == -32000 {
                status.state = AccountState::SignedOut;
                return Ok(());
            }
            ensure!(session["result"]["sessionId"].is_string(), "Antigravity 无法初始化会话");
            status.state = AccountState::Connected;
            let result = &session["result"];
            let options = array(&result["configOptions"]);
            let models = options.iter().find(|option| option["category"] == "model")
                .and_then(|option| option["options"].as_array())
                .map(|options| options.iter().flat_map(|option| {
                    if option["value"].is_string() { std::slice::from_ref(option) } else { array(&option["options"]) }
                }).filter_map(|m| model(m["value"].as_str(), m["name"].as_str(), [])).collect());
            status.models = result["models"]["availableModels"].as_array().map(|models| {
                models.iter().filter_map(|m| model(m["modelId"].as_str(), m["name"].as_str(), [])).collect()
            }).filter(|native: &Vec<_>| !native.is_empty()).or(models);
            return Ok(());
        }

        stdin.send(&json!({"jsonrpc":"2.0","method":"initialized"})).await?;
        stdin.send(&json!({"jsonrpc":"2.0","id":2,"method":"account/read","params":{}})).await?;
        let reply = response(&mut lines, |v| v["id"] == 2).await?;
        ensure!(reply["result"].is_object(), "Codex 无法验证账号");
        let account = &reply["result"]["account"];
        if account.is_null() {
            status.state = AccountState::SignedOut;
            return Ok(());
        }
        status.state = AccountState::Connected;
        status.identity = account["email"].as_str().map(str::to_owned);
        let mut items = Vec::new();
        let mut cursor = None;
        for request_id in 3..35 {
            stdin.send(&json!({"jsonrpc":"2.0","id":request_id,"method":"model/list","params":{"cursor":cursor}})).await?;
            let list = response(&mut lines, |v| v["id"] == request_id).await?;
            let list = &list["result"];
            ensure!(list["data"].is_array(), "Codex 无法读取模型目录");
            items.extend(array(&list["data"]).iter().filter(|m| m["hidden"] != true).filter_map(|m| model(
                m["model"].as_str(),
                m["displayName"].as_str(),
                array(&m["supportedReasoningEfforts"]).iter()
                    .filter_map(|v| v["reasoningEffort"].as_str()).map(str::to_owned),
            ).map(|mut entry|{
                entry.default_effort=m["defaultReasoningEffort"].as_str().map(str::to_owned);
                entry.context_window=m["contextWindow"].as_u64();
                entry.input_types=array(&m["inputModalities"]).iter().filter_map(|v|v.as_str().map(str::to_owned)).collect();
                entry.service_tiers=array(&m["additionalSpeedTiers"]).iter().filter_map(|v|v.as_str().map(str::to_owned)).collect();
                entry
            })));
            let Some(next) = list["nextCursor"].as_str().filter(|s| !s.is_empty()).map(str::to_owned) else {
                status.models = Some(items);
                return Ok(());
            };
            ensure!(cursor.as_ref() != Some(&next), "Codex 模型目录翻页结果重复");
            cursor = Some(next);
        }
        bail!("Codex 模型目录分页超过限制");
    }).await.context("账号检测超时");
    drain.abort();
    result?
}

impl DesktopService {
    pub(super) async fn account_profile(&self, id: Uuid) -> Result<ProviderProfile> {
        let profile = self.inner.store.profile(id).await?;
        if matches!(profile.auth_strategy, AuthStrategy::SystemConfig) {
            ensure!(
                profile.provider == Provider::Pi && profile.isolated_home.is_absolute(),
                "本机配置账号无效"
            );
            ensure!(
                profile.isolated_home.is_dir(),
                "找不到本机 Pi 配置目录 {}：在终端运行 `pi` 并输入 `/login` 后重新检测",
                profile.isolated_home.display()
            );
            return Ok(profile);
        }
        let root = self.inner.data_dir.join("profiles");
        let expected = root.join(id.to_string());
        ensure!(
            expected == profile.isolated_home
                && matches!(profile.auth_strategy, AuthStrategy::IsolatedHome),
            "账号隔离目录或认证方式无效"
        );
        for dir in [&root, &expected] {
            fs::create_dir_all(dir).context("无法创建账号隔离目录")?;
            ensure!(
                !is_reparse_point(&fs::symlink_metadata(dir)?),
                "账号隔离目录不能使用重解析点"
            );
        }
        if profile.provider == Provider::Antigravity {
            let root = profile
                .isolated_home
                .join(ade_core::providers::agy_data_dir(&profile.isolated_home));
            if let Ok(meta) = fs::symlink_metadata(root) {
                ensure!(
                    meta.is_dir() && !is_reparse_point(&meta),
                    "ACP 目录必须位于当前账号目录内"
                );
            }
        }
        Ok(profile)
    }

    fn account_launch(&self, profile: &ProviderProfile) -> Result<CommandSpec> {
        let cwd = self.inner.data_dir.join("account-probe");
        fs::create_dir_all(&cwd)?;
        let config = SessionConfig {
            provider: provider_kind(profile.provider),
            model: "default".into(),
            effort: None,
            cwd,
            isolated_home: profile.isolated_home.clone(),
            system_config: matches!(profile.auth_strategy, AuthStrategy::SystemConfig),
            mode: Mode::Ask,
            native_session_id: None,
        };
        let mut spec = command_spec(config.launch_spec()?);
        if profile.provider == Provider::Antigravity {
            spec.env
                .insert("SSH_CONNECTION".into(), "127.0.0.1 0 127.0.0.1 0".into());
            spec.remove_env
                .retain(|key| !key.eq_ignore_ascii_case("SSH_CONNECTION"));
        }
        Ok(spec)
    }

    async fn profile_status(&self, id: Uuid) -> Result<AccountStatus> {
        let profile = self.account_profile(id).await?;
        if provider_kind(profile.provider).executable().is_err() {
            return Ok(AccountStatus::new(AccountState::MissingCli));
        }
        let spec = self.account_launch(&profile)?;
        let mut version_spec = spec.clone();
        if profile.provider == Provider::Pi
            && spec
                .program
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("node.exe"))
        {
            version_spec.args = spec
                .args
                .first()
                .cloned()
                .into_iter()
                .chain(std::iter::once("--version".into()))
                .collect();
        } else {
            version_spec.args = vec!["--version".into()];
        }
        let mut status = AccountStatus::new(AccountState::Unavailable);
        status.version = capture(&version_spec).await.ok().and_then(|(code, out)| {
            if code != 0 {
                return None;
            }
            let text = String::from_utf8(out).ok()?;
            Some(text.lines().next()?.trim().chars().take(100).collect())
        });
        let probe_spec = if profile.provider == Provider::Pi {
            let mut s = spec.clone();
            let prefix: Vec<_> = if spec
                .program
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case("node.exe"))
            {
                spec.args.first().cloned().into_iter().collect()
            } else {
                Vec::new()
            };
            s.args = prefix
                .into_iter()
                .chain(
                    ["--mode", "rpc", "--no-session"]
                        .into_iter()
                        .map(Into::into),
                )
                .collect();
            s
        } else {
            spec
        };
        if protocol_status(&probe_spec, profile.provider, &mut status)
            .await
            .is_err()
        {
            status.message = Some("CLI 未能完成检测，请重试或重新连接账号");
        } else if profile.provider == Provider::Pi
            && matches!(status.state, AccountState::SignedOut)
        {
            status.message =
                Some("Pi 没有可用模型：在终端运行 `pi` 并输入 `/login`，或配置提供方 API Key");
        }
        self.finish_account_probe(id, status).await
    }

    pub(super) async fn model_context_window(&self, id: Uuid, model_id: &str) -> Option<u64> {
        let saved = self
            .inner
            .store
            .setting(&format!("account_models:{id}"))
            .await
            .ok()??;
        let models: Vec<ModelCapability> = serde_json::from_value(saved).ok()?;
        models
            .into_iter()
            .find(|item| item.id == model_id)
            .and_then(|item| item.context_window)
    }

    async fn finish_account_probe(
        &self,
        id: Uuid,
        mut status: AccountStatus,
    ) -> Result<AccountStatus> {
        let catalog = format!("account_models:{id}");
        if let Some(items) = status.models.as_ref().filter(|models| !models.is_empty()) {
            self.inner
                .store
                .save_setting(&catalog, &json!(items))
                .await?;
        } else if let Some(saved) = self.inner.store.setting(&catalog).await? {
            status.models = serde_json::from_value(saved).ok();
            if status.message.is_none() && matches!(status.state, AccountState::Connected) {
                status.message = Some("未能刷新模型，显示上次检测结果");
            }
        }
        let key = format!("account_connected:{id}");
        match status.state {
            AccountState::Connected => self.inner.store.save_setting(&key, &json!(true)).await?,
            AccountState::SignedOut
                if self.inner.store.setting(&key).await? == Some(json!(true)) =>
            {
                status.state = AccountState::Expired;
            }
            _ => {}
        }
        Ok(status)
    }

    pub async fn login_profile(&self, id: Uuid) -> Result<AccountStatus> {
        let profile = self.account_profile(id).await?;
        if profile.provider == Provider::Pi {
            bail!(pi_login_hint(&profile));
        }
        if self.inner.app.is_none() {
            let env = match profile.provider {
                Provider::Codex => "CODEX_HOME",
                Provider::Pi => "PI_CODING_AGENT_DIR",
                Provider::Antigravity => "HOME",
            };
            bail!(
                "请在桌面应用中登录，隔离目录 {}={}",
                env,
                profile.isolated_home.display()
            );
        }
        let mut spec = self.account_launch(&profile)?;
        match profile.provider {
            Provider::Codex => {
                spec.args = ["-c", "cli_auth_credentials_store=\"file\"", "login"]
                    .into_iter()
                    .map(Into::into)
                    .collect()
            }
            Provider::Pi => unreachable!("Pi 已在上方返回"),
            Provider::Antigravity => spec.args.push("--login".into()),
        }
        let (sender, mut submissions) = mpsc::channel(1);
        let process = {
            let mut accounts = self.inner.accounts.lock().await;
            ensure!(!accounts.active.contains_key(&id), "此账号已有操作正在运行");
            let cli = Cli::spawn(&spec)?;
            accounts.active.insert(
                id,
                AccountOperation::Login(Login {
                    process: cli.session.cancellation(),
                    authorization_url: None,
                    opened: false,
                    submit: sender,
                    cancelled: false,
                }),
            );
            cli
        };
        let Cli {
            mut session,
            mut stdin,
            stdout,
            stderr,
        } = process;
        // Codex 把授权地址打印在 stderr，Antigravity 打印在 stdout，两路都读。
        let mut lines = BufReader::new(stdout).lines();
        let mut errors = BufReader::new(stderr).lines();
        let mut errors_open = true;
        let result = timeout(LOGIN_TIMEOUT, async {
            loop {
                tokio::select! {
                    code = session.wait() => break code,
                    line = lines.next_line() => {
                        let Some(line) = line? else { break session.wait().await; };
                        self.capture_login_url(id, profile.provider, &line).await;
                    }
                    line = errors.next_line(), if errors_open => match line {
                        Ok(Some(line)) => self.capture_login_url(id, profile.provider, &line).await,
                        _ => errors_open = false,
                    },
                    Some(code) = submissions.recv() => stdin.write_line(format!("{code}\n").as_bytes()).await?,
                }
            }
        }).await;
        session.cancel();
        let cancelled = matches!(
            self.inner.accounts.lock().await.active.remove(&id),
            Some(AccountOperation::Login(Login {
                cancelled: true,
                ..
            }))
        );
        ensure!(!cancelled, "已取消登录");
        let code = result.context("登录超时，请重试")??;
        ensure!(code == 0, "CLI 登录未完成，请重新连接账号");
        let status = self.profile_status(id).await?;
        ensure!(
            matches!(status.state, AccountState::Connected),
            "登录后未验证到当前隔离账号"
        );
        Ok(status)
    }

    /// 记录第一次出现的授权地址；CLI 不会自己打开浏览器时，用系统默认浏览器打开一次。
    async fn capture_login_url(&self, id: Uuid, provider: Provider, line: &str) {
        let Some(url) = login_url(provider, line) else {
            return;
        };
        {
            let mut accounts = self.inner.accounts.lock().await;
            let Some(AccountOperation::Login(login)) = accounts.active.get_mut(&id) else {
                return;
            };
            if login.authorization_url.is_some() {
                return;
            }
            login.authorization_url = Some(url.clone());
            if cli_opens_browser(provider) {
                login.opened = true;
                return;
            }
        }
        let opened = self
            .inner
            .app
            .as_ref()
            .is_some_and(|app| app.opener().open_url(url.as_str(), None::<&str>).is_ok());
        if let Some(AccountOperation::Login(login)) =
            self.inner.accounts.lock().await.active.get_mut(&id)
        {
            login.opened = opened;
        }
    }

    async fn cancel_profile_login(&self, id: Uuid) {
        if let Some(AccountOperation::Login(login)) =
            self.inner.accounts.lock().await.active.get_mut(&id)
        {
            login.cancelled = true;
            login.process.cancel();
        }
    }

    async fn logout_profile(&self, id: Uuid) -> Result<AccountStatus> {
        let profile = self.account_profile(id).await?;
        ensure!(
            !matches!(profile.auth_strategy, AuthStrategy::SystemConfig),
            "本机 Pi 配置由 pi 自己管理，Sonnet 不会退出或删除 {} 下的凭据；不再使用请「移除账号」",
            profile.isolated_home.display()
        );
        {
            let mut accounts = self.inner.accounts.lock().await;
            ensure!(!accounts.active.contains_key(&id), "请先取消当前登录操作");
            accounts.active.insert(id, AccountOperation::Logout);
        }
        let result = async {
            if profile.provider == Provider::Antigravity {
                let root = profile
                    .isolated_home
                    .join(ade_core::providers::agy_data_dir(&profile.isolated_home));
                if let Ok(meta) = fs::symlink_metadata(&root) {
                    ensure!(!is_reparse_point(&meta), "ACP 配置目录不能使用重解析点");
                    for file in [
                        "acp_token.json",
                        "antigravity-oauth-token",
                        "antigravity-oauth-token-unified",
                        "antigravity-oauth-token-unified-session",
                    ] {
                        match fs::remove_file(root.join(file)) {
                            Ok(()) => {}
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                            Err(error) => return Err(error).context("无法移除 ACP 当前账号凭据"),
                        }
                    }
                }
            } else if profile.provider == Provider::Pi {
                match fs::remove_file(profile.isolated_home.join("auth.json")) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error).context("无法移除 Pi 账号凭据"),
                }
            } else {
                let mut spec = self.account_launch(&profile)?;
                spec.args = vec!["-c", "cli_auth_credentials_store=\"file\"", "logout"]
                    .into_iter()
                    .map(Into::into)
                    .collect();
                let (code, _) = capture(&spec).await?;
                ensure!(code == 0, "CLI 未确认退出，请重试");
            }
            self.inner
                .store
                .save_setting(&format!("account_connected:{id}"), &json!(false))
                .await?;
            let status = self.profile_status(id).await?;
            ensure!(
                matches!(
                    status.state,
                    AccountState::SignedOut | AccountState::MissingCli
                ),
                "无法验证当前账号已退出"
            );
            Ok(status)
        }
        .await;
        self.inner.accounts.lock().await.active.remove(&id);
        result
    }

    pub async fn detect_pi_config(&self) -> Result<PiLocalConfig> {
        let agent_dir = ade_core::providers::pi_agent_dir();
        let from_env = std::env::var_os("PI_CODING_AGENT_DIR").is_some_and(|v| !v.is_empty());
        let exists = agent_dir.as_deref().is_some_and(Path::is_dir);
        let (credentials, custom_providers, default_model) = match agent_dir.as_deref() {
            Some(dir) if exists => read_pi_config(dir),
            _ => Default::default(),
        };
        let profile_id = match agent_dir.as_deref() {
            Some(dir) if exists => self
                .inner
                .store
                .profiles()
                .await?
                .into_iter()
                .find(|p| {
                    matches!(p.auth_strategy, AuthStrategy::SystemConfig)
                        && same_dir(&p.isolated_home, dir)
                })
                .map(|p| p.id),
            _ => None,
        };
        Ok(PiLocalConfig {
            agent_dir,
            from_env,
            exists,
            cli_installed: provider_kind(Provider::Pi).executable().is_ok(),
            credentials,
            custom_providers,
            env_keys: PI_ENV_KEYS
                .iter()
                .filter(|key| std::env::var_os(key).is_some_and(|v| !v.is_empty()))
                .map(|key| (*key).to_owned())
                .collect(),
            default_model,
            profile_id,
        })
    }

    /// 把本机 Pi 配置登记为账号：直接使用 pi 自己的配置目录，不复制、不隔离凭据。
    pub async fn add_pi_system_profile(
        &self,
        label: String,
        models: Vec<String>,
    ) -> Result<ProviderProfile> {
        let label = label.trim().to_owned();
        ensure!(!label.is_empty(), "账号名称不能为空");
        let config = self.detect_pi_config().await?;
        let dir = config
            .agent_dir
            .filter(|_| config.exists)
            .context("没有找到本机 Pi 配置：在终端运行 `pi` 并输入 `/login` 登录一次后重新检测")?;
        ensure!(config.profile_id.is_none(), "本机 Pi 配置已经添加过");
        let profile = ProviderProfile {
            id: Uuid::new_v4(),
            provider: Provider::Pi,
            label,
            models,
            auth_strategy: AuthStrategy::SystemConfig,
            isolated_home: strip_verbatim(dir.canonicalize().unwrap_or(dir)),
            plan: "local".into(),
        };
        self.inner.store.save_profile(&profile).await?;
        Ok(profile)
    }

    /// 只取消登记：账号目录（尤其是本机 Pi 配置）保留在磁盘上。
    pub(super) async fn remove_profile(&self, id: Uuid) -> Result<()> {
        let accounts = self.inner.accounts.lock().await;
        ensure!(!accounts.active.contains_key(&id), "请先结束当前账号操作");
        self.inner.store.delete_profile(id).await
    }
}

#[tauri::command]
pub async fn profile_status(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
) -> Result<AccountStatus, String> {
    service.profile_status(profile_id).await.map_err(crate::err)
}

#[tauri::command]
pub async fn login_profile(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
) -> Result<AccountStatus, String> {
    service.login_profile(profile_id).await.map_err(crate::err)
}

#[tauri::command]
pub async fn cancel_profile_login(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
) -> Result<(), String> {
    service.cancel_profile_login(profile_id).await;
    Ok(())
}

#[tauri::command]
pub async fn profile_login_url(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
) -> Result<Option<LoginPrompt>, String> {
    let provider = match service.inner.store.profile(profile_id).await {
        Ok(profile) => profile.provider,
        Err(_) => return Ok(None),
    };
    match service.inner.accounts.lock().await.active.get(&profile_id) {
        Some(AccountOperation::Login(login)) => {
            Ok(login.authorization_url.clone().map(|url| LoginPrompt {
                url,
                opened: login.opened,
                needs_code: provider == Provider::Antigravity,
            }))
        }
        _ => Ok(None),
    }
}

#[tauri::command]
pub async fn detect_pi_config(service: State<'_, DesktopService>) -> Result<PiLocalConfig, String> {
    service.detect_pi_config().await.map_err(crate::err)
}

#[tauri::command]
pub async fn add_pi_system_profile(
    service: State<'_, DesktopService>,
    label: String,
    models: Vec<String>,
) -> Result<ProviderProfile, String> {
    service
        .add_pi_system_profile(label, models)
        .await
        .map_err(crate::err)
}

#[tauri::command]
pub async fn submit_profile_login(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
    code: String,
) -> Result<(), String> {
    let code = code.trim();
    if code.is_empty() || code.len() > 16384 || code.contains(char::is_control) {
        return Err("授权码或回调地址无效".into());
    }
    match service.inner.accounts.lock().await.active.get(&profile_id) {
        Some(AccountOperation::Login(login))
            if login.authorization_url.is_some() && !login.cancelled =>
        {
            login
                .submit
                .try_send(code.into())
                .map_err(|_| "授权流程正在处理或已结束".into())
        }
        _ => Err("没有等待授权码的登录操作".into()),
    }
}

#[tauri::command]
pub async fn logout_profile(
    service: State<'_, DesktopService>,
    profile_id: Uuid,
) -> Result<AccountStatus, String> {
    service.logout_profile(profile_id).await.map_err(crate::err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_url_only_accepts_expected_https_hosts() {
        let codex = "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app";
        assert_eq!(login_url(Provider::Codex, codex).as_deref(), Some(codex));
        assert_eq!(
            login_url(Provider::Codex, &format!("  {codex}  ")).as_deref(),
            Some(codex)
        );
        let google = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=y";
        assert_eq!(
            login_url(Provider::Antigravity, &format!("Open this link: {google}")).as_deref(),
            Some(google)
        );
        assert_eq!(
            login_url(Provider::Antigravity, "HTTPS://ACCOUNTS.GOOGLE.COM/x"),
            None
        );
        for (provider, line) in [
            (Provider::Codex, google),
            (Provider::Antigravity, codex),
            (Provider::Codex, "http://auth.openai.com/oauth"),
            (Provider::Codex, "https://auth.openai.com.evil.test/oauth"),
            (Provider::Codex, "https://auth.openai.com@evil.test/oauth"),
            (Provider::Codex, "https://auth.openai.com:8443/oauth"),
            (
                Provider::Codex,
                "Starting local login server on http://localhost:1455.",
            ),
            (Provider::Pi, codex),
        ] {
            assert_eq!(login_url(provider, line), None, "{line}");
        }
        assert_eq!(
            login_url(Provider::Codex, &format!("{codex}{}", "a".repeat(8200))),
            None
        );
        assert!(cli_opens_browser(Provider::Codex));
        assert!(!cli_opens_browser(Provider::Antigravity));
    }

    #[test]
    fn pi_config_lists_providers_without_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let (credentials, custom, default_model) = read_pi_config(dir.path());
        assert!(credentials.is_empty() && custom.is_empty() && default_model.is_none());

        fs::write(
            dir.path().join("auth.json"),
            "\u{feff}{\"openai-codex\":{\"type\":\"oauth\",\"access\":\"sk-secret\",\"refresh\":\"r\"},\
             \"anthropic\":{\"type\":\"api_key\",\"key\":\"sk-ant-secret\"},\"odd\":{}}",
        )
        .unwrap();
        fs::write(
            dir.path().join("models.json"),
            r#"{"providers":{"ollama":{"baseUrl":"http://localhost:11434/v1","apiKey":"x"}}}"#,
        )
        .unwrap();
        fs::write(
            dir.path().join("settings.json"),
            r#"{"defaultProvider":"anthropic","defaultModel":"claude-sonnet-4-5"}"#,
        )
        .unwrap();
        let (credentials, custom, default_model) = read_pi_config(dir.path());
        let listed: Vec<_> = credentials
            .iter()
            .map(|c| (c.provider.as_str(), c.kind))
            .collect();
        assert_eq!(
            listed,
            [
                ("anthropic", "api_key"),
                ("odd", "other"),
                ("openai-codex", "oauth")
            ]
        );
        assert_eq!(custom, ["ollama"]);
        assert_eq!(
            default_model.as_deref(),
            Some("anthropic/claude-sonnet-4-5")
        );
        let json = serde_json::to_string(&credentials).unwrap();
        assert!(!json.contains("secret"));

        fs::write(dir.path().join("auth.json"), "not json").unwrap();
        assert!(read_pi_config(dir.path()).0.is_empty());
    }
}

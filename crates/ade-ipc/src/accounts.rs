use super::*;
use serde_json::json;
use tauri::State;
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
    submit: mpsc::Sender<String>,
    cancelled: bool,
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
            Provider::Pi => {
                bail!(
                    "请在终端中执行 `pi auth login <provider>` 登录（设置 PI_CODING_AGENT_DIR={}）",
                    profile.isolated_home.display()
                );
            }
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
            mut stderr,
        } = process;
        let drain = tokio::spawn(async move {
            let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        });
        let mut lines = BufReader::new(stdout).lines();
        let result = timeout(LOGIN_TIMEOUT, async {
            loop {
                tokio::select! {
                    code = session.wait() => break code,
                    line = lines.next_line() => {
                        let Some(line) = line? else { break session.wait().await; };
                        let line = line.trim();
                        if profile.provider == Provider::Antigravity && line.starts_with("https://accounts.google.com/") && line.len() <= 8192 {
                            if let Some(AccountOperation::Login(login)) = self.inner.accounts.lock().await.active.get_mut(&id) {
                                login.authorization_url = Some(line.into());
                            }
                        }
                    }
                    Some(code) = submissions.recv() => stdin.write_line(format!("{code}\n").as_bytes()).await?,
                }
            }
        }).await;
        session.cancel();
        drain.abort();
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
) -> Result<Option<String>, String> {
    match service.inner.accounts.lock().await.active.get(&profile_id) {
        Some(AccountOperation::Login(login)) => Ok(login.authorization_url.clone()),
        _ => Ok(None),
    }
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

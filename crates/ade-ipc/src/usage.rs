use super::*;
use ade_core::{ContextUsage, LimitKind, LimitWindow, Speed, Turn};
use serde_json::json;
use tokio::io::AsyncReadExt;

const SOURCE_CODEX: &str = "Codex App Server";
const SOURCE_PI: &str = "Pi";
const SOURCE_AGY: &str = "Antigravity CLI";
const MAX_PROBE_OUTPUT: u64 = 1024 * 1024;
const LIMIT_MAX_AGE: chrono::Duration = chrono::Duration::minutes(10);

pub(super) type LimitCache = HashMap<Uuid, Vec<LimitWindow>>;

impl DesktopService {
    pub(super) async fn publish_usage(
        &self,
        task_id: Uuid,
        turn_id: Uuid,
        result: Result<Option<UsageSample>>,
    ) {
        match result {
            Ok(Some(sample)) => self.emit_delta(CoreEvent::Usage { sample }),
            Ok(None) => (),
            Err(_) => {
                self.record_notice(task_id, turn_id, "保存本轮 Token 用量失败")
                    .await
            }
        }
    }

    pub(super) async fn usage_limits(&self, profiles: &[ProviderProfile]) -> Vec<LimitWindow> {
        let cache = self.inner.usage_limits.lock().await;
        profiles
            .iter()
            .flat_map(|p| cache.get(&p.id).into_iter().flatten().cloned())
            .collect()
    }

    pub async fn refresh_usage_limits(&self) -> Result<Vec<LimitWindow>> {
        let _refresh = self.inner.usage_refresh.lock().await;
        let profiles = self.inner.store.profiles().await?;
        let mut probes = tokio::task::JoinSet::new();
        let mut pending = profiles.iter().cloned();
        for profile in pending.by_ref().take(3) {
            probes.spawn(probe(self.inner.data_dir.clone(), profile));
        }
        while let Some(result) = probes.join_next().await {
            let (profile, checked_at, read) = result?;
            if self
                .inner
                .store
                .profile(profile.id)
                .await
                .ok()
                .is_some_and(|current| {
                    current.provider == profile.provider
                        && current.isolated_home == profile.isolated_home
                })
            {
                let mut cache = self.inner.usage_limits.lock().await;
                let newer = cache.get(&profile.id).is_some_and(|wins| {
                    wins.iter()
                        .any(|w| w.checked_at.is_some_and(|at| at > checked_at))
                });
                if !newer {
                    let windows = read
                        .unwrap_or_else(|err| vec![unknown(&profile, checked_at, err.to_string())]);
                    cache.insert(profile.id, windows);
                }
            }
            if let Some(profile) = pending.next() {
                probes.spawn(probe(self.inner.data_dir.clone(), profile));
            }
        }
        Ok(self.usage_limits(&self.inner.store.profiles().await?).await)
    }

    pub(super) async fn note_provider_quota(&self, profile: &ProviderProfile, value: &Value) {
        let now = Utc::now();
        let windows = match profile.provider {
            Provider::Codex => codex_limits(profile, value, now),
            Provider::Antigravity | Provider::Pi => return,
        };
        if windows.is_empty() {
            return;
        }
        let mut cache = self.inner.usage_limits.lock().await;
        let stored = cache.entry(profile.id).or_default();
        stored.retain(|w| w.error.is_none());
        for window in windows {
            stored.retain(|w| w.kind != window.kind || w.pool_id != window.pool_id);
            self.emit_delta(CoreEvent::QuotaSnapshot {
                window: window.clone(),
            });
            stored.push(window);
        }
    }

    pub(super) async fn quota_exhausted(&self, profile_id: Uuid, model: &str) -> bool {
        let now = Utc::now();
        self.inner
            .usage_limits
            .lock()
            .await
            .get(&profile_id)
            .is_some_and(|windows| windows.iter().any(|w| window_exhausted(w, model, now)))
    }

    pub(super) async fn note_context_usage(
        &self,
        workspace_id: Uuid,
        task_id: Uuid,
        turn_id: Uuid,
        used: u64,
        window: u64,
    ) {
        let usage = ContextUsage {
            used_tokens: used.min(u32::MAX.into()) as u32,
            window_tokens: window.min(u32::MAX.into()) as u32,
            turn_id,
        };
        if self
            .inner
            .store
            .update_context_usage(task_id, usage)
            .await
            .is_ok()
        {
            self.emit_delta(CoreEvent::TaskChanged {
                workspace_id,
                task_id,
            });
        }
    }
}

pub(super) fn usage_sample(
    task_id: Uuid,
    turn: &Turn,
    counts: ade_core::providers::TokenCounts,
) -> UsageSample {
    let ade_core::providers::TokenCounts {
        input,
        cached,
        output,
        written,
        reasoning,
    } = counts;
    UsageSample {
        id: None,
        task_id,
        turn_id: turn.id,
        profile_id: turn.profile_id,
        model: turn.model.clone(),
        ts: Utc::now(),
        tokens_cache_write: written
            .map(|n| n.min(input.saturating_sub(cached)).min(u32::MAX.into()) as u32),
        tokens_reasoning: reasoning.map(|n| n.min(output).min(u32::MAX.into()) as u32),
        tokens_in: input.saturating_sub(cached).min(u32::MAX.into()) as u32,
        tokens_cached: cached.min(input).min(u32::MAX.into()) as u32,
        tokens_out: output.min(u32::MAX.into()) as u32,
        speed: Speed::Standard,
    }
}

async fn probe(
    data_dir: PathBuf,
    profile: ProviderProfile,
) -> (ProviderProfile, DateTime<Utc>, Result<Vec<LimitWindow>>) {
    let now = Utc::now();
    let read = tokio::time::timeout(Duration::from_secs(30), async {
        let temp = tempfile::Builder::new()
            .prefix("sonnet-usage-")
            .tempdir_in(data_dir)?;
        let scratch = tokio::fs::canonicalize(temp.path()).await?;
        let cfg = SessionConfig {
            provider: provider_kind(profile.provider),
            cwd: strip_verbatim(scratch.clone()),
            isolated_home: profile.isolated_home.clone(),
            system_config: matches!(profile.auth_strategy, ade_core::AuthStrategy::SystemConfig),
            model: "probe".into(),
            mode: Mode::Auto,
            effort: None,
            native_session_id: None,
        };
        let launch = cfg.launch_spec()?;
        let mut command = CommandSpec::new(launch.exe, launch.cwd);
        command.args = launch.args;
        command.env = launch.env;
        command.remove_env = launch.remove_env;
        let windows = match profile.provider {
            Provider::Codex => codex_limits(&profile, &probe_codex(&command).await?, now),
            Provider::Antigravity => {
                agy_limits(&profile, &probe_agy(command, &profile).await?, now)
            }
            Provider::Pi => bail!("Pi 不提供统一订阅额度接口，用量来自会话 Token 采样"),
        };
        ensure!(
            !windows.is_empty(),
            "提供方未报告额度窗口，请检查当前账号的登录与订阅状态"
        );
        Ok(windows)
    })
    .await
    .unwrap_or_else(|_| Err(anyhow!("读取额度超时")));
    (profile, now, read)
}

async fn probe_codex(command: &CommandSpec) -> Result<Value> {
    let Cli {
        mut stdin,
        stdout,
        session: _session,
        stderr: _stderr,
    } = Cli::spawn(command).context("无法启动 Codex App Server")?;
    let mut lines = BufReader::new(stdout.take(MAX_PROBE_OUTPUT)).lines();
    stdin.send(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"sonnet","version":env!("CARGO_PKG_VERSION")}}})).await?;
    read_response(&mut lines, |v| v["id"] == 1, "Codex 初始化失败").await?;
    stdin
        .send(&json!({"jsonrpc":"2.0","method":"initialized"}))
        .await?;
    stdin
        .send(&json!({"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read","params":{}}))
        .await?;
    let value = read_response(&mut lines, |v| v["id"] == 2, "Codex 额度查询提前关闭").await?;
    value
        .get("result")
        .cloned()
        .context("Codex 未返回额度，请检查当前账号的登录与订阅状态")
}

async fn read_response(
    lines: &mut tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    matches: impl Fn(&Value) -> bool,
    error: &str,
) -> Result<Value> {
    while let Some(line) = lines.next_line().await? {
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            if matches(&value) {
                return Ok(value);
            }
        }
    }
    bail!("{error}");
}

async fn probe_agy(mut command: CommandSpec, profile: &ProviderProfile) -> Result<Value> {
    let home = &profile.isolated_home;
    let storage = home.join(ade_core::providers::agy_data_dir(home));
    let exists = |path: &std::path::Path| {
        fs::symlink_metadata(path).is_ok_and(|meta| !is_reparse_point(&meta) && meta.is_file())
    };
    ensure!(
        fs::symlink_metadata(&storage).is_ok_and(|meta| !is_reparse_point(&meta) && meta.is_dir()),
        "Antigravity CLI 无法读取此 ACP 账号的额度"
    );
    let unified = exists(&storage.join("antigravity-oauth-token-unified-session"))
        && exists(&storage.join("antigravity-oauth-token-unified"));
    ensure!(
        unified || exists(&storage.join("antigravity-oauth-token")),
        "Antigravity CLI 无法读取此 ACP 账号的额度"
    );
    // usage 固定读取用户目录下的 .gemini/antigravity-cli，ACP 则允许自定义目录。
    let gemini = command.cwd.join(".gemini");
    fs::create_dir(&gemini)?;
    let cli = gemini.join("antigravity-cli");
    #[cfg(windows)]
    junction::create(&storage, &cli).context("无法关联当前账号的额度目录")?;
    #[cfg(unix)]
    std::os::unix::fs::symlink(&storage, &cli)?;
    for key in [
        "HOME",
        "USERPROFILE",
        "GEMINI_HOME",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        command
            .env
            .insert(key.into(), command.cwd.as_os_str().to_owned());
    }
    command.env.insert(
        "AGY_UNIFIED_LOGIN".into(),
        if unified { "1" } else { "0" }.into(),
    );
    command
        .remove_env
        .retain(|k| !k.eq_ignore_ascii_case("AGY_UNIFIED_LOGIN"));
    command.args = vec![
        "--log-file".into(),
        command.cwd.join("usage.log").into_os_string(),
        "usage".into(),
        "--json".into(),
    ];
    let Cli {
        mut session,
        stdout,
        stderr: _stderr,
        stdin: _stdin,
    } = Cli::spawn(&command).context("无法启动 Antigravity CLI")?;
    let mut output = Vec::new();
    stdout
        .take(MAX_PROBE_OUTPUT + 1)
        .read_to_end(&mut output)
        .await?;
    ensure!(
        output.len() as u64 <= MAX_PROBE_OUTPUT,
        "Antigravity 额度响应超过大小上限"
    );
    ensure!(
        session.wait().await? == 0,
        "Antigravity CLI 无法读取额度，请检查版本与登录状态"
    );
    serde_json::from_slice(&output).context("Antigravity 额度响应格式无效")
}

fn pool_applies(pool: Option<&str>, model: &str) -> bool {
    match pool {
        Some("codex" | "codex/primary" | "codex/secondary" | "claude") => true,
        Some("gemini" | "gemini-weekly" | "gemini-5h") => model.starts_with("gemini-"),
        Some("3p-weekly" | "3p-5h") => model.starts_with("claude-") || model.starts_with("gpt-"),
        _ => false,
    }
}

fn window_exhausted(window: &LimitWindow, model: &str, now: DateTime<Utc>) -> bool {
    pool_applies(window.pool_id.as_deref(), model)
        && window.error.is_none()
        && window.remaining_pct == Some(0)
        && window
            .checked_at
            .is_some_and(|at| at <= now && now - at <= LIMIT_MAX_AGE)
        && window.resets_at.is_none_or(|at| at > now)
}

#[tokio::test]
#[ignore = "需要已登录的独立 agy 测试账号"]
async fn native_agy_usage() -> Result<()> {
    let home = PathBuf::from(std::env::var_os("SONNET_AGY_USAGE_HOME").context("未指定测试账号")?);
    let data = tempfile::tempdir()?;
    let (_, _, result) = probe(data.path().to_owned(), test_agy_profile(home)).await;
    let limits = result?;
    let session = limits
        .iter()
        .find(|w| w.kind == LimitKind::Session)
        .context("缺少短期额度")?;
    let weekly = limits
        .iter()
        .find(|w| w.kind == LimitKind::Weekly)
        .context("缺少每周额度")?;
    assert!(session.remaining_pct.is_some_and(|pct| pct <= 100));
    assert!(weekly.remaining_pct.is_some_and(|pct| pct <= 100));
    assert!(weekly.resets_at.is_some());
    assert_eq!(fs::read_dir(data.path())?.count(), 0);
    Ok(())
}

#[cfg(test)]
fn test_agy_profile(home: PathBuf) -> ProviderProfile {
    ProviderProfile {
        id: Uuid::new_v4(),
        provider: Provider::Antigravity,
        label: "agy".into(),
        models: vec![],
        auth_strategy: ade_core::AuthStrategy::IsolatedHome,
        isolated_home: home,
        plan: String::new(),
    }
}

#[test]
fn agy_usage_preserves_empty_and_exhausted_windows() {
    let profile = test_agy_profile(PathBuf::new());
    let sample = json!({"status":"SUCCESS", "command":{"name":"usage", "data":{"groups":[{"buckets":[
        {"id":"gemini-5h", "window":"5h", "remaining_fraction":0.25, "reset_time":"2026-12-23T11:48:07Z"},
        {"id":"gemini-weekly", "window":"weekly", "remaining_fraction":0, "reset_time":"2026-12-25T06:42:04Z"},
        {"id":"3p-5h", "window":"5h", "remaining_fraction":0.99, "reset_time":null}
    ]}]}}});
    let parsed = agy_limits(&profile, &sample, Utc::now());
    for kind in [LimitKind::Session, LimitKind::Weekly] {
        assert!(parsed
            .iter()
            .any(|w| w.kind == kind && w.remaining_pct.is_some() && w.resets_at.is_some()));
    }
    assert_eq!(parsed[1].remaining_pct, Some(0));
    assert_eq!(parsed[2].remaining_pct, Some(99));
    assert_eq!(parsed[2].resets_at, None);
}

#[test]
fn exhausted_window_applies_only_to_its_model_pool() {
    for pool in ["gemini-weekly", "gemini-5h"] {
        assert!(pool_applies(Some(pool), "gemini-helium-high"));
        assert!(!pool_applies(Some(pool), "claude-sonnet"));
    }
    assert!(pool_applies(Some("3p-5h"), "claude-sonnet"));
    assert!(!pool_applies(Some("3p-weekly"), "gemini-helium-high"));
    assert!(!pool_applies(None, "gemini-helium-high"));
}

#[test]
fn enforcement_requires_a_fresh_known_window_before_reset() {
    let now = Utc::now();
    let profile = test_agy_profile(PathBuf::new());
    for (kind, pool) in [
        (LimitKind::Session, "gemini-5h"),
        (LimitKind::Weekly, "gemini-weekly"),
    ] {
        let window = window(
            &profile,
            now,
            kind,
            pool,
            String::new(),
            0.0,
            Some(now + chrono::Duration::minutes(30)),
        );
        let exhausted = |window: &LimitWindow, at| window_exhausted(window, "gemini-fixture", at);
        assert!(exhausted(&window, now));
        assert!(!window_exhausted(&window, "claude-fixture", now));
        assert!(!exhausted(&window, now - chrono::Duration::seconds(1)));
        assert!(!exhausted(
            &window,
            now + LIMIT_MAX_AGE + chrono::Duration::seconds(1)
        ));
        assert!(!exhausted(
            &LimitWindow {
                resets_at: Some(now),
                ..window.clone()
            },
            now
        ));
        assert!(!exhausted(
            &LimitWindow {
                remaining_pct: None,
                ..window.clone()
            },
            now
        ));
        assert!(!exhausted(
            &LimitWindow {
                checked_at: None,
                ..window.clone()
            },
            now
        ));
        assert!(!exhausted(
            &LimitWindow {
                error: Some("probe".into()),
                ..window
            },
            now
        ));
    }
}

fn source(provider: Provider) -> &'static str {
    match provider {
        Provider::Codex => SOURCE_CODEX,
        Provider::Pi => SOURCE_PI,
        Provider::Antigravity => SOURCE_AGY,
    }
}

fn unknown(profile: &ProviderProfile, checked_at: DateTime<Utc>, error: String) -> LimitWindow {
    LimitWindow {
        profile_id: profile.id,
        kind: LimitKind::Other,
        remaining_pct: None,
        resets_at: None,
        pace_pct: None,
        recover_note: None,
        pool_id: None,
        label: Some("额度未知".into()),
        source: Some(source(profile.provider).into()),
        checked_at: Some(checked_at),
        error: Some(error),
    }
}

fn window(
    profile: &ProviderProfile,
    checked_at: DateTime<Utc>,
    kind: LimitKind,
    pool: &str,
    label: String,
    remaining_pct: f64,
    resets_at: Option<DateTime<Utc>>,
) -> LimitWindow {
    LimitWindow {
        profile_id: profile.id,
        kind,
        remaining_pct: remaining_pct
            .is_finite()
            .then(|| remaining_pct.clamp(0.0, 100.0).ceil() as u8),
        resets_at,
        pace_pct: None,
        recover_note: None,
        pool_id: Some(pool.into()),
        label: Some(label),
        source: Some(source(profile.provider).into()),
        checked_at: Some(checked_at),
        error: None,
    }
}

fn unix_time(value: &Value) -> Option<DateTime<Utc>> {
    let timestamp = value.as_i64().filter(|timestamp| *timestamp > 0)?;
    DateTime::from_timestamp(timestamp, 0)
}

fn iso_time(value: &Value) -> Option<DateTime<Utc>> {
    let timestamp = DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(timestamp.with_timezone(&Utc))
}

fn codex_limits(profile: &ProviderProfile, value: &Value, now: DateTime<Utc>) -> Vec<LimitWindow> {
    let base = value.get("rateLimits").unwrap_or(value);
    let mut pools = vec![(base["limitId"].as_str().unwrap_or("codex"), base)];
    if let Some(by_id) = value["rateLimitsByLimitId"].as_object() {
        for (id, entry) in by_id {
            if pools.iter().any(|(seen, _)| *seen == id) {
                continue;
            }
            pools.push((id, entry));
        }
    }
    let mut result = Vec::new();
    for (pool, quota) in pools {
        for (key, fallback) in [
            ("primary", LimitKind::Session),
            ("secondary", LimitKind::Weekly),
        ] {
            let reading = &quota[key];
            let Some(used) = reading["usedPercent"].as_f64() else {
                continue;
            };
            let title = quota["limitName"].as_str().unwrap_or(pool);
            let minutes = reading["windowDurationMins"].as_u64();
            let (kind, duration) = match minutes {
                Some(300) => (LimitKind::Session, "5 小时".to_owned()),
                Some(10_080) => (LimitKind::Weekly, "每周".to_owned()),
                Some(mins) => (LimitKind::Other, format!("{mins} 分钟")),
                None => (
                    fallback,
                    if key == "primary" {
                        "主要窗口"
                    } else {
                        "次要窗口"
                    }
                    .to_owned(),
                ),
            };
            let pool_id = if kind == LimitKind::Other {
                format!("{pool}/{key}")
            } else {
                pool.to_owned()
            };
            result.push(window(
                profile,
                now,
                kind,
                &pool_id,
                format!("{title} · {duration}"),
                100.0 - used,
                unix_time(&reading["resetsAt"]),
            ));
        }
    }
    result
}

fn agy_limits(profile: &ProviderProfile, value: &Value, now: DateTime<Utc>) -> Vec<LimitWindow> {
    if value["status"] != "SUCCESS" || value["command"]["name"] != "usage" {
        return Vec::new();
    }
    let mut result = Vec::new();
    for group in value["command"]["data"]["groups"]
        .as_array()
        .into_iter()
        .flatten()
    {
        for v in group["buckets"].as_array().into_iter().flatten() {
            let (Some(id), Some(remaining)) = (v["id"].as_str(), v["remaining_fraction"].as_f64())
            else {
                continue;
            };
            let group_name = group["name"].as_str().filter(|s| !s.trim().is_empty());
            let group_name = group_name.unwrap_or_else(|| {
                if id.starts_with("gemini-") {
                    "Gemini"
                } else if id.starts_with("3p-") {
                    "Claude 与 GPT"
                } else {
                    "Antigravity"
                }
            });
            let (kind, period) = match v["window"].as_str() {
                Some("5h") => (LimitKind::Session, "5 小时"),
                Some("weekly") => (LimitKind::Weekly, "每周"),
                _ => (LimitKind::Other, v["name"].as_str().unwrap_or("额度")),
            };
            result.push(window(
                profile,
                now,
                kind,
                id,
                format!("{group_name} · {period}"),
                remaining * 100.0,
                iso_time(&v["reset_time"]),
            ));
        }
    }
    result
}

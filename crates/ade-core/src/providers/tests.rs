use super::*;
use tempfile::{tempdir, TempDir};
use ProviderKind::*;

fn config(provider: ProviderKind, mode: Mode) -> (TempDir, SessionConfig) {
    let tmp = tempdir().unwrap();
    let cwd = tmp.path().join("work tree");
    let isolated_home = tmp.path().join("账号 A & B");
    std::fs::create_dir(&cwd).unwrap();
    std::fs::create_dir(&isolated_home).unwrap();
    (
        tmp,
        SessionConfig {
            provider,
            mode,
            model: "model".into(),
            effort: None,
            cwd,
            isolated_home,
            native_session_id: None,
        },
    )
}

fn receive(p: &mut Protocol, v: Value) -> Vec<Effect> {
    p.receive_line(&v.to_string()).unwrap()
}
fn sent(effects: &[Effect]) -> &Value {
    effects
        .iter()
        .find_map(|e| {
            if let Effect::Send(v) = e {
                Some(v)
            } else {
                None
            }
        })
        .unwrap()
}
fn start(provider: ProviderKind, mode: Mode) -> Protocol {
    let (_tmp, c) = config(provider, mode);
    let mut p = Protocol::new(c).unwrap();
    assert!(p.prompt("early").is_err());
    assert_eq!(p.begin().unwrap().len(), 1);
    assert!(p.begin().is_err());
    p
}
fn codex_ready(mode: Mode) -> Protocol {
    let mut p = start(Codex, mode);
    let init = receive(
        &mut p,
        json!({"id":1,"result":{"userAgent":"codex/0.179.0"}}),
    );
    assert_eq!(sent(&init)["method"], "initialized");
    assert_eq!(sent(&init[1..])["method"], "thread/start");
    let (policy, sandbox, kind) = match mode {
        Mode::Ask => ("untrusted", "read-only", "readOnly"),
        Mode::Auto => ("never", "workspace-write", "workspaceWrite"),
        Mode::ReadOnly => ("never", "read-only", "readOnly"),
    };
    assert_eq!(sent(&init[1..])["params"]["sandbox"], sandbox);
    let out = receive(
        &mut p,
        json!({"id":2,"result":{"thread":{"id":"th"},"approvalPolicy":policy,"approvalsReviewer":"user","model":"model","sandbox":{"type":kind}}}),
    );
    assert!(out.contains(&Effect::Ready));
    assert_eq!(sent(&out)["method"], "account/rateLimits/read");
    p
}
fn codex_running(mode: Mode) -> Protocol {
    let mut p = codex_ready(mode);
    assert_eq!(sent(&p.prompt("hello").unwrap())["id"], 4);
    receive(&mut p, json!({"id":4,"result":{"turn":{"id":"t"}}}));
    p
}

#[test]
fn effort_flags_and_codex_turn_steer() {
    let (_t1, mut claude_cfg) = config(ClaudeCode, Mode::Auto);
    claude_cfg.effort = Some("high".into());
    let claude_spec = claude_cfg.spec_for(PathBuf::from("claude.exe"));
    let claude_args: Vec<_> = claude_spec
        .args
        .iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    let idx = claude_args.iter().position(|a| a == "--effort").unwrap();
    assert_eq!(claude_args[idx + 1], "high");

    claude_cfg.effort = Some("bogus".into());
    assert!(Protocol::new(claude_cfg).is_err());

    let (_t2, mut agy_cfg) = config(Antigravity, Mode::Auto);
    agy_cfg.effort = Some("high".into());
    let agy_spec = agy_cfg.spec_for(PathBuf::from("agy.exe"));
    assert!(!agy_spec.args.iter().any(|a| a == "--effort"));

    let (_t3, mut codex_cfg) = config(Codex, Mode::Auto);
    codex_cfg.effort = Some("xhigh".into());
    let mut p = Protocol::new(codex_cfg).unwrap();
    p.begin().unwrap();
    receive(
        &mut p,
        json!({"id":1,"result":{"userAgent":"codex/0.179.0"}}),
    );
    receive(
        &mut p,
        json!({"id":2,"result":{"thread":{"id":"th"},"approvalPolicy":"never","approvalsReviewer":"user","model":"model","sandbox":{"type":"workspaceWrite"}}}),
    );
    let started = p.prompt("hello").unwrap();
    assert_eq!(sent(&started)["method"], "turn/start");
    assert_eq!(sent(&started)["params"]["model"], "model");
    assert_eq!(sent(&started)["params"]["effort"], "xhigh");
    receive(&mut p, json!({"id":4,"result":{"turn":{"id":"t1"}}}));
    let steered = p.steer("focus tests").unwrap();
    assert_eq!(sent(&steered)["method"], "turn/steer");
    assert_eq!(sent(&steered)["params"]["expectedTurnId"], "t1");
    let steer_err = receive(
        &mut p,
        json!({"id":5,"error":{"code":-32000,"message":"cannot steer"}}),
    );
    assert!(steer_err
        .iter()
        .any(|e| matches!(e, Effect::Notice(m) if m.contains("插话"))));
    assert_eq!(p.phase, Phase::Running);
}
fn command(id: Value) -> Value {
    json!({"method":"item/commandExecution/requestApproval","id":id,"params":{"threadId":"th","turnId":"t","itemId":"one","command":"pnpm test","cwd":"C:/repo"}})
}

#[test]
fn rejects_unsafe_homes_modes_and_arguments() {
    let (_tmp, mut c) = config(ClaudeCode, Mode::ReadOnly);
    assert!(c.validate().is_err());
    c.provider = Antigravity;
    assert!(c.validate().is_err());
    c.provider = Codex;
    c.native_session_id = Some("--help".into());
    assert!(c.validate().is_err());
    c.native_session_id = None;
    c.isolated_home = c.cwd.clone();
    assert!(c.validate().is_err());
    c.isolated_home = "relative".into();
    assert!(c.validate().is_err());
}

#[test]
fn isolated_argv_and_environment() {
    for (provider, key) in [
        (Antigravity, "GEMINI_HOME"),
        (ClaudeCode, "CLAUDE_CONFIG_DIR"),
        (Codex, "CODEX_HOME"),
    ] {
        let (_tmp, c) = config(provider, Mode::Ask);
        let spec = c.spec_for(c.cwd.join("provider.exe"));
        for k in [key, "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
            assert_eq!(
                spec.env[std::ffi::OsStr::new(k)],
                c.isolated_home.as_os_str()
            );
        }
        assert!(spec
            .remove_env
            .iter()
            .any(|s| s.eq_ignore_ascii_case(std::ffi::OsStr::new("CARGO_MANIFEST_DIR"))));
        if provider == Antigravity {
            assert_eq!(spec.args[2], c.isolated_home.as_os_str());
            assert_eq!(
                spec.env[std::ffi::OsStr::new("AGY_ACP_FORCE_FILE_STORAGE")],
                "1"
            );
            assert!(!spec.args.iter().any(|s| s == "usage"));
        }
    }
}

#[test]
fn codex_approval_bound_to_turn_once_only() {
    let mut p = codex_running(Mode::Ask);
    let request = command(json!(7));
    let out = receive(&mut p, request.clone());
    assert!(
        matches!(&out[..],[Effect::Approval{id,detail,..}] if id==7 && detail["command"]=="pnpm test")
    );
    assert!(p.decide(&json!("7"), true).is_err());
    assert_eq!(
        sent(&p.decide(&json!(7), true).unwrap())["result"]["decision"],
        "accept"
    );
    assert!(p.decide(&json!(7), true).is_err());
    assert!(matches!(&receive(&mut p, request)[..], [Effect::Failed(_)]));
}

#[test]
fn codex_denies_escalation_and_foreign_turn() {
    for mode in [Mode::ReadOnly, Mode::Auto] {
        let mut p = codex_running(mode);
        assert_eq!(
            sent(&receive(&mut p, command(json!(7))))["result"]["decision"],
            "cancel"
        );
        assert!(p.decide(&json!(7), true).is_err());
    }
    let mut p = codex_running(Mode::Ask);
    let out = receive(
        &mut p,
        json!({"id":5,"method":"item/permissions/requestApproval","params":{"permissions":{"network":{"enabled":true}}}}),
    );
    assert_eq!(sent(&out)["result"]["permissions"], json!({}));
    let mut foreign = command(json!(8));
    foreign["params"]["turnId"] = json!("old");
    assert!(matches!(&receive(&mut p, foreign)[..], [Effect::Failed(_)]));
    assert!(p.decide(&json!(8), true).is_err());
}

#[test]
fn codex_rejects_file_change_with_diff_and_stops() {
    let mut p = codex_running(Mode::Ask);
    receive(
        &mut p,
        json!({"method":"item/started","params":{"threadId":"th","turnId":"t","item":{"id":"a","type":"fileChange","changes":[{"path":"foo.rs","diff":"+foo"}]}}}),
    );
    let out = receive(
        &mut p,
        json!({"id":"abc","method":"item/fileChange/requestApproval","params":{"threadId":"th","turnId":"t","itemId":"a"}}),
    );
    assert!(
        matches!(&out[..],[Effect::Approval{detail,..}] if detail["item"]["changes"][0]["diff"]=="+foo")
    );
    let out = p.decide(&json!("abc"), false).unwrap();
    assert_eq!(sent(&out)["result"]["decision"], "cancel");
    assert_eq!(sent(&out[1..])["method"], "turn/interrupt");
    let out = receive(
        &mut p,
        json!({"method":"turn/completed","params":{"threadId":"th","turn":{"id":"t","status":"interrupted"}}}),
    );
    assert!(out.contains(&Effect::Stopped { rejected: true }));
}

#[test]
fn codex_early_cancel_and_quota_failure_are_independent() {
    let mut p = codex_ready(Mode::Ask);
    assert!(matches!(
        &receive(&mut p, json!({"id":3,"error":{"message":"secret"}}))[..],
        [Effect::Notice(_)]
    ));
    p.prompt("hello").unwrap();
    assert!(p.interrupt().unwrap().is_empty());
    let out = receive(&mut p, json!({"id":4,"result":{"turn":{"id":"t"}}}));
    assert_eq!(sent(&out)["params"]["turnId"], "t");
    assert!(p.interrupt().is_err());
}

#[test]
fn codex_text_usage_completion_quota() {
    let mut p = codex_running(Mode::Ask);
    let delta = receive(
        &mut p,
        json!({"method":"item/agentMessage/delta","params":{"threadId":"th","turnId":"t","delta":"结果"}}),
    );
    assert_eq!(delta, [Effect::TextDelta("结果".into())]);
    let usage = receive(
        &mut p,
        json!({"method":"thread/tokenUsage/updated","params":{"threadId":"th","turnId":"t","tokenUsage":{"total":{"inputTokens":100,"cachedInputTokens":80,"outputTokens":20}}}}),
    );
    assert_eq!(
        usage,
        [Effect::Usage {
            scope: UsageScope::ThreadTotal,
            input: 100,
            cached: 80,
            output: 20,
            cost_usd: None
        }]
    );
    let quota = json!({"primary":{"usedPercent":42}});
    assert_eq!(
        receive(
            &mut p,
            json!({"method":"account/rateLimits/updated","params":{"rateLimits":quota}})
        ),
        [Effect::Quota(quota)]
    );
    let out = receive(
        &mut p,
        json!({"method":"turn/completed","params":{"threadId":"th","turn":{"id":"t","status":"completed"}}}),
    );
    assert!(out.contains(&Effect::Completed));
    assert!(p.prompt("next").is_ok());
}

#[test]
fn codex_resume_does_not_accept_changed_privileges() {
    let mut p = start(Codex, Mode::Ask);
    p.cfg.native_session_id = Some("old".into());
    let out = receive(&mut p, json!({"id":1,"result":{}}));
    assert_eq!(sent(&out[1..])["method"], "thread/resume");
    let out = receive(
        &mut p,
        json!({"id":2,"result":{"thread":{"id":"old"},"approvalPolicy":"untrusted","approvalsReviewer":"user","model":"model","sandbox":{"type":"workspaceWrite"}}}),
    );
    assert!(matches!(&out[..], [Effect::Failed(_)]));
    assert!(p.prompt("unsafe").is_err());
}

fn claude_running() -> Protocol {
    let mut p = start(ClaudeCode, Mode::Ask);
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"control_response","response":{"subtype":"success","request_id":"1","response":{}}})
        ),
        [Effect::Ready]
    );
    p.prompt("go").unwrap();
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"system","subtype":"init","session_id":"s"})
        ),
        [Effect::NativeSessionId("s".into())]
    );
    p
}

#[test]
fn claude_preserves_input_and_streams_once() {
    let mut p = claude_running();
    let input = json!({"command":"echo 你好","extra":[1,true]});
    receive(
        &mut p,
        json!({"type":"control_request","request_id":"abc","request":{"subtype":"can_use_tool","tool_name":"Bash","input":input}}),
    );
    let out = p.decide(&json!("abc"), true).unwrap();
    assert_eq!(sent(&out)["response"]["response"]["updatedInput"], input);
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}})
        ),
        [Effect::TextDelta("hi".into())]
    );
    let out = receive(
        &mut p,
        json!({"type":"result","subtype":"success","result":"hi","usage":{"input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4}}),
    );
    assert_eq!(
        out,
        [
            Effect::Usage {
                scope: UsageScope::Turn,
                input: 5,
                cached: 3,
                output: 4,
                cost_usd: None
            },
            Effect::Completed
        ]
    );
}

#[test]
fn claude_cancel_revokes_approval() {
    let mut p = claude_running();
    receive(
        &mut p,
        json!({"type":"control_request","request_id":"abc","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"path":"a"}}}),
    );
    let out = p.interrupt().unwrap();
    assert_eq!(sent(&out)["response"]["response"]["behavior"], "deny");
    assert_eq!(sent(&out[1..])["request"]["subtype"], "interrupt");
    assert!(p.decide(&json!("abc"), true).is_err());
}

#[test]
fn acp_auth_errors_redacted_and_no_fallback() {
    let mut p = start(Antigravity, Mode::Ask);
    let out = receive(
        &mut p,
        json!({"jsonrpc":"2.0","result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}},"id":1}),
    );
    assert_eq!(sent(&out)["method"], "session/new");
    let out = receive(
        &mut p,
        json!({"id":2,"error":{"code":-32000,"message":"secret"}}),
    );
    assert!(matches!(&out[..], [Effect::Failed(_)]));
    assert!(!format!("{out:?}").contains("secret"));
    assert!(p.prompt("go").is_err());
}

#[test]
fn acp_load_select_model_once_only_and_cancel() {
    let mut p = start(Antigravity, Mode::Ask);
    p.cfg.native_session_id = Some("native".into());
    let out = receive(
        &mut p,
        json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}),
    );
    assert_eq!(sent(&out)["method"], "session/load");
    let mode = receive(&mut p, json!({"id":2,"result":{}}));
    assert_eq!(sent(&mode)["params"]["modeId"], "default");
    let model = receive(&mut p, json!({"id":3,"result":{}}));
    assert_eq!(sent(&model)["params"]["modelId"], "model");
    assert!(receive(&mut p, json!({"id":4,"result":{}})).contains(&Effect::Ready));
    p.prompt("hi").unwrap();
    let mut request = json!({"id":9,"method":"session/request_permission","params":{"sessionId":"native","toolCall":{"title":"edit foo.rs"},"options":[{"kind":"allow_always","optionId":"always"},{"kind":"reject_once","optionId":"deny"}]}});
    assert_eq!(
        sent(&receive(&mut p, request.clone()))["result"]["outcome"]["outcome"],
        "cancelled"
    );
    request["id"] = json!(10);
    request["params"]["options"][0] = json!({"kind":"allow_once","optionId":"one"});
    receive(&mut p, request);
    let out = p.decide(&json!(10), false).unwrap();
    assert_eq!(sent(&out)["result"]["outcome"]["optionId"], "deny");
    assert_eq!(sent(&out[1..])["method"], "session/cancel");
    assert_eq!(
        receive(&mut p, json!({"id":5,"result":{"stopReason":"cancelled"}})),
        [Effect::Stopped { rejected: true }]
    );
}

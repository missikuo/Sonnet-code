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
            system_config: false,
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
        Mode::ReadOnly | Mode::Plan => ("never", "read-only", "readOnly"),
        Mode::FullAccess => ("never", "danger-full-access", "dangerFullAccess"),
    };
    assert_eq!(sent(&init[1..])["params"]["sandbox"], sandbox);
    assert_eq!(sent(&init[1..])["params"]["approvalPolicy"], policy);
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
fn codex_native_compaction_waits_for_provider_completion() {
    let mut p = codex_ready(Mode::ReadOnly);
    p.cfg.native_session_id = Some("th".into());
    let start = p.compact().unwrap();
    assert_eq!(sent(&start)["method"], "thread/compact/start");
    assert_eq!(sent(&start)["params"]["threadId"], "th");
    assert!(p.prompt("next").is_err());
    assert!(receive(&mut p, json!({"id":4,"result":{}})).is_empty());
    receive(
        &mut p,
        json!({"method":"turn/started","params":{"threadId":"th","turn":{"id":"c"}}}),
    );
    receive(
        &mut p,
        json!({"method":"item/completed","params":{
            "threadId":"th", "turnId":"c", "item":{"id":"i","type":"contextCompaction"}
        }}),
    );
    let done = receive(
        &mut p,
        json!({"method":"turn/completed","params":{
            "threadId":"th","turn":{"id":"c","status":"completed"}
        }}),
    );
    assert!(done.contains(&Effect::Compaction {
        completed: true,
        used: None
    }));
    assert_eq!(sent(&p.prompt("next").unwrap())["method"], "turn/start");
}

#[test]
fn effort_flags_and_codex_turn_steer() {
    let (_t1, mut pi_cfg) = config(Pi, Mode::Auto);
    pi_cfg.model = "deepseek/deepseek-flash".into();
    pi_cfg.effort = Some("high".into());
    let pi_spec = pi_cfg.spec_for(PathBuf::from("node.exe"));
    let pi_args: Vec<_> = pi_spec
        .args
        .iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    let idx = pi_args.iter().position(|a| a == "--thinking").unwrap();
    assert_eq!(pi_args[idx + 1], "high");
    let pidx = pi_args.iter().position(|a| a == "--provider").unwrap();
    assert_eq!(pi_args[pidx + 1], "deepseek");
    let midx = pi_args.iter().position(|a| a == "--model").unwrap();
    assert_eq!(pi_args[midx + 1], "deepseek-flash");

    pi_cfg.effort = Some("bogus".into());
    assert!(Protocol::new(pi_cfg).is_err());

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
    let (_tmp, mut c) = config(Pi, Mode::ReadOnly);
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
fn system_pi_config_keeps_user_environment() {
    let (_tmp, mut c) = config(Pi, Mode::Ask);
    c.system_config = true;
    assert!(c.validate().is_ok());
    let spec = c.spec_for(c.cwd.join("pi.exe"));
    assert_eq!(
        spec.env[std::ffi::OsStr::new("PI_CODING_AGENT_DIR")],
        c.isolated_home.as_os_str()
    );
    for k in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
        assert!(!spec.env.contains_key(std::ffi::OsStr::new(k)));
    }
    assert!(spec.remove_env.is_empty());
    c.provider = Codex;
    assert!(c.validate().is_err());
}

#[test]
fn pi_agent_dir_follows_pi_rules() {
    let home = std::path::PathBuf::from(if cfg!(windows) {
        r"C:\Users\me"
    } else {
        "/home/me"
    });
    assert_eq!(
        resolve_pi_agent_dir(None, Some(home.clone())),
        Some(home.join(".pi").join("agent"))
    );
    assert_eq!(
        resolve_pi_agent_dir(Some("".into()), Some(home.clone())),
        Some(home.join(".pi").join("agent"))
    );
    assert_eq!(
        resolve_pi_agent_dir(Some("~/pi-cfg".into()), Some(home.clone())),
        Some(home.join("pi-cfg"))
    );
    assert_eq!(
        resolve_pi_agent_dir(Some("~".into()), Some(home.clone())),
        Some(home.clone())
    );
    let absolute = home.join("custom");
    assert_eq!(
        resolve_pi_agent_dir(Some(absolute.clone().into()), None),
        Some(absolute)
    );
    assert_eq!(
        resolve_pi_agent_dir(Some("relative".into()), Some(home)),
        None
    );
    assert_eq!(resolve_pi_agent_dir(None, None), None);
}

#[test]
fn isolated_argv_and_environment() {
    for (provider, key) in [
        (Antigravity, "GEMINI_HOME"),
        (Pi, "PI_CODING_AGENT_DIR"),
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
fn codex_plan_uses_native_collaboration_and_separates_user_input() {
    let mut p = codex_ready(Mode::Plan);
    let prompt = p.prompt("计划").unwrap();
    assert_eq!(sent(&prompt)["params"]["collaborationMode"]["mode"], "plan");
    receive(&mut p, json!({"id":4,"result":{"turn":{"id":"t"}}}));
    let request = json!({
        "id":7,"method":"item/tool/requestUserInput",
        "params":{"threadId":"th","turnId":"t","itemId":"one","questions":[
            {"id":"target","header":"范围","question":"选哪个？","options":[{"label":"A","description":"第一个"}]}
        ]}
    });
    assert!(
        matches!(&receive(&mut p, request)[..], [Effect::UserInput { id, questions, .. }] if id == 7 && questions[0].id == "target")
    );
    assert!(p.decide(&json!(7), true).is_err());
    assert!(p.answer_input(&json!(7), BTreeMap::new()).is_err());
    let output = p
        .answer_input(
            &json!(7),
            BTreeMap::from([("target".into(), vec!["A".into()])]),
        )
        .unwrap();
    assert_eq!(
        sent(&output)["result"],
        json!({"answers":{"target":{"answers":["A"]}}})
    );
    assert!(p.answer_input(&json!(7), BTreeMap::new()).is_err());
    let plan = receive(
        &mut p,
        json!({"method":"item/completed","params":{"threadId":"th","turnId":"t","item":{"type":"plan","id":"one","text":"计划正文"}}}),
    );
    assert!(
        matches!(&plan[..], [Effect::ProposedPlan(text), Effect::Step { .. }] if text == "计划正文")
    );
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
        json!({"method":"thread/tokenUsage/updated","params":{"threadId":"th","turnId":"t","tokenUsage":{"total":{"inputTokens":100,"cachedInputTokens":80,"outputTokens":20,"reasoningOutputTokens":8}}}}),
    );
    assert_eq!(
        usage,
        [Effect::CodexUsage {
            total: TokenCounts {
                input: 100,
                cached: 80,
                output: 20,
                written: None,
                reasoning: Some(8),
            },
            last: None,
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

fn pi_running() -> Protocol {
    let mut p = start(Pi, Mode::Ask);
    assert_eq!(
        receive(
            &mut p,
            json!({"id":"1","type":"response","command":"get_state","success":true,"data":{"sessionId":"pi-session-1","model":{"contextWindow":200000}}})
        ),
        [
            Effect::NativeSessionId("pi-session-1".into()),
            Effect::Ready
        ]
    );
    let prompt = p.prompt("go").unwrap();
    assert_eq!(sent(&prompt)["type"], "prompt");
    assert_eq!(sent(&prompt)["message"], "go");
    p
}

#[test]
fn pi_streams_usage_context_and_steer() {
    let mut p = pi_running();
    let steered = p.steer("focus tests").unwrap();
    assert_eq!(sent(&steered)["type"], "prompt");
    assert_eq!(sent(&steered)["streamingBehavior"], "steer");
    let steer_id = sent(&steered)["id"].as_str().unwrap().to_owned();
    assert_eq!(
        receive(
            &mut p,
            json!({"id":steer_id,"type":"response","command":"prompt","success":true})
        ),
        [Effect::SteerResult(true)]
    );
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"hi"}})
        ),
        [Effect::TextDelta("hi".into())]
    );
    let end = receive(
        &mut p,
        json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hi"}],"usage":{"input":2,"cacheRead":3,"cacheWrite":1,"output":4,"totalTokens":10}}}),
    );
    assert!(end.contains(&Effect::Usage {
        scope: UsageScope::Turn,
        input: 2,
        cached: 3,
        output: 4,
        written: Some(1),
        reasoning: None,
    }));
    assert!(end.contains(&Effect::ContextUsage {
        used: 10,
        window: 200000,
    }));
    assert_eq!(
        receive(&mut p, json!({"type":"agent_end"})),
        [Effect::Completed]
    );
}

#[test]
fn pi_approval_question_cancel_and_compaction() {
    let mut p = pi_running();
    let req = json!({"type":"extension_ui_request","id":"c1","method":"confirm","title":"Allow bash?","message":"run ls"});
    assert!(matches!(&receive(&mut p, req)[..], [Effect::Approval { id, .. }] if id == "c1"));
    let allowed = p.decide(&json!("c1"), true).unwrap();
    assert_eq!(sent(&allowed)["type"], "extension_ui_response");
    assert_eq!(sent(&allowed)["confirmed"], true);

    let q = json!({"type":"extension_ui_request","id":"q1","method":"select","title":"Choose color","options":["Red","Blue"]});
    assert!(
        matches!(&receive(&mut p, q)[..], [Effect::UserInput { questions, .. }] if questions[0].options.len() == 2)
    );
    let cancelled = p.interrupt().unwrap();
    assert_eq!(sent(&cancelled)["type"], "extension_ui_response");
    assert_eq!(sent(&cancelled)["cancelled"], true);
    assert_eq!(sent(&cancelled[1..])["type"], "abort");
    assert_eq!(
        receive(&mut p, json!({"type":"agent_end","aborted":true})),
        [Effect::Stopped { rejected: false }]
    );

    let comp = p.compact().unwrap();
    assert_eq!(sent(&comp)["type"], "compact");
    receive(&mut p, json!({"type":"compaction_start"}));
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"compaction_end","result":{"tokensAfter":1234}})
        ),
        [Effect::Compaction {
            completed: true,
            used: Some(1234)
        }]
    );

    let comp2 = p.compact().unwrap();
    assert_eq!(sent(&comp2)["type"], "compact");
    receive(&mut p, json!({"type":"compaction_start"}));
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"compaction_end","aborted":false,"errorMessage":"Compaction failed: Nothing to compact (session too small)"})
        ),
        [Effect::Failed("当前会话内容过少，无需压缩")]
    );
}

#[test]
fn pi_waits_for_settled_when_agent_end_will_retry() {
    let mut p = pi_running();
    assert!(receive(&mut p, json!({"type":"agent_end","willRetry":true})).is_empty());
    assert_eq!(
        receive(&mut p, json!({"type":"agent_settled","aborted":false})),
        [Effect::Completed]
    );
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

#[test]
fn agy_paths_and_redacted_provider_failures() {
    let (_tmp, config) = config(ProviderKind::Antigravity, Mode::Ask);
    assert_eq!(agy_data_dir(&config.isolated_home), "antigravity-cli");
    std::fs::create_dir_all(config.isolated_home.join("antigravity-acp")).unwrap();
    assert_eq!(agy_data_dir(&config.isolated_home), "antigravity-acp");
    for (message, expected) in [
        ("token expired", "认证"),
        ("thread not found", "原生会话"),
        ("connection reset", "网络"),
        ("model_not_found", "模型"),
        ("overloaded", "服务繁忙"),
        ("usage_limit", "额度"),
        ("permission denied", "权限"),
    ] {
        let reason = failure_reason(&format!("{message} private-message"), "未分类");
        assert!(reason.starts_with(expected));
        assert!(!reason.contains("private-message"));
    }
}

#[test]
fn acp_quota_notice_does_not_complete_a_prompt_or_compaction() {
    for compact in [false, true] {
        let mut p = start(Antigravity, Mode::Ask);
        p.cfg.native_session_id = Some("native".into());
        receive(
            &mut p,
            json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}),
        );
        for id in 2..=4 {
            receive(&mut p, json!({"id":id,"result":{}}));
        }
        let update = |v: Value| json!({"method":"session/update","params":{"sessionId":"native","update":v}});
        receive(
            &mut p,
            update(
                json!({"sessionUpdate":"available_commands_update","availableCommands":[{"name":"compact"}]}),
            ),
        );
        if compact {
            p.compact().unwrap();
        } else {
            p.prompt("hello").unwrap();
        }
        for text in [
            "⚠️ Individual quota ",
            "reached. Please upgrade your subscription to increase your limits. Resets in 1h.",
        ] {
            receive(
                &mut p,
                update(
                    json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}),
                ),
            );
        }
        let out = receive(&mut p, json!({"id":5,"result":{"stopReason":"end_turn"}}));
        assert!(matches!(&out[..], [Effect::Failed(message)] if message.starts_with("额度已耗尽")));
    }
}

#[test]
fn codex_reasoning_summary_streams_and_falls_back() {
    let mut p = codex_running(Mode::Auto);
    let r = |d: &str| Effect::ReasoningDelta(d.into());
    assert_eq!(
        receive(
            &mut p,
            json!({"method":"item/reasoning/summaryTextDelta","params":{"threadId":"th","turnId":"t","itemId":"r1","delta":"先读","summaryIndex":0}})
        ),
        [r("先读")]
    );
    assert!(receive(
        &mut p,
        json!({"method":"item/reasoning/summaryPartAdded","params":{"threadId":"th","turnId":"t","itemId":"r1","summaryIndex":0}})
    )
    .is_empty());
    assert_eq!(
        receive(
            &mut p,
            json!({"method":"item/reasoning/summaryPartAdded","params":{"threadId":"th","turnId":"t","itemId":"r1","summaryIndex":1}})
        ),
        [r("\n\n")]
    );
    // 已流式的条目完成时不重复；未流式的条目用完成时的摘要补齐，并与前文分段。
    let done = receive(
        &mut p,
        json!({"method":"item/completed","params":{"threadId":"th","turnId":"t","item":{"id":"r1","type":"reasoning","summary":["先读"],"content":[]}}}),
    );
    assert!(!done.iter().any(|e| matches!(e, Effect::ReasoningDelta(_))));
    let done = receive(
        &mut p,
        json!({"method":"item/completed","params":{"threadId":"th","turnId":"t","item":{"id":"r2","type":"reasoning","summary":["再改","最后测"],"content":[]}}}),
    );
    assert_eq!(&done[..2], [r("\n\n"), r("再改\n\n最后测")]);
    // 原始推理不接（只在 show_raw_agent_reasoning 打开时下发）。
    assert!(receive(
        &mut p,
        json!({"method":"item/reasoning/textDelta","params":{"threadId":"th","turnId":"t","itemId":"r3","delta":"raw","contentIndex":0}})
    )
    .is_empty());
}

#[test]
fn acp_agent_thought_chunk_is_reasoning() {
    let mut p = start(Antigravity, Mode::Ask);
    receive(&mut p, json!({"id":1,"result":{"protocolVersion":1}}));
    receive(&mut p, json!({"id":2,"result":{"sessionId":"s"}}));
    receive(&mut p, json!({"id":3,"result":{}}));
    assert!(receive(&mut p, json!({"id":4,"result":{}})).contains(&Effect::Ready));
    p.prompt("hi").unwrap();
    assert_eq!(
        receive(
            &mut p,
            json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"想一下"}}}})
        ),
        [Effect::ReasoningDelta("想一下".into())]
    );
}

#[test]
fn pi_thinking_streams_and_message_end_fallback() {
    let mut p = pi_running();
    assert!(receive(
        &mut p,
        json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_start","contentIndex":0}})
    )
    .is_empty());
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":"嗯"}})
        ),
        [Effect::ReasoningDelta("嗯".into())]
    );
    receive(
        &mut p,
        json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_start","contentIndex":2}}),
    );
    assert_eq!(
        receive(
            &mut p,
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":2,"delta":"好"}})
        ),
        [
            Effect::ReasoningDelta("\n\n".into()),
            Effect::ReasoningDelta("好".into())
        ]
    );
    // 已流式推理时，message_end 不再补发。
    let end = receive(
        &mut p,
        json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"嗯"},{"type":"text","text":"ok"}]}}),
    );
    assert!(!end.iter().any(|e| matches!(e, Effect::ReasoningDelta(_))));

    let mut p = pi_running();
    let end = receive(
        &mut p,
        json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"secret","redacted":true},{"type":"thinking","thinking":"计划"},{"type":"text","text":"ok"}]}}),
    );
    assert_eq!(end[0], Effect::ReasoningDelta("计划".into()));
}

#[test]
fn codex_full_access_disables_sandbox_and_accepts_network() {
    // codex_ready 已断言请求 never + danger-full-access，并接受 dangerFullAccess 回执。
    let mut p = codex_ready(Mode::FullAccess);
    let mut p2 = start(Codex, Mode::FullAccess);
    p2.enable_child_commands();
    assert!(p2.child_commands);
    receive(&mut p2, json!({"id":1,"result":{}}));
    let out = receive(
        &mut p2,
        json!({"id":2,"result":{"thread":{"id":"th"},"approvalPolicy":"never","approvalsReviewer":"user","model":"model","sandbox":{"type":"dangerFullAccess","networkAccess":true}}}),
    );
    assert!(out.contains(&Effect::Ready));
    assert_eq!(sent(&p.prompt("hi").unwrap())["method"], "turn/start");
}

#[test]
fn codex_auto_still_rejects_network_or_full_access_sandbox() {
    for sandbox in [
        json!({"type":"workspaceWrite","networkAccess":true}),
        json!({"type":"dangerFullAccess"}),
    ] {
        let mut p = start(Codex, Mode::Auto);
        receive(&mut p, json!({"id":1,"result":{}}));
        let out = receive(
            &mut p,
            json!({"id":2,"result":{"thread":{"id":"th"},"approvalPolicy":"never","approvalsReviewer":"user","model":"model","sandbox":sandbox}}),
        );
        assert!(matches!(&out[..], [Effect::Failed(_)]));
    }
}

#[test]
fn acp_full_access_uses_auto_mode_and_allows_permissions() {
    let mut p = start(Antigravity, Mode::FullAccess);
    receive(
        &mut p,
        json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{}}}),
    );
    let mode = receive(&mut p, json!({"id":2,"result":{"sessionId":"s"}}));
    assert_eq!(sent(&mode[1..])["params"]["modeId"], "auto");
    receive(&mut p, json!({"id":3,"result":{}}));
    assert!(receive(&mut p, json!({"id":4,"result":{}})).contains(&Effect::Ready));
    p.prompt("hi").unwrap();
    let out = receive(
        &mut p,
        json!({"id":9,"method":"session/request_permission","params":{"sessionId":"s","toolCall":{"title":"rm foo"},"options":[{"kind":"allow_once","optionId":"yes"},{"kind":"reject_once","optionId":"no"}]}}),
    );
    assert_eq!(out.len(), 1);
    assert_eq!(sent(&out)["result"]["outcome"]["optionId"], "yes");
    assert!(p.decide(&json!(9), true).is_err());
}

#[test]
fn pi_full_access_auto_confirms() {
    let mut p = start(Pi, Mode::FullAccess);
    receive(
        &mut p,
        json!({"id":"1","type":"response","command":"get_state","success":true,"data":{"sessionId":"pi-session-1"}}),
    );
    p.prompt("go").unwrap();
    let out = receive(
        &mut p,
        json!({"type":"extension_ui_request","id":"c1","method":"confirm","title":"Allow bash?","message":"rm -rf build"}),
    );
    assert_eq!(out.len(), 1);
    assert_eq!(sent(&out)["confirmed"], true);
    assert!(p.decide(&json!("c1"), true).is_err());
}

#[test]
fn codex_dynamic_tools_share_one_array() {
    let thread_start = |mode: Mode, child: bool| {
        let mut p = start(Codex, mode);
        if child {
            p.enable_child_commands();
        }
        let out = receive(&mut p, json!({"id":1,"result":{}}));
        out.iter()
            .find_map(|e| match e {
                Effect::Send(v) if v["method"] == "thread/start" => Some(v["params"].clone()),
                _ => None,
            })
            .unwrap()
    };
    let names = |params: &Value| -> Vec<String> {
        params["dynamicTools"]
            .as_array()
            .map(|tools| {
                tools
                    .iter()
                    .map(|t| t["name"].as_str().unwrap().to_owned())
                    .collect()
            })
            .unwrap_or_default()
    };
    assert_eq!(names(&thread_start(Mode::Auto, true)), ["sonnet_subagent"]);
    assert_eq!(names(&thread_start(Mode::Plan, false)), ["sonnet_ask_user"]);
    // Plan 模式不开放委派；Ask 模式什么都不注入
    assert_eq!(names(&thread_start(Mode::Plan, true)), ["sonnet_ask_user"]);
    assert!(thread_start(Mode::Ask, false).get("dynamicTools").is_none());
}

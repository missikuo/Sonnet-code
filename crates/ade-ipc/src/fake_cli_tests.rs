//! 用假的 Codex app-server 跑完整的一轮，覆盖 `run_turn` 的主流程。
//!
//! 真实 CLI 的端到端测试（native_tests）需要本机订阅，CI 里全部 ignore；
//! 这里用一段 PowerShell 脚本模拟 app-server 的 JSON-RPC 对话，
//! 让 CI 能在每次提交时验证：启动进程 → 握手 → 流式文本 → 完成/失败 → 落库。

use super::*;
use tempfile::TempDir;

const FAKE_CODEX: &str = r#"
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$mode = $args[0]
function Send($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Depth 20 -Compress))
    [Console]::Out.Flush()
}
function Notify($method, $params) {
    Send @{ jsonrpc = '2.0'; method = $method; params = $params }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $msg = $line | ConvertFrom-Json
    if ($null -eq $msg.id -or $null -eq $msg.method) { continue }
    switch ($msg.method) {
        'initialize' {
            Send @{ jsonrpc = '2.0'; id = $msg.id; result = @{ userAgent = 'fake-codex' } }
        }
        'thread/start' {
            $sandbox = if ($msg.params.sandbox -eq 'workspace-write') { 'workspaceWrite' } else { 'readOnly' }
            Send @{ jsonrpc = '2.0'; id = $msg.id; result = @{
                thread = @{ id = 'th-1' }
                model = $msg.params.model
                approvalPolicy = $msg.params.approvalPolicy
                approvalsReviewer = 'user'
                sandbox = @{ type = $sandbox; networkAccess = $false }
            } }
        }
        'turn/start' {
            Send @{ jsonrpc = '2.0'; id = $msg.id; result = @{ turn = @{ id = 'turn-1' } } }
            Notify 'turn/started' @{ threadId = 'th-1'; turn = @{ id = 'turn-1' } }
            if ($mode -eq 'fail') {
                Notify 'turn/completed' @{ threadId = 'th-1'; turn = @{ id = 'turn-1'; status = 'failed'; error = @{ message = 'fake failure' } } }
            } else {
                Notify 'item/agentMessage/delta' @{ threadId = 'th-1'; turnId = 'turn-1'; itemId = 'm1'; delta = '你好，' }
                Notify 'item/agentMessage/delta' @{ threadId = 'th-1'; turnId = 'turn-1'; itemId = 'm1'; delta = '世界' }
                Notify 'turn/completed' @{ threadId = 'th-1'; turn = @{ id = 'turn-1'; status = 'completed' } }
            }
        }
        default {
            Send @{ jsonrpc = '2.0'; id = $msg.id; error = @{ code = -32601; message = 'unsupported in fake' } }
        }
    }
}
"#;

async fn run_fake_turn(mode: &str) -> Result<Task> {
    let root = TempDir::new()?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    super::tests::init_repo(&repo);
    let script = root.path().join("fake-codex.ps1");
    fs::write(&script, FAKE_CODEX)?;

    let svc = DesktopService::open(root.path().join("data"), None).await?;
    let mut cmd = CommandSpec::new("pwsh", &repo);
    cmd.args = vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-File".into(),
        script.clone().into_os_string(),
        mode.into(),
    ];
    *svc.inner.fake_cli.lock().unwrap() = Some(cmd);

    let ws = svc.open_workspace(repo.display().to_string()).await?;
    let account = svc
        .add_profile(
            Provider::Codex,
            "假 Codex".into(),
            vec!["fake-model".into()],
        )
        .await?;
    let task = svc.create_task(ws.id).await?;
    svc.send_prompt(SendInput {
        task_id: task.id,
        prompt: "打个招呼".into(),
        refs: Vec::new(),
        profile_id: account.id,
        model: "fake-model".into(),
        effort: None,
        mode: ApprovalMode::Auto,
        dir: TaskDir::Current,
        conflict: None,
    })
    .await?;

    let finished = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let current = svc.get_task(task.id).await?;
            if !current.state.is_live() {
                return Ok::<_, anyhow::Error>(current);
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    svc.shutdown().await;
    finished.context("假 Codex 轮次 60 秒内未结束")?
}

#[tokio::test]
async fn fake_codex_turn_streams_reply_and_completes() -> Result<()> {
    let task = run_fake_turn("ok").await?;
    let turn = task.turns.last().context("缺少轮次")?;
    assert_eq!(task.state, TaskState::Done, "错误：{:?}", turn.error);
    assert_eq!(turn.reply, "你好，世界");
    Ok(())
}

#[tokio::test]
async fn fake_codex_failed_turn_marks_task_failed() -> Result<()> {
    let task = run_fake_turn("fail").await?;
    let turn = task.turns.last().context("缺少轮次")?;
    assert_eq!(task.state, TaskState::Failed, "回复：{:?}", turn.reply);
    assert!(turn.error.is_some(), "失败轮次应记录错误原因");
    Ok(())
}

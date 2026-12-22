//! 用假的 Codex app-server 跑完整的一轮，覆盖 `run_turn` 的主流程。
//!
//! 真实 CLI 的端到端测试（native_tests）需要本机订阅，CI 里全部 ignore；
//! 这里用一段 PowerShell 脚本模拟 app-server 的 JSON-RPC 对话，
//! 让 CI 能在每次提交时验证：启动进程 → 握手 → 流式文本 → 审批 / 停止 → 完成或失败 → 落库。
//!
//! 场景（脚本第一个参数）：
//! - `ok`：直接回复「你好，世界」并完成
//! - `fail`：轮次以 failed 结束
//! - `approve`：先请求文件修改审批；批准后回复「已修改」并完成，拒绝则以 interrupted 结束
//! - `stop`：开始后一直等待，收到 turn/interrupt 后以 interrupted 结束

use super::*;
use tempfile::TempDir;

const FAKE_CODEX: &str = r#"
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$mode = $args[0]
$approvalId = 900
function Send($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Depth 20 -Compress))
    [Console]::Out.Flush()
}
function Notify($method, $params) {
    Send @{ jsonrpc = '2.0'; method = $method; params = $params }
}
function Delta($text) {
    Notify 'item/agentMessage/delta' @{ threadId = 'th-1'; turnId = 'turn-1'; itemId = 'm1'; delta = $text }
}
function Complete($status) {
    $turn = @{ id = 'turn-1'; status = $status }
    if ($status -eq 'failed') { $turn.error = @{ message = 'fake failure' } }
    Notify 'turn/completed' @{ threadId = 'th-1'; turn = $turn }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $msg = $line | ConvertFrom-Json
    if ($null -eq $msg.id) { continue }
    if ($null -eq $msg.method) {
        # 客户端对我们发起的请求的回复：只关心审批结果。
        if ($msg.id -eq $approvalId) {
            if ($msg.result.decision -eq 'accept') {
                Delta '已修改'
                Complete 'completed'
            } else {
                Complete 'interrupted'
            }
        }
        continue
    }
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
            switch ($mode) {
                'fail' { Complete 'failed' }
                'approve' {
                    $item = @{ type = 'fileChange'; id = 'fc-1'; changes = @(@{ path = 'a.txt'; diff = "-base`n+changed`n" }) }
                    Notify 'item/started' @{ threadId = 'th-1'; turnId = 'turn-1'; item = $item }
                    Send @{ jsonrpc = '2.0'; id = $approvalId; method = 'item/fileChange/requestApproval'; params = @{
                        threadId = 'th-1'; turnId = 'turn-1'; itemId = 'fc-1'
                    } }
                }
                'stop' { }
                default {
                    Delta '你好，'
                    Delta '世界'
                    Complete 'completed'
                }
            }
        }
        'turn/interrupt' {
            Send @{ jsonrpc = '2.0'; id = $msg.id; result = @{} }
            Complete 'interrupted'
        }
        default {
            Send @{ jsonrpc = '2.0'; id = $msg.id; error = @{ code = -32601; message = 'unsupported in fake' } }
        }
    }
}
"#;

struct FakeRun {
    _root: TempDir,
    svc: DesktopService,
    task_id: Uuid,
}

impl FakeRun {
    async fn start(scenario: &str, mode: ApprovalMode) -> Result<Self> {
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
            script.into_os_string(),
            scenario.into(),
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
            mode,
            dir: TaskDir::Current,
            conflict: None,
        })
        .await?;
        Ok(Self {
            _root: root,
            svc,
            task_id: task.id,
        })
    }

    /// 轮询直到满足条件，最多 60 秒。
    async fn wait_until(&self, what: &str, done: impl Fn(&Task) -> bool) -> Result<Task> {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let task = self.svc.get_task(self.task_id).await?;
                if done(&task) {
                    return Ok::<_, anyhow::Error>(task);
                }
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .with_context(|| format!("60 秒内未等到：{what}"))?
    }

    async fn wait_finished(&self) -> Result<Task> {
        self.wait_until("轮次结束", |task| !task.state.is_live())
            .await
    }

    async fn finish(self) {
        self.svc.shutdown().await;
    }
}

#[tokio::test]
async fn fake_codex_turn_streams_reply_and_completes() -> Result<()> {
    let run = FakeRun::start("ok", ApprovalMode::Auto).await?;
    let task = run.wait_finished().await;
    run.finish().await;
    let task = task?;
    let turn = task.turns.last().context("缺少轮次")?;
    assert_eq!(task.state, TaskState::Done, "错误：{:?}", turn.error);
    assert_eq!(turn.reply, "你好，世界");
    Ok(())
}

#[tokio::test]
async fn fake_codex_failed_turn_marks_task_failed() -> Result<()> {
    let run = FakeRun::start("fail", ApprovalMode::Auto).await?;
    let task = run.wait_finished().await;
    run.finish().await;
    let task = task?;
    let turn = task.turns.last().context("缺少轮次")?;
    assert_eq!(task.state, TaskState::Failed, "回复：{:?}", turn.reply);
    assert!(turn.error.is_some(), "失败轮次应记录错误原因");
    Ok(())
}

#[tokio::test]
async fn fake_codex_approval_allow_resumes_turn() -> Result<()> {
    let run = FakeRun::start("approve", ApprovalMode::Ask).await?;
    let result = async {
        let waiting = run
            .wait_until("文件修改审批", |task| {
                task.turns.last().is_some_and(|t| t.approval.is_some())
            })
            .await?;
        assert_eq!(waiting.state, TaskState::Ask);
        let turn = waiting.turns.last().context("缺少轮次")?;
        let request = turn.approval.as_ref().context("缺少审批")?;
        run.svc
            .decide_approval(
                run.task_id,
                turn.id,
                request.id.clone(),
                ApprovalDecision::AllowOnce,
            )
            .await?;
        run.wait_finished().await
    }
    .await;
    run.finish().await;
    let task = result?;
    let turn = task.turns.last().context("缺少轮次")?;
    assert_eq!(task.state, TaskState::Done, "错误：{:?}", turn.error);
    assert_eq!(turn.reply, "已修改");
    assert!(turn.approval.is_none(), "审批完成后不应残留待审批请求");
    Ok(())
}

#[tokio::test]
async fn fake_codex_stop_interrupts_running_turn() -> Result<()> {
    let run = FakeRun::start("stop", ApprovalMode::Auto).await?;
    let result = async {
        let running = run
            .wait_until("轮次运行", |task| task.state == TaskState::Run)
            .await?;
        let turn_id = running.turns.last().context("缺少轮次")?.id;
        // 等握手完成、turn/start 发出后再停，覆盖「运行中停止」而不是「启动前取消」。
        sleep(Duration::from_secs(2)).await;
        run.svc.stop_turn(run.task_id, turn_id).await?;
        run.wait_finished().await
    }
    .await;
    run.finish().await;
    let task = result?;
    assert_eq!(task.state, TaskState::Stop);
    Ok(())
}

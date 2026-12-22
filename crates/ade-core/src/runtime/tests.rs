use super::*;
use serde_json::json;
use std::{
    fs,
    io::Read,
    os::windows::io::{AsRawHandle, FromRawHandle},
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    time::timeout,
};
use windows::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
};

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "sonnet 终端 {}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn script(&self, script: &str) -> CommandSpec {
        fs::write(self.0.join("test.ps1"), script).unwrap();
        let mut spec = CommandSpec::new("pwsh", &self.0);
        spec.args = ["-NoProfile", "-NonInteractive", "-File", "test.ps1"]
            .map(Into::into)
            .into();
        spec
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[tokio::test]
async fn json_and_streams() -> Result<()> {
    let cwd = Temp::new();
    let mut spec = cwd.script(
        r#"
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::WriteLine($env:SONNET_TEST)
[Console]::WriteLine($pwd.Path)
[Console]::WriteLine($args[0])
while ($null -ne ($line = [Console]::ReadLine())) { [Console]::WriteLine($line) }
[Console]::Error.WriteLine('diagnostic')
exit 17
"#,
    );
    let arg = r#"a \"$env:PATH & ; 目录\"#;
    spec.args.push(arg.into());
    spec.env.insert("SONNET_TEST".into(), "测试".into());
    let Cli {
        mut session,
        mut stdin,
        mut stdout,
        mut stderr,
    } = Cli::spawn(&spec)?;
    let value = json!({"text": "多行\n文字"});
    stdin.send(&value).await?;
    stdin.send(&json!(42)).await?;
    drop(stdin);
    let mut out = String::new();
    let mut err = String::new();
    let (code, out_result, err_result) = timeout(Duration::from_secs(15), async {
        tokio::join!(
            session.wait(),
            stdout.read_to_string(&mut out),
            stderr.read_to_string(&mut err)
        )
    })
    .await?;
    out_result?;
    err_result?;
    assert_eq!(code?, 17, "{err}");
    let lines = out.lines().collect::<Vec<_>>();
    assert_eq!(lines.len(), 5, "{out}");
    // %TEMP% 可能是 8.3 短路径（如 RUNNER~1），而 PowerShell 报告长路径；按文件身份比较。
    assert_eq!(fs::canonicalize(lines[1])?, fs::canonicalize(&cwd.0)?);
    assert_eq!(
        [lines[0], lines[2], lines[3], lines[4]],
        ["测试", arg, value.to_string().as_str(), "42"]
    );
    assert_eq!(err.trim(), "diagnostic");
    Ok(())
}

fn observe(pid: u32) -> Result<OwnedHandle> {
    unsafe {
        Ok(OwnedHandle::from_raw_handle(
            OpenProcess(PROCESS_SYNCHRONIZE, false, pid)?.0,
        ))
    }
}

fn stopped(process: &OwnedHandle) {
    assert_eq!(
        unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 5000) },
        WAIT_OBJECT_0
    );
}

const TREE: &str = r#"
$p = Start-Process -FilePath "$PSHOME\pwsh.exe" -ArgumentList '-NoProfile -NonInteractive -Command Start-Sleep 60' -NoNewWindow -PassThru
[Console]::WriteLine($p.Id)
[void][Console]::ReadLine()
"#;

#[tokio::test]
async fn job_isolation_and_drop() -> Result<()> {
    let cwd = Temp::new();
    let spec = cwd.script(TREE);
    let mut first = Cli::spawn(&spec)?;
    let second = Cli::spawn(&spec)?;
    let other = observe(second.session.pid())?;
    let mut lines = BufReader::new(first.stdout).lines();
    let pid = timeout(Duration::from_secs(15), lines.next_line())
        .await??
        .context("missing pid")?
        .parse()?;
    let child = observe(pid)?;
    first.session.cancellation().cancel();
    timeout(Duration::from_secs(5), first.session.wait()).await??;
    stopped(&child);
    assert_eq!(
        unsafe { WaitForSingleObject(HANDLE(other.as_raw_handle()), 0) },
        WAIT_TIMEOUT
    );
    let _token = second.session.cancellation();
    drop(second);
    stopped(&other);
    Ok(())
}

#[tokio::test]
async fn root_exit_reaps_descendants_before_pipe_eof() -> Result<()> {
    let cwd = Temp::new();
    let mut cli = Cli::spawn(&cwd.script(TREE))?;
    let mut lines = BufReader::new(cli.stdout).lines();
    let pid = timeout(Duration::from_secs(15), lines.next_line())
        .await??
        .context("missing pid")?
        .parse()?;
    let child = observe(pid)?;
    cli.stdin.send(&json!(true)).await?;
    assert!(timeout(Duration::from_secs(5), lines.next_line())
        .await??
        .is_none());
    stopped(&child);
    assert_eq!(cli.session.wait().await?, 0);
    Ok(())
}

#[test]
fn invalid_launch_is_rejected() {
    let cwd = Temp::new();
    let mut spec = CommandSpec::new("pwsh", cwd.0.join("missing"));
    assert!(Cli::spawn(&spec).is_err());
    assert!(Terminal::spawn(&spec, PtySize::default()).is_err());
    spec.cwd = cwd.0.clone();
    spec.args.push("arg\0ument".into());
    assert!(Cli::spawn(&spec).is_err());
}

#[tokio::test]
async fn terminal_round_trip_and_cleanup() -> Result<()> {
    let cwd = Temp::new();
    let report = r#"
[IO.File]::WriteAllText((Join-Path $pwd 'pid'), [string]$p.Id)
[IO.File]::WriteAllText((Join-Path $pwd 'size'), "$([Console]::WindowWidth)x$([Console]::WindowHeight)")
[Console]::WriteLine('READY123')
"#;
    fs::write(
        cwd.0.join("test.ps1"),
        TREE.replace("[Console]::WriteLine($p.Id)", report),
    )?;
    let mut terminal = Terminal::powershell(&cwd.0, PtySize::default())?;
    terminal.resize(PtySize {
        cols: 120,
        rows: 32,
        ..Default::default()
    })?;
    let mut reader = terminal.take_reader()?;
    let (tx, rx) = oneshot::channel();
    let read = std::thread::spawn(move || {
        let mut tx = Some(tx);
        let mut output = Vec::new();
        let mut buf = [0; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            output.extend_from_slice(&buf[..n]);
            if output.windows(8).any(|s| s == b"READY123") {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(());
                }
            }
        }
        output
    });
    terminal.writer.write_all(b"./test.ps1\r")?;
    let ready = timeout(Duration::from_secs(15), rx).await;
    if !matches!(ready, Ok(Ok(()))) {
        terminal.close();
        panic!("terminal did not report ready");
    }
    assert_eq!(fs::read_to_string(cwd.0.join("size"))?, "120x32");
    let child = observe(fs::read_to_string(cwd.0.join("pid"))?.parse()?)?;
    terminal.close();
    timeout(Duration::from_secs(5), terminal.session.wait()).await??;
    stopped(&child);
    read.join().unwrap();
    Ok(())
}

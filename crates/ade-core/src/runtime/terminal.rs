use super::{launch, CommandSpec, PtySize, Session};
use anyhow::{ensure, Context, Result};
use portable_pty::MasterPty;
use std::{
    io::{pipe, PipeReader, PipeWriter, Read, Write},
    os::windows::io::AsRawHandle,
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
};
use windows::Win32::{
    Foundation::HANDLE,
    System::Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON},
};

pub struct Terminal {
    pub session: Session,
    reader: Option<Box<dyn Read + Send>>,
    pub writer: Box<dyn Write + Send>,
    master: Weak<Console>,
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|path_var| {
        std::env::split_paths(&path_var)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|p| p.is_file())
    })
}

fn git_bash_path() -> Option<PathBuf> {
    for candidate in [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files\Git\usr\bin\bash.exe",
    ] {
        let p = PathBuf::from(candidate);
        if p.is_file() {
            return Some(p);
        }
    }
    find_on_path("bash.exe")
}

pub fn available_shells() -> Vec<String> {
    let mut out = Vec::new();
    if find_on_path("pwsh.exe").is_some() {
        out.push("pwsh".into());
    }
    out.push("powershell".into());
    out.push("cmd".into());
    if git_bash_path().is_some() {
        out.push("git-bash".into());
    }
    out
}

fn powershell_program() -> &'static str {
    if find_on_path("pwsh.exe").is_some() {
        "pwsh.exe"
    } else {
        "powershell.exe"
    }
}

impl Terminal {
    pub fn powershell(cwd: impl Into<PathBuf>, size: PtySize) -> Result<Self> {
        Self::spawn_shell(None, cwd, size)
    }

    pub fn spawn_shell(
        shell: Option<&str>,
        cwd: impl Into<PathBuf>,
        size: PtySize,
    ) -> Result<Self> {
        let spec = match shell.unwrap_or("default") {
            "pwsh" => {
                let mut s = CommandSpec::new("pwsh.exe", cwd);
                s.args = vec!["-NoLogo".into(), "-NoProfile".into()];
                s
            }
            "powershell" => {
                let mut s = CommandSpec::new("powershell.exe", cwd);
                s.args = vec!["-NoLogo".into(), "-NoProfile".into()];
                s
            }
            "cmd" => CommandSpec::new("cmd.exe", cwd),
            "git-bash" => {
                let exe = git_bash_path().context("未检测到 Git Bash")?;
                let mut s = CommandSpec::new(exe, cwd);
                s.args = vec!["--login".into(), "-i".into()];
                s
            }
            _ => {
                let mut s = CommandSpec::new(powershell_program(), cwd);
                s.args = vec!["-NoLogo".into(), "-NoProfile".into()];
                s
            }
        };
        Self::spawn(&spec, size)
    }

    pub fn spawn(spec: &CommandSpec, size: PtySize) -> Result<Self> {
        let mut console = Console::open(size)?;
        let reader = Some(console.try_clone_reader()?);
        console.reader.take();
        let writer = console.take_writer()?;
        let console = Arc::new(console);
        let master = Arc::downgrade(&console);
        let session = launch::spawn(spec, launch::Io::Pty(console))?;
        Ok(Self {
            session,
            reader,
            writer,
            master,
        })
    }

    pub fn take_reader(&mut self) -> Result<Box<dyn Read + Send>> {
        self.reader.take().context("reader already taken")
    }

    pub fn resize(&self, size: PtySize) -> Result<()> {
        self.master
            .upgrade()
            .context("terminal closed")?
            .resize(size)
    }

    pub fn close(&self) {
        self.session.cancel();
    }
}

fn dimensions(size: PtySize) -> Result<COORD> {
    ensure!(size.rows > 0 && size.cols > 0, "empty terminal dimensions");
    Ok(COORD {
        X: size.cols.try_into()?,
        Y: size.rows.try_into()?,
    })
}

// portable-pty's stock slave cannot add JOB_LIST to its CreateProcessW call.
pub(super) struct Console {
    pub handle: HPCON,
    size: Mutex<PtySize>,
    reader: Option<PipeReader>,
    writer: Mutex<Option<PipeWriter>>,
}

impl Console {
    fn open(size: PtySize) -> Result<Self> {
        let (input, writer) = pipe()?;
        let (reader, output) = pipe()?;
        let handle = unsafe {
            CreatePseudoConsole(
                dimensions(size)?,
                HANDLE(input.as_raw_handle()),
                HANDLE(output.as_raw_handle()),
                0,
            )?
        };
        Ok(Self {
            handle,
            size: Mutex::new(size),
            reader: Some(reader),
            writer: Mutex::new(Some(writer)),
        })
    }
}

impl MasterPty for Console {
    fn resize(&self, size: PtySize) -> Result<()> {
        let mut current = self.size.lock().unwrap_or_else(|e| e.into_inner());
        unsafe { ResizePseudoConsole(self.handle, dimensions(size)?)? };
        *current = size;
        Ok(())
    }

    fn get_size(&self) -> Result<PtySize> {
        Ok(*self.size.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn try_clone_reader(&self) -> Result<Box<dyn Read + Send>> {
        Ok(Box::new(
            self.reader
                .as_ref()
                .context("reader already taken")?
                .try_clone()?,
        ))
    }

    fn take_writer(&self) -> Result<Box<dyn Write + Send>> {
        Ok(Box::new(
            self.writer
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
                .context("writer already taken")?,
        ))
    }
}

impl Drop for Console {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.handle) };
    }
}

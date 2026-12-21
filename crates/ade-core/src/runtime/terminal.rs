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

fn powershell_program() -> &'static str {
    let found_pwsh = std::env::var_os("PATH").is_some_and(|path_var| {
        std::env::split_paths(&path_var)
            .filter(|dir| dir.is_absolute())
            .any(|dir| dir.join("pwsh.exe").is_file())
    });
    if found_pwsh {
        "pwsh.exe"
    } else {
        "powershell.exe"
    }
}

impl Terminal {
    pub fn powershell(cwd: impl Into<PathBuf>, size: PtySize) -> Result<Self> {
        let mut spec = CommandSpec::new(powershell_program(), cwd);
        spec.args = vec!["-NoLogo".into(), "-NoProfile".into()];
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

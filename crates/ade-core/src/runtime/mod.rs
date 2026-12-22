#![cfg(windows)]

mod launch;
mod terminal;

use anyhow::{Context, Result};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    ffi::OsString,
    io::{pipe, PipeReader, PipeWriter},
    os::windows::io::OwnedHandle,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::{fs::File, io::AsyncWriteExt, sync::oneshot};

pub use portable_pty::PtySize;
pub use terminal::{available_shells, Terminal};

#[derive(Clone)]
pub struct CommandSpec {
    pub program: PathBuf,
    pub cwd: PathBuf,
    pub args: Vec<OsString>,
    pub env: BTreeMap<OsString, OsString>,
    pub remove_env: Vec<OsString>,
}

impl CommandSpec {
    pub fn new(program: impl Into<PathBuf>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            cwd: cwd.into(),
            args: Vec::new(),
            env: BTreeMap::new(),
            remove_env: Vec::new(),
        }
    }
}

#[derive(Clone)]
pub struct Cancellation(Arc<Mutex<Option<OwnedHandle>>>);

impl Cancellation {
    pub fn cancel(&self) {
        self.0.lock().unwrap_or_else(|err| err.into_inner()).take();
    }
}

pub struct Session {
    pid: u32,
    job: Cancellation,
    exit: Option<oneshot::Receiver<Result<u32>>>,
}

impl Session {
    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn cancellation(&self) -> Cancellation {
        self.job.clone()
    }

    pub fn cancel(&self) {
        self.job.cancel();
    }

    pub async fn wait(&mut self) -> Result<u32> {
        let result = self
            .exit
            .as_mut()
            .context("exit status already collected")?
            .await;
        self.exit = None;
        result.context("process monitor stopped")?
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.cancel();
    }
}

pub struct JsonInput(File);

impl JsonInput {
    pub async fn send(&mut self, value: &Value) -> Result<()> {
        let mut line = serde_json::to_vec(value)?;
        line.push(b'\n');
        self.write_line(&line).await
    }

    pub async fn write_line(&mut self, line: &[u8]) -> Result<()> {
        self.0.write_all(line).await?;
        self.0.flush().await?;
        Ok(())
    }
}

pub struct Cli {
    pub session: Session,
    pub stdin: JsonInput,
    pub stdout: File,
    pub stderr: File,
}

impl Cli {
    pub fn spawn(spec: &CommandSpec) -> Result<Self> {
        let (input, stdin) = pipe()?;
        let (stdout, output) = pipe()?;
        let (stderr, error) = pipe()?;
        let session = launch::spawn(spec, launch::Io::Pipes(input, output, error))?;
        Ok(Self {
            session,
            stdin: JsonInput(async_writer(stdin)),
            stdout: async_reader(stdout),
            stderr: async_reader(stderr),
        })
    }
}

fn async_writer(pipe: PipeWriter) -> File {
    File::from_std(OwnedHandle::from(pipe).into())
}

fn async_reader(pipe: PipeReader) -> File {
    File::from_std(OwnedHandle::from(pipe).into())
}

#[cfg(test)]
mod tests;

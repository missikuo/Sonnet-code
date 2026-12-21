use super::{terminal::Console, Cancellation, CommandSpec, Session};
use anyhow::{ensure, Context, Result};
use std::{
    collections::BTreeMap,
    env,
    ffi::{OsStr, OsString},
    io::{PipeReader, PipeWriter},
    mem::{size_of, size_of_val},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
};
use tokio::sync::oneshot;
use windows::{
    core::{PCWSTR, PWSTR},
    Win32::{
        Foundation::*,
        System::{JobObjects::*, Threading::*},
    },
};

pub(super) enum Io {
    Pipes(PipeReader, PipeWriter, PipeWriter),
    Pty(Arc<Console>),
}

fn wide(value: &OsStr) -> Result<Vec<u16>> {
    let mut units: Vec<_> = value.encode_wide().collect();
    ensure!(!units.contains(&0), "embedded NUL");
    units.push(0);
    Ok(units)
}

fn executable(spec: &CommandSpec) -> Result<PathBuf> {
    let mut path = spec.program.clone();
    ensure!(path.file_name().is_some(), "missing executable");
    if path.extension().is_none() {
        path.set_extension("exe");
    }
    ensure!(
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")),
        "expected a Windows executable"
    );
    if path.is_absolute() {
        return Ok(path);
    }
    ensure!(
        path.components().count() == 1,
        "use an absolute executable path or a PATH name"
    );
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&path))
        .find(|file| file.is_file())
        .context("executable not found on PATH")
}

fn command_line(program: &[u16], args: &[OsString]) -> Result<Vec<u16>> {
    const QUOTE: u16 = b'"' as u16;
    const SLASH: u16 = b'\\' as u16;
    ensure!(!program.contains(&QUOTE), "invalid executable path");
    let mut line = vec![QUOTE];
    line.extend_from_slice(&program[..program.len() - 1]);
    line.push(QUOTE);
    for arg in args {
        line.extend([32, QUOTE]);
        let mut slashes = 0;
        for unit in arg.encode_wide() {
            ensure!(unit != 0, "embedded NUL in argument");
            if unit == QUOTE {
                line.extend(std::iter::repeat_n(SLASH, slashes + 1));
            }
            slashes = if unit == SLASH { slashes + 1 } else { 0 };
            line.push(unit);
        }
        line.extend(std::iter::repeat_n(SLASH, slashes));
        line.push(QUOTE);
    }
    line.push(0);
    Ok(line)
}

fn environment(spec: &CommandSpec) -> Result<Vec<u16>> {
    let mut vars = BTreeMap::new();
    for key in [
        "SystemRoot",
        "SystemDrive",
        "windir",
        "ComSpec",
        "Path",
        "PATHEXT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ALLUSERSPROFILE",
        "CommonProgramFiles",
        "CommonProgramFiles(x86)",
        "CommonProgramW6432",
        "PUBLIC",
        "USERNAME",
        "USERDOMAIN",
        "USERDOMAIN_ROAMINGPROFILE",
        "COMPUTERNAME",
        "HOMEDRIVE",
        "HOMEPATH",
        "OS",
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "NODE_EXTRA_CA_CERTS",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "PNPM_HOME",
        "NPM_CONFIG_REGISTRY",
        "GOPATH",
        "VIRTUAL_ENV",
        "CONDA_PREFIX",
        "UV_CACHE_DIR",
    ] {
        if let Some(value) = env::var_os(key) {
            vars.insert(key.to_uppercase(), (OsString::from(key), value));
        }
    }
    for key in &spec.remove_env {
        if let Some(name) = key.to_str() {
            vars.remove(&name.to_uppercase());
        }
    }
    for (key, value) in &spec.env {
        let name = key.to_str().context("invalid environment name")?;
        ensure!(
            !name.is_empty() && !name.contains('='),
            "invalid environment name"
        );
        vars.insert(name.to_uppercase(), (key.clone(), value.clone()));
    }
    let mut block = Vec::new();
    for (mut key, value) in vars.into_values() {
        key.push("=");
        key.push(value);
        block.extend(wide(&key)?);
    }
    block.push(0);
    Ok(block)
}

struct Attributes(Vec<usize>);

impl Attributes {
    fn new(count: u32) -> Result<Self> {
        let mut bytes = 0;
        unsafe {
            let _ = InitializeProcThreadAttributeList(None, count, None, &mut bytes);
            ensure!(bytes != 0, "missing attribute list size");
            let mut data = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            InitializeProcThreadAttributeList(
                Some(LPPROC_THREAD_ATTRIBUTE_LIST(data.as_mut_ptr().cast())),
                count,
                None,
                &mut bytes,
            )?;
            Ok(Self(data))
        }
    }

    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        LPPROC_THREAD_ATTRIBUTE_LIST(self.0.as_mut_ptr().cast())
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.ptr()) };
    }
}

fn new_job() -> Result<OwnedHandle> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        let handle = CreateJobObjectW(None, PCWSTR::null())?;
        let owner = OwnedHandle::from_raw_handle(handle.0);
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        Ok(owner)
    }
}

fn is_reparse_point(path: &std::path::Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 != 0)
}

pub(super) fn spawn(spec: &CommandSpec, io: Io) -> Result<Session> {
    ensure!(
        spec.cwd.is_absolute(),
        "expected an absolute working directory"
    );
    let cwd = wide(spec.cwd.as_os_str())?;
    let exe = executable(spec)?;
    let program = wide(exe.as_os_str())?;
    let command = command_line(&program, &spec.args)?;
    let env = environment(spec)?;
    let mut owner = new_job()?;
    // Windows Store app execution aliases (reparse points under WindowsApps) can leak or
    // reject PROC_THREAD_ATTRIBUTE_JOB_LIST across sibling launches; keep their primary thread
    // suspended until explicitly assigned to their isolated job object.
    let (process, pid) = if is_reparse_point(&exe) {
        create(&io, &program, &command, &env, &cwd, &owner, false)?
    } else {
        create(&io, &program, &command, &env, &cwd, &owner, true).or_else(|err| {
            if err
                .downcast_ref::<windows::core::Error>()
                .is_some_and(|e| e.code() == ERROR_ACCESS_DENIED.to_hresult())
            {
                owner = new_job()?;
                create(&io, &program, &command, &env, &cwd, &owner, false)
            } else {
                Err(err)
            }
        })?
    };
    let console = match io {
        Io::Pty(console) => Some(console),
        Io::Pipes(..) => None,
    };
    let job = Cancellation(Arc::new(Mutex::new(Some(owner))));
    let (sender, exit) = oneshot::channel();
    let cleanup = job.clone();
    let keep_alive = console.clone();
    thread::Builder::new()
        .name("sonnet-job".into())
        .spawn(move || {
            let result = wait(process);
            cleanup.cancel();
            let _ = sender.send(result);
            drop(keep_alive);
        })?;
    Ok(Session {
        pid,
        job,
        exit: Some(exit),
    })
}

fn create(
    io: &Io,
    program: &[u16],
    command: &[u16],
    env: &[u16],
    cwd: &[u16],
    owner: &OwnedHandle,
    atomic: bool,
) -> Result<(OwnedHandle, u32)> {
    let mut command = command.to_vec();
    let job = HANDLE(owner.as_raw_handle());
    let handles;
    let mut attributes = Attributes::new(if atomic { 2 } else { 1 })?;
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of_val(&startup) as u32;
    startup.lpAttributeList = attributes.ptr();
    let mut info = PROCESS_INFORMATION::default();
    let mut flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT;
    // Atomic assignment covers immediate grandchildren and host death during launch.
    let process = unsafe {
        if atomic {
            UpdateProcThreadAttribute(
                attributes.ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                Some((&raw const job).cast()),
                size_of_val(&job),
                None,
                None,
            )?;
        } else {
            flags |= CREATE_SUSPENDED;
        }
        match io {
            Io::Pipes(input, output, error) => {
                handles = [
                    HANDLE(input.as_raw_handle()),
                    HANDLE(output.as_raw_handle()),
                    HANDLE(error.as_raw_handle()),
                ];
                for handle in handles {
                    SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT)?;
                }
                UpdateProcThreadAttribute(
                    attributes.ptr(),
                    0,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                    Some(handles.as_ptr().cast()),
                    size_of_val(&handles),
                    None,
                    None,
                )?;
                startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                [
                    startup.StartupInfo.hStdInput,
                    startup.StartupInfo.hStdOutput,
                    startup.StartupInfo.hStdError,
                ] = handles;
                flags |= CREATE_NO_WINDOW;
            }
            Io::Pty(console) => {
                startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
                startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
                startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
                UpdateProcThreadAttribute(
                    attributes.ptr(),
                    0,
                    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                    Some(console.handle.0 as *const _),
                    size_of_val(&console.handle),
                    None,
                    None,
                )?;
            }
        }
        CreateProcessW(
            PCWSTR(program.as_ptr()),
            Some(PWSTR(command.as_mut_ptr())),
            None,
            None,
            matches!(io, Io::Pipes(..)),
            flags,
            Some(env.as_ptr().cast()),
            PCWSTR(cwd.as_ptr()),
            &startup.StartupInfo,
            &mut info,
        )
        .context("CreateProcessW with session job")?;
        let _thread = OwnedHandle::from_raw_handle(info.hThread.0);
        let process = OwnedHandle::from_raw_handle(info.hProcess.0);
        if !atomic {
            if let Err(err) = AssignProcessToJobObject(job, info.hProcess) {
                TerminateProcess(info.hProcess, 1).context("terminate unassigned process")?;
                return Err(err).context("assign suspended process to session job");
            }
            if ResumeThread(info.hThread) == u32::MAX {
                return Err(std::io::Error::last_os_error()).context("resume session process");
            }
        }
        process
    };
    Ok((process, info.dwProcessId))
}

fn wait(process: OwnedHandle) -> Result<u32> {
    let handle = HANDLE(process.as_raw_handle());
    let mut code = 0;
    unsafe {
        if WaitForSingleObject(handle, INFINITE) != WAIT_OBJECT_0 {
            return Err(std::io::Error::last_os_error().into());
        }
        GetExitCodeProcess(handle, &mut code)?;
    }
    Ok(code)
}

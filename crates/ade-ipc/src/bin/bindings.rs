use ade_core::*;
use ade_ipc::{
    DesktopSnapshot, Preferences, RuntimeInfo, SendResult, TaskEdit, Theme, WorkspaceEdit,
    EVENT_NAME,
};
use std::{env, fs, path::Path};
use ts_rs::TS;

fn main() -> std::io::Result<()> {
    let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/ipc/generated.ts");
    let mut output = format!("export const EVENT_NAME = {EVENT_NAME:?} as const;\n");
    macro_rules! export {
        ($($ty:ty),* $(,)?) => {$(
            output.push_str(&format!("export {}\n", <$ty>::decl()));
        )*};
    }
    export!(
        RuntimeInfo,
        Provider,
        AuthStrategy,
        ProviderProfile,
        LimitKind,
        LimitWindow,
        Speed,
        UsageSample,
        TaskState,
        TaskDir,
        ApprovalMode,
        ApprovalDecision,
        ApprovalRequest,
        ConflictChoice,
        SendInput,
        TaskGroup,
        Reference,
        QueuedPrompt,
        Task,
        ToolCall,
        Turn,
        ChangeKind,
        FileChange,
        Comment,
        Commit,
        Note,
        Trigger,
        Automation,
        Workspace,
        Theme,
        Preferences,
        DesktopSnapshot,
        SendResult,
        TaskEdit,
        WorkspaceEdit,
        CoreEvent,
    );
    if env::args().nth(1).as_deref() == Some("--check") {
        if fs::read_to_string(&target)?.replace("\r\n", "\n") != output {
            return Err(std::io::Error::other("请运行 pnpm bindings 更新 IPC 类型"));
        }
    } else {
        fs::create_dir_all(target.parent().unwrap())?;
        fs::write(target, output)?;
    }
    Ok(())
}

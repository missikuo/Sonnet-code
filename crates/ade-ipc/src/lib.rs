mod contracts;

use ade_core::CoreEvent;
pub use contracts::*;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use ts_rs::TS;

pub const EVENT_NAME: &str = "ade:delta";

#[derive(Debug, Serialize, TS)]
pub struct RuntimeInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
}

pub mod commands {
    use super::RuntimeInfo;
    use tauri::AppHandle;

    #[tauri::command]
    pub fn runtime_info(app: AppHandle) -> RuntimeInfo {
        RuntimeInfo {
            version: app.package_info().version.to_string(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
        }
    }
}

pub fn emit_delta(app: &AppHandle, delta: &CoreEvent) -> tauri::Result<()> {
    app.emit_to("main", EVENT_NAME, delta)
}

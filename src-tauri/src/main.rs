#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use ade_ipc::{commands, DesktopService};
use tauri::{Manager, RunEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let service =
                tauri::async_runtime::block_on(DesktopService::open_default(app.handle().clone()))
                    .map_err(|err| -> Box<dyn std::error::Error> { err.to_string().into() })?;
            app.manage(service);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::runtime_info,
            commands::desktop_snapshot,
            commands::set_active,
            commands::save_preferences,
            commands::open_workspace,
            commands::edit_workspace,
            commands::add_profile,
            commands::login_profile,
            commands::create_task,
            commands::get_task,
            commands::edit_task,
            commands::delete_task,
            commands::undo_delete,
            commands::send_prompt,
            commands::stop_turn,
            commands::decide_approval,
            commands::rollback_turn,
            commands::list_files,
            commands::read_file,
            commands::open_external,
            commands::git_changes,
            commands::git_diff,
            commands::git_commit,
            commands::git_merge_prepare,
            commands::git_merge,
            commands::git_discard,
            commands::git_undo_discard,
            commands::git_history,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
        ])
        .build(tauri::generate_context!())
        .expect("Sonnet 启动失败")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                if let Some(service) = app.try_state::<DesktopService>() {
                    service.shutdown_blocking();
                }
            }
        });
}

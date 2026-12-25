#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod glass;

use ade_ipc::{commands, DesktopService};
use tauri::{Manager, RunEvent};

#[cfg(windows)]
fn show_startup_error(message: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            u_type: u32,
        ) -> i32;
    }
    let text: Vec<u16> = OsStr::new(message)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let title: Vec<u16> = OsStr::new("Sonnet 启动失败")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    const MB_ICONERROR: u32 = 0x10;
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_ICONERROR,
        );
    }
}

#[cfg(not(windows))]
fn show_startup_error(message: &str) {
    eprintln!("Sonnet 启动失败: {message}");
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let service = match tauri::async_runtime::block_on(DesktopService::open_default(
                app.handle().clone(),
            )) {
                Ok(service) => service,
                Err(err) => {
                    let msg = err.to_string();
                    show_startup_error(&msg);
                    return Err(Box::<dyn std::error::Error>::from(msg));
                }
            };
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
            commands::remove_workspace,
            commands::add_profile,
            commands::update_profile,
            commands::delete_profile,
            ade_ipc::accounts::login_profile,
            ade_ipc::accounts::profile_status,
            ade_ipc::accounts::cancel_profile_login,
            ade_ipc::accounts::profile_login_url,
            ade_ipc::accounts::submit_profile_login,
            ade_ipc::accounts::detect_pi_config,
            ade_ipc::accounts::add_pi_system_profile,
            ade_ipc::accounts::logout_profile,
            commands::list_usage,
            commands::refresh_usage_limits,
            commands::create_task,
            commands::create_child_task,
            commands::get_task,
            commands::stage_excerpt,
            commands::stage_attachment,
            commands::task_window,
            commands::edit_task,
            commands::delete_task,
            commands::undo_delete,
            commands::send_prompt,
            commands::stop_turn,
            commands::cancel_waiting_turn,
            commands::decide_approval,
            commands::answer_user_input,
            commands::approval_rules,
            commands::remove_approval_rule,
            commands::set_turn_feedback,
            glass::set_window_glass,
            commands::turn_feedback,
            commands::execute_plan,
            commands::rollback_turn,
            commands::rollback_preview,
            commands::list_files,
            commands::read_file,
            commands::open_external,
            commands::git_changes,
            commands::git_diff,
            commands::git_review_files,
            commands::git_review_diff,
            commands::git_file_action,
            commands::git_refresh,
            commands::git_commit,
            commands::git_merge_prepare,
            commands::git_merge,
            commands::git_discard,
            commands::git_undo_discard,
            commands::git_history,
            commands::git_refs,
            commands::git_worktree_base,
            commands::git_switch_branch,
            commands::git_fetch,
            commands::git_pull,
            commands::git_push,
            commands::git_restore_worktree,
            commands::project_scripts,
            commands::global_search,
            commands::gh_list_prs,
            commands::gh_pr_detail,
            commands::gh_pr_diff,
            commands::gh_create_pr,
            commands::gh_pr_comment,
            commands::list_dir_entries,
            commands::search_file_contents,
            commands::read_file_range,
            commands::terminal_shells,
            commands::terminal_history,
            commands::mcp_servers,
            commands::list_skills,
            commands::slash_commands,
            commands::workspace_config,
            commands::save_workspace_config,
            commands::resolved_workspace_defaults,
            commands::detect_dev_servers,
            commands::scan_external_sessions,
            commands::preview_external_session,
            commands::import_external_session,
            commands::provider_diagnostics,
            commands::host_diagnostics,
            commands::storage_report,
            commands::cleanup_storage,
            commands::vacuum_database,
            commands::check_updates,
            commands::export_diagnostics_report,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
        ])
        .build(tauri::generate_context!());

    let app = match app {
        Ok(app) => app,
        Err(err) => {
            show_startup_error(&err.to_string());
            std::process::exit(1);
        }
    };
    app.run(|app, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(service) = app.try_state::<DesktopService>() {
                service.shutdown_blocking();
            }
        }
    });
}

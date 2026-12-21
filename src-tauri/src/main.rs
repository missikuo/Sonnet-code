#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![ade_ipc::commands::runtime_info])
        .run(tauri::generate_context!())
        .expect("Sonnet 启动失败");
}

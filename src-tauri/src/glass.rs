//! 窗口级玻璃：让系统材质（Windows Mica / Acrylic、macOS vibrancy）透过透明窗口显示出来。
//!
//! 不用 `WebviewWindow::set_effects`：它在主线程里吞掉了 window-vibrancy 的错误，
//! 前端无法知道效果是否真的生效（例如 Windows 10 没有 Mica、Linux 完全不支持）。
//! 这里直接调用 window-vibrancy 并把结果回报给前端——只有返回 true 时前端才把页面背景改透明，
//! 否则继续用应用内的 backdrop-filter 模糊，避免出现一块全透明的窗口。

use tauri::WebviewWindow;

/// 打开或关闭窗口级玻璃，返回系统材质当前是否生效。
///
/// 同步命令：Tauri 在主线程上执行，满足 AppKit / Win32 对窗口操作线程的要求。
/// `dark` 让 Windows 的 Mica 跟随应用内主题而不是系统主题；省略时跟随系统。
#[tauri::command]
pub fn set_window_glass(window: WebviewWindow, enabled: bool, dark: Option<bool>) -> bool {
    if enabled {
        apply(&window, dark)
    } else {
        clear(&window);
        false
    }
}

#[cfg(target_os = "windows")]
fn apply(window: &WebviewWindow, dark: Option<bool>) -> bool {
    // Windows 11 用 Mica；不支持时（Windows 10 1809+）退回 Acrylic。
    // 注意：Acrylic 在 Windows 10 1903+ / Windows 11 22000 上拖动、缩放窗口时可能卡顿（window-vibrancy 文档）。
    clear(window);
    if window_vibrancy::apply_mica(window, dark).is_ok() {
        return true;
    }
    let tint = match dark {
        Some(true) => Some((18, 18, 18, 160)),
        Some(false) => Some((243, 243, 243, 160)),
        None => None,
    };
    window_vibrancy::apply_acrylic(window, tint).is_ok()
}

#[cfg(target_os = "macos")]
fn apply(window: &WebviewWindow, _dark: Option<bool>) -> bool {
    use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState};
    // 材质随系统外观自动切换明暗；窗口失焦时按系统习惯变灰。
    window_vibrancy::apply_vibrancy(
        window,
        NSVisualEffectMaterial::UnderWindowBackground,
        Some(NSVisualEffectState::FollowsWindowActiveState),
        None,
    )
    .is_ok()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn apply(_window: &WebviewWindow, _dark: Option<bool>) -> bool {
    // Linux：模糊由合成器决定，应用无法可靠控制。
    false
}

fn clear(window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        let _ = window_vibrancy::clear_mica(window);
        let _ = window_vibrancy::clear_acrylic(window);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window_vibrancy::clear_vibrancy(window);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = window;
}

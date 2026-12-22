use crate::Preferences;

fn parse_hm(raw: &str) -> Option<(u8, u8)> {
    let (h, m) = raw.trim().split_once(':')?;
    let h: u8 = h.parse().ok()?;
    let m: u8 = m.parse().ok()?;
    (h < 24 && m < 60).then_some((h, m))
}

pub(super) fn in_quiet_hours(prefs: &Preferences, now_hm: (u8, u8)) -> bool {
    let (Some(start), Some(end)) = (
        prefs.quiet_start.as_deref().and_then(parse_hm),
        prefs.quiet_end.as_deref().and_then(parse_hm),
    ) else {
        return false;
    };
    let cur = now_hm.0 as u16 * 60 + now_hm.1 as u16;
    let s = start.0 as u16 * 60 + start.1 as u16;
    let e = end.0 as u16 * 60 + end.1 as u16;
    if s == e {
        false
    } else if s < e {
        cur >= s && cur < e
    } else {
        cur >= s || cur < e
    }
}

pub(super) fn should_notify(
    prefs: &Preferences,
    now_hm: (u8, u8),
    kind: &str,
    viewing_task: bool,
) -> bool {
    if viewing_task || in_quiet_hours(prefs, now_hm) {
        return false;
    }
    match kind {
        "done" | "failed" => prefs.notify_done,
        "approval" | "ask" => prefs.notify_approval,
        _ => false,
    }
}

#[cfg(windows)]
pub(super) fn send_windows_toast(title: &str, body: &str) {
    let title = title.replace('\'', "''");
    let body = body.replace('\'', "''");
    let script = format!(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;\
         $tpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);\
         $txt = $tpl.GetElementsByTagName('text');\
         $txt.Item(0).AppendChild($tpl.CreateTextNode('{title}')) | Out-Null;\
         $txt.Item(1).AppendChild($tpl.CreateTextNode('{body}')) | Out-Null;\
         $toast = [Windows.UI.Notifications.ToastNotification]::new($tpl);\
         [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Sonnet').Show($toast)"
    );
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_hours_and_viewing_task_suppress_notifications() {
        let mut prefs = Preferences {
            quiet_start: Some("22:00".into()),
            quiet_end: Some("08:00".into()),
            ..Default::default()
        };

        assert!(in_quiet_hours(&prefs, (23, 30)));
        assert!(in_quiet_hours(&prefs, (7, 59)));
        assert!(!in_quiet_hours(&prefs, (8, 0)));
        assert!(!should_notify(&prefs, (23, 0), "done", false));
        assert!(!should_notify(&prefs, (10, 0), "done", true));
        assert!(should_notify(&prefs, (10, 0), "done", false));
        assert!(should_notify(&prefs, (10, 0), "approval", false));
        prefs.notify_approval = false;
        assert!(!should_notify(&prefs, (10, 0), "approval", false));
    }
}

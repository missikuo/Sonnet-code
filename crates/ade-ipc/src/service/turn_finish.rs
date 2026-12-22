//! run_turn 结束后的收尾：通知前端、系统通知、启动排队中的下一轮。

use super::*;
use ade_core::sessions::Transition;

impl DesktopService {
    /// 一轮结束、状态已落库后调用：推送状态变化，按偏好发系统通知，
    /// 并启动同目录排队等待的下一轮（如果有）。
    pub(super) async fn announce_turn_finished(
        &self,
        ws_id: Uuid,
        task_id: Uuid,
        final_state: TaskState,
        transition: Transition,
    ) {
        self.emit_delta(CoreEvent::StateChanged {
            task_id,
            state: final_state,
        });
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id: ws_id,
            task_id,
        });
        self.notify_turn_finished(task_id, final_state, &transition.task.title)
            .await;
        if let Some(next) = transition.start {
            self.emit_delta(CoreEvent::StateChanged {
                task_id: next.id,
                state: TaskState::Run,
            });
            if let Ok(next_ws) = self.inner.store.workspace_id(next.id).await {
                self.emit_delta(CoreEvent::TaskChanged {
                    workspace_id: next_ws,
                    task_id: next.id,
                });
            }
            self.spawn_turn(next);
        }
    }

    /// 完成或失败时按用户偏好（免打扰时段、是否正在看这个会话）发 Windows 通知。
    async fn notify_turn_finished(&self, task_id: Uuid, final_state: TaskState, title: &str) {
        if self.inner.app.is_some() && matches!(final_state, TaskState::Done | TaskState::Failed) {
            let viewing = !self.is_unread(task_id).await;
            let prefs = self.compaction_settings().await.unwrap_or_default();
            let now = chrono::Local::now();
            use chrono::Timelike;
            let kind = if final_state == TaskState::Done {
                "done"
            } else {
                "failed"
            };
            if crate::notify::should_notify(
                &prefs,
                (now.hour() as u8, now.minute() as u8),
                kind,
                viewing,
            ) {
                let body = if final_state == TaskState::Done {
                    "会话已完成"
                } else {
                    "会话执行失败，请检查详情"
                };
                crate::notify::send_windows_toast(title, body);
            }
        }
    }
}

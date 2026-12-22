use super::*;
use ade_core::{Automation, Trigger};
use chrono::{Local, Timelike};

pub(super) fn automation_due(auto: &Automation, now: chrono::DateTime<Local>) -> bool {
    if !auto.enabled {
        return false;
    }
    let target_hour = match auto.trigger {
        Trigger::Daily0900 => 9,
        Trigger::Daily1800 => 18,
        Trigger::AfterCommit => return false,
    };
    if now.hour() < target_hour {
        return false;
    }
    match auto.last_run {
        None => true,
        Some(last) => {
            let last_local = last.with_timezone(&Local);
            last_local.date_naive() < now.date_naive() || last_local.hour() < target_hour
        }
    }
}

impl DesktopService {
    pub(super) fn spawn_scheduler(&self) {
        let weak = Arc::downgrade(&self.inner);
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(30)).await;
                let Some(inner) = weak.upgrade() else { return };
                if inner
                    .shutting_down
                    .load(std::sync::atomic::Ordering::Acquire)
                {
                    return;
                }
                let service = Self { inner };
                let _ = service.run_due_automations().await;
            }
        });
    }

    pub(super) async fn run_due_automations(&self) -> Result<usize> {
        let now = Local::now();
        let workspaces = self.inner.store.workspaces().await?;
        let mut fired = 0usize;
        for ws in workspaces {
            for auto in ws.automations {
                if automation_due(&auto, now) && self.fire_automation(ws.id, auto).await.is_ok() {
                    fired += 1;
                }
            }
        }
        Ok(fired)
    }

    pub(super) async fn trigger_commit_automations(&self, workspace_id: Uuid) -> Result<usize> {
        let ws = self.inner.store.workspace(workspace_id).await?;
        let mut fired = 0usize;
        for auto in ws.automations {
            if auto.enabled
                && matches!(auto.trigger, Trigger::AfterCommit)
                && self.fire_automation(ws.id, auto).await.is_ok()
            {
                fired += 1;
            }
        }
        Ok(fired)
    }

    async fn fire_automation(&self, workspace_id: Uuid, mut auto: Automation) -> Result<Uuid> {
        let profile = self.inner.store.profile(auto.profile_id).await?;
        if self.quota_exhausted(profile.id, &auto.model).await {
            bail!("自动化目标账号额度已耗尽");
        }
        let task = self.create_task(workspace_id).await?;
        self.inner
            .store
            .rename(task.id, format!("自动化 · {}", auto.title))
            .await?;
        auto.last_run = Some(Utc::now());
        auto.runs.push(task.id);
        self.inner
            .store
            .save_automation(workspace_id, auto.clone())
            .await?;
        let send = SendInput {
            task_id: task.id,
            prompt: auto.prompt,
            refs: Vec::new(),
            profile_id: auto.profile_id,
            model: auto.model,
            effort: None,
            mode: auto.mode,
            dir: TaskDir::Tree,
            conflict: None,
        };
        let _ = self.send_prompt(send).await?;
        self.emit_delta(CoreEvent::TaskChanged {
            workspace_id,
            task_id: task.id,
        });
        Ok(task.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn mk_auto(trigger: Trigger, enabled: bool, last_run: Option<DateTime<Utc>>) -> Automation {
        Automation {
            id: Uuid::new_v4(),
            profile_id: Uuid::new_v4(),
            model: "m".into(),
            mode: ApprovalMode::Auto,
            title: "check".into(),
            trigger,
            prompt: "run tests".into(),
            enabled,
            last_run,
            runs: vec![],
        }
    }

    #[test]
    fn daily_and_after_commit_schedule_rules() {
        let morning = Local.with_ymd_and_hms(2026, 12, 22, 9, 15, 0).unwrap();
        let before = Local.with_ymd_and_hms(2026, 12, 22, 8, 59, 0).unwrap();
        let ran_today = Local
            .with_ymd_and_hms(2026, 12, 22, 9, 1, 0)
            .unwrap()
            .with_timezone(&Utc);
        let ran_yesterday = Local
            .with_ymd_and_hms(2026, 12, 21, 9, 5, 0)
            .unwrap()
            .with_timezone(&Utc);

        assert!(!automation_due(
            &mk_auto(Trigger::Daily0900, true, None),
            before
        ));
        assert!(automation_due(
            &mk_auto(Trigger::Daily0900, true, None),
            morning
        ));
        assert!(!automation_due(
            &mk_auto(Trigger::Daily0900, true, Some(ran_today)),
            morning
        ));
        assert!(automation_due(
            &mk_auto(Trigger::Daily0900, true, Some(ran_yesterday)),
            morning
        ));
        assert!(!automation_due(
            &mk_auto(Trigger::Daily0900, false, None),
            morning
        ));
        assert!(!automation_due(
            &mk_auto(Trigger::AfterCommit, true, None),
            morning
        ));
    }
}

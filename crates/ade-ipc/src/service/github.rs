//! GitHub PR：列表、详情、diff、创建、评论（通过 gh CLI）。

use super::*;

impl DesktopService {
    pub async fn gh_list_prs(
        &self,
        task_id: Uuid,
        state: String,
        limit: usize,
    ) -> Result<Vec<crate::PullRequestSummary>> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::list_prs(&root, &state, limit)).await?
    }

    pub async fn gh_pr_detail(
        &self,
        task_id: Uuid,
        number: u32,
    ) -> Result<crate::PullRequestDetail> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::pr_detail(&root, number)).await?
    }

    pub async fn gh_pr_diff(&self, task_id: Uuid, number: u32) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::pr_diff(&root, number)).await?
    }

    pub async fn gh_create_pr(
        &self,
        task_id: Uuid,
        title: String,
        body: String,
        base: Option<String>,
        draft: bool,
    ) -> Result<String> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || {
            crate::github::create_pr(&root, &title, &body, base.as_deref(), draft)
        })
        .await?
    }

    pub async fn gh_pr_comment(&self, task_id: Uuid, number: u32, body: String) -> Result<()> {
        let (_, _, root) = self.task_root(task_id).await?;
        tokio::task::spawn_blocking(move || crate::github::comment_pr(&root, number, &body)).await?
    }
}

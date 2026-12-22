use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    path::Path,
    process::{Command, Stdio},
};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct PullRequestSummary {
    pub number: u32,
    pub title: String,
    pub state: String,
    pub head_ref_name: String,
    pub base_ref_name: String,
    pub url: String,
    pub is_draft: bool,
    pub author: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct PullRequestCheck {
    pub name: String,
    pub state: String,
    pub conclusion: String,
    pub details_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
pub struct PullRequestDetail {
    pub summary: PullRequestSummary,
    pub body: String,
    pub review_decision: String,
    pub mergeable: String,
    pub checks: Vec<PullRequestCheck>,
}

fn gh_cmd(root: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new("gh");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd
        .current_dir(root)
        .stdin(Stdio::null())
        .args(args)
        .output()
        .context("无法启动 GitHub CLI (gh)，请确认已安装并在 PATH 中")?;
    ensure!(
        out.status.success(),
        "GitHub CLI 执行失败: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn parse_summary(v: &Value) -> Option<PullRequestSummary> {
    Some(PullRequestSummary {
        number: v["number"].as_u64()? as u32,
        title: v["title"].as_str().unwrap_or_default().to_owned(),
        state: v["state"].as_str().unwrap_or_default().to_owned(),
        head_ref_name: v["headRefName"].as_str().unwrap_or_default().to_owned(),
        base_ref_name: v["baseRefName"].as_str().unwrap_or_default().to_owned(),
        url: v["url"].as_str().unwrap_or_default().to_owned(),
        is_draft: v["isDraft"] == true,
        author: v["author"]["login"].as_str().unwrap_or_default().to_owned(),
        updated_at: v["updatedAt"].as_str().unwrap_or_default().to_owned(),
    })
}

fn parse_pr_list(raw: &str) -> Result<Vec<PullRequestSummary>> {
    let arr: Vec<Value> = serde_json::from_str(raw).context("无法解析 gh pr list 输出")?;
    Ok(arr.iter().filter_map(parse_summary).collect())
}

fn parse_pr_detail(raw: &str) -> Result<PullRequestDetail> {
    let v: Value = serde_json::from_str(raw).context("无法解析 gh pr view 输出")?;
    let summary = parse_summary(&v).context("PR 详情缺少编号")?;
    let checks = v["statusCheckRollup"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| PullRequestCheck {
            name: c["name"]
                .as_str()
                .or_else(|| c["context"].as_str())
                .unwrap_or("check")
                .to_owned(),
            state: c["status"]
                .as_str()
                .or_else(|| c["state"].as_str())
                .unwrap_or_default()
                .to_owned(),
            conclusion: c["conclusion"].as_str().unwrap_or_default().to_owned(),
            details_url: c["detailsUrl"]
                .as_str()
                .or_else(|| c["targetUrl"].as_str())
                .unwrap_or_default()
                .to_owned(),
        })
        .collect();
    Ok(PullRequestDetail {
        summary,
        body: v["body"].as_str().unwrap_or_default().to_owned(),
        review_decision: v["reviewDecision"].as_str().unwrap_or_default().to_owned(),
        mergeable: v["mergeable"].as_str().unwrap_or_default().to_owned(),
        checks,
    })
}

pub(super) fn list_prs(root: &Path, state: &str, limit: usize) -> Result<Vec<PullRequestSummary>> {
    let state = match state {
        "open" | "closed" | "merged" | "all" => state,
        _ => "open",
    };
    let limit_str = limit.clamp(1, 100).to_string();
    let raw = gh_cmd(
        root,
        &[
            "pr",
            "list",
            "--state",
            state,
            "--limit",
            &limit_str,
            "--json",
            "number,title,state,headRefName,baseRefName,url,isDraft,author,updatedAt",
        ],
    )?;
    parse_pr_list(&raw)
}

pub(super) fn pr_detail(root: &Path, number: u32) -> Result<PullRequestDetail> {
    let num = number.to_string();
    let raw = gh_cmd(
        root,
        &[
            "pr",
            "view",
            &num,
            "--json",
            "number,title,state,headRefName,baseRefName,url,isDraft,author,updatedAt,body,reviewDecision,mergeable,statusCheckRollup",
        ],
    )?;
    parse_pr_detail(&raw)
}

pub(super) fn pr_diff(root: &Path, number: u32) -> Result<String> {
    let num = number.to_string();
    gh_cmd(root, &["pr", "diff", &num])
}

pub(super) fn create_pr(
    root: &Path,
    title: &str,
    body: &str,
    base: Option<&str>,
    draft: bool,
) -> Result<String> {
    let title = title.trim();
    ensure!(!title.is_empty(), "PR 标题不能为空");
    let mut args = vec!["pr", "create", "--title", title, "--body", body];
    if let Some(base) = base.map(str::trim).filter(|s| !s.is_empty()) {
        ensure!(!base.starts_with('-'), "目标分支无效");
        args.extend(["--base", base]);
    }
    if draft {
        args.push("--draft");
    }
    gh_cmd(root, &args).map(|s| s.trim().to_owned())
}

pub(super) fn comment_pr(root: &Path, number: u32, body: &str) -> Result<()> {
    ensure!(!body.trim().is_empty(), "评论内容不能为空");
    let num = number.to_string();
    gh_cmd(root, &["pr", "comment", &num, "--body", body])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gh_pr_list_and_detail_json() {
        let list = r#"[{"number":42,"title":"Add Pi adapter","state":"OPEN","headRefName":"feat/pi","baseRefName":"main","url":"https://github.com/org/repo/pull/42","isDraft":false,"author":{"login":"kuo"},"updatedAt":"2026-12-22T12:00:00Z"}]"#;
        let prs = parse_pr_list(list).unwrap();
        assert_eq!(prs.len(), 1);
        assert_eq!(prs[0].number, 42);
        assert_eq!(prs[0].author, "kuo");

        let detail_json = r#"{"number":42,"title":"Add Pi adapter","state":"OPEN","headRefName":"feat/pi","baseRefName":"main","url":"https://github.com/org/repo/pull/42","isDraft":true,"author":{"login":"kuo"},"updatedAt":"2026-12-22T12:00:00Z","body":"Summary","reviewDecision":"APPROVED","mergeable":"MERGEABLE","statusCheckRollup":[{"name":"ci","status":"COMPLETED","conclusion":"SUCCESS","detailsUrl":"https://example.com/ci"}]}"#;
        let detail = parse_pr_detail(detail_json).unwrap();
        assert_eq!(detail.review_decision, "APPROVED");
        assert_eq!(detail.checks.len(), 1);
        assert_eq!(detail.checks[0].conclusion, "SUCCESS");
    }
}

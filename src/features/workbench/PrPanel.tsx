import { TButton, TInput, TTextarea } from "../../components/tahoeui/sonnet/controls";
import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Icon, Loader } from "../../components/visual";
import { Segmented, Checkbox } from "../../components/ui";
import {
  desktop,
  type PullRequestCheck,
  type PullRequestDetail,
  type PullRequestSummary,
  type Task,
} from "../../ipc";
import type { WorkbenchProps } from "./types";
import { formatDisplayTime, parseDiffLines } from "./utils";

interface PrPanelProps {
  wb: WorkbenchProps;
  task: Task;
}

type PrStateFilter = "open" | "merged" | "closed" | "all";

const STATE_OPTIONS: ReadonlyArray<{ key: PrStateFilter; label: string }> = [
  { key: "open", label: "开放" },
  { key: "merged", label: "已合并" },
  { key: "closed", label: "已关闭" },
  { key: "all", label: "全部" },
];

function stateTagClass(state: string, isDraft: boolean): string {
  if (isDraft) return "t-queue";
  const upper = state.toUpperCase();
  if (upper === "OPEN") return "t-done";
  if (upper === "MERGED") return "t-run";
  return "t-pause";
}

function stateLabel(state: string, isDraft: boolean): string {
  if (isDraft) return "草稿";
  const upper = state.toUpperCase();
  if (upper === "OPEN") return "开放";
  if (upper === "MERGED") return "已合并";
  if (upper === "CLOSED") return "已关闭";
  return state;
}

function checkDotClass(check: PullRequestCheck): string {
  const c = check.conclusion.toUpperCase();
  const s = check.state.toUpperCase();
  if (c === "SUCCESS" || c === "NEUTRAL" || c === "SKIPPED") return "ok";
  if (c === "FAILURE" || c === "ERROR" || c === "CANCELLED" || c === "TIMED_OUT") {
    return "fail";
  }
  if (s === "IN_PROGRESS" || s === "QUEUED" || s === "PENDING") return "wait";
  return "";
}

function reviewLabel(decision: string): string {
  const d = decision.toUpperCase();
  if (d === "APPROVED") return "已批准";
  if (d === "CHANGES_REQUESTED") return "需修改";
  if (d === "REVIEW_REQUIRED") return "待审阅";
  return decision;
}

function mergeableLabel(mergeable: string): string {
  const m = mergeable.toUpperCase();
  if (m === "MERGEABLE") return "可合并";
  if (m === "CONFLICTING") return "有冲突";
  if (m === "UNKNOWN") return "计算中";
  return mergeable;
}

export function PrPanel({ wb, task }: PrPanelProps) {
  const tauri = isTauri();
  const [filter, setFilter] = useState<PrStateFilter>("open");
  const [prs, setPrs] = useState<PullRequestSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedNum, setSelectedNum] = useState<number | null>(null);
  const [detail, setDetail] = useState<PullRequestDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffText, setDiffText] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [commentText, setCommentText] = useState("");
  const [commenting, setCommenting] = useState(false);

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newBase, setNewBase] = useState("");
  const [newDraft, setNewDraft] = useState(false);
  const [submittingPr, setSubmittingPr] = useState(false);

  const loadList = useCallback(async () => {
    if (!tauri) {
      setPrs([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await desktop.ghListPrs(task.id, filter, 30);
      setPrs(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPrs([]);
    } finally {
      setLoading(false);
    }
  }, [filter, task.id, tauri]);

  useEffect(() => {
    setSelectedNum(null);
    setDetail(null);
    setDiffOpen(false);
    setDiffText(null);
    setCreating(false);
  }, [task.id]);

  useEffect(() => {
    if (!creating && selectedNum === null) {
      void loadList();
    }
  }, [creating, loadList, selectedNum]);

  const openDetail = async (num: number) => {
    setSelectedNum(num);
    setDetail(null);
    setDetailError(null);
    setDiffOpen(false);
    setDiffText(null);
    setCommentText("");
    setLoadingDetail(true);
    try {
      const data = await desktop.ghPrDetail(task.id, num);
      setDetail(data);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleToggleDiff = async () => {
    if (selectedNum === null) return;
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    setDiffOpen(true);
    if (diffText !== null) return;
    setLoadingDiff(true);
    try {
      const raw = await desktop.ghPrDiff(task.id, selectedNum);
      setDiffText(raw);
    } catch (err) {
      wb.reportError(err);
      setDiffOpen(false);
    } finally {
      setLoadingDiff(false);
    }
  };

  const handleComment = async () => {
    if (selectedNum === null || commenting) return;
    const body = commentText.trim();
    if (!body) {
      wb.notify("请先输入评论内容");
      return;
    }
    setCommenting(true);
    try {
      await desktop.ghPrComment(task.id, selectedNum, body);
      setCommentText("");
      wb.notify(`已评论 PR #${selectedNum}`);
    } catch (err) {
      wb.reportError(err);
    } finally {
      setCommenting(false);
    }
  };

  const handleCreatePr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingPr) return;
    const title = newTitle.trim();
    if (!title) {
      wb.notify("请填写 PR 标题");
      return;
    }
    setSubmittingPr(true);
    try {
      const url = await desktop.ghCreatePr(
        task.id,
        title,
        newBody.trim(),
        newBase.trim() || undefined,
        newDraft,
      );
      setNewTitle("");
      setNewBody("");
      setNewBase("");
      setNewDraft(false);
      setCreating(false);
      wb.notify(url ? `已创建 PR：${url}` : "已创建 PR");
      void loadList();
    } catch (err) {
      wb.reportError(err);
    } finally {
      setSubmittingPr(false);
    }
  };

  if (!tauri) {
    return (
      <div className="blank wb-pr-empty">
        <div>Pull Request 面板需要在桌面端通过 GitHub CLI (gh) 读取。</div>
      </div>
    );
  }

  if (creating) {
    return (
      <form className="wb-pr-form" onSubmit={(e) => void handleCreatePr(e)}>
        <div className="wb-pr-bar">
          <TButton
            type="button"
            variant="ghost" size="compact" className="wb-commit-back"
            onClick={() => setCreating(false)}
          >
            <Icon name="undo" />
            <span>返回列表</span>
          </TButton>
        </div>
        <div className="wb-pr-title">新建 Pull Request</div>
        <TInput
          className="sm"
          placeholder="PR 标题（必填）"
          aria-label="PR 标题"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <TTextarea
          className="tarea sm"
          rows={4}
          placeholder="描述改动与验证方式…"
          aria-label="PR 描述"
          value={newBody}
          onChange={(e) => setNewBody(e.target.value)}
        />
        <TInput
          className="sm"
          placeholder="目标分支（可选，默认仓库主分支）"
          aria-label="目标分支"
          value={newBase}
          onChange={(e) => setNewBase(e.target.value)}
        />
        <div className="wb-pr-form-row">
          {/* 表单里随「创建」一起提交的选项用复选框，不用立即生效的开关 */}
          <Checkbox checked={newDraft} onToggle={() => setNewDraft((v) => !v)}>
            创建为草稿 PR
          </Checkbox>
          <span className="sp" />
          <TButton
            type="submit"
            variant="primary" size="compact"
            disabled={submittingPr}
          >
            {submittingPr && <Loader kind="coding" size={13} />}
            <span>{submittingPr ? "创建中…" : "创建"}</span>
          </TButton>
        </div>
      </form>
    );
  }

  if (selectedNum !== null) {
    const parsedDiff = diffOpen && diffText ? parseDiffLines([diffText]).slice(0, 260) : [];
    return (
      <div className="wb-pr-detail">
        <div className="wb-pr-bar">
          <TButton
            type="button"
            variant="ghost" size="compact" className="wb-commit-back"
            onClick={() => setSelectedNum(null)}
          >
            <Icon name="undo" />
            <span>返回 PR 列表</span>
          </TButton>
          <span className="sp" />
          {detail?.summary.url && (
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="复制 PR 链接"
              data-tip="复制 PR 链接"
              onClick={() => {
                void navigator.clipboard
                  .writeText(detail.summary.url)
                  .then(() => wb.notify("已复制 PR 链接"))
                  .catch(wb.reportError);
              }}
            >
              <Icon name="copy" />
            </TButton>
          )}
        </div>

        {loadingDetail && (
          <div className="wb-code-note">
            <Loader kind="reading" size={14} />
            <span>正在加载 PR #{selectedNum}…</span>
          </div>
        )}
        {detailError && (
          <div className="wb-pr-error">
            <div>{detailError}</div>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void openDetail(selectedNum)}
            >
              重试
            </TButton>
          </div>
        )}
        {detail && (
          <>
            <div className="wb-pr-dtitle">
              <span className="mono wb-pr-num">#{detail.summary.number}</span>
              <b>{detail.summary.title}</b>
            </div>
            <div className="wb-pr-badges">
              <span
                className={`tag ${stateTagClass(detail.summary.state, detail.summary.is_draft)}`}
              >
                {stateLabel(detail.summary.state, detail.summary.is_draft)}
              </span>
              {detail.review_decision && (
                <span className="tag t-queue">
                  {reviewLabel(detail.review_decision)}
                </span>
              )}
              {detail.mergeable && (
                <span className="tag t-queue">
                  {mergeableLabel(detail.mergeable)}
                </span>
              )}
            </div>
            <div className="wb-pr-meta mono">
              {detail.summary.head_ref_name} → {detail.summary.base_ref_name}
            </div>
            <div className="wb-pr-meta">
              {detail.summary.author || "unknown"} ·{" "}
              {formatDisplayTime(detail.summary.updated_at)}
            </div>

            {detail.body && <div className="wb-pr-body">{detail.body}</div>}

            {detail.checks.length > 0 && (
              <div className="wb-pr-section">
                <div className="wb-pr-sec-head">
                  检查项 · {detail.checks.length}
                </div>
                <div className="wb-pr-checks">
                  {detail.checks.map((c, idx) => (
                    <div key={`${c.name}-${idx}`} className="wb-pr-check-row">
                      <span className={`wb-pr-dot ${checkDotClass(c)}`.trim()} />
                      <span className="wb-t3-trunc">{c.name}</span>
                      <span className="wb-pr-check-st">
                        {c.conclusion || c.state || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="wb-pr-acts">
              <TButton
                type="button"
                variant="secondary" size="compact"
                onClick={() => void handleToggleDiff()}
              >
                {loadingDiff && <Loader kind="reading" size={13} />}
                <span>{diffOpen ? "收起 Diff" : "查看 Diff"}</span>
              </TButton>
            </div>

            {diffOpen && !loadingDiff && (
              <div className="wb-pr-diff">
                {parsedDiff.length === 0 ? (
                  <div className="wb-code-note">暂无 Diff 内容</div>
                ) : (
                  parsedDiff.map((line, i) => (
                    <div
                      key={i}
                      className={`dline wb-peek-line ${
                        line.kind === "+"
                          ? "add"
                          : line.kind === "-"
                            ? "del"
                            : ""
                      }`.trim()}
                    >
                      <i>{line.kind === "-" ? line.oldLine : line.newLine}</i>
                      <b>{line.kind === " " ? "" : line.kind}</b>
                      <span>{line.text || " "}</span>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="wb-pr-section">
              <div className="wb-pr-sec-head">添加评论</div>
              <TTextarea
                className="tarea sm"
                rows={2}
                placeholder="输入评论…"
                aria-label="PR 评论"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
              />
              <div className="wb-pr-form-row">
                <span className="sp" />
                <TButton
                  type="button"
                  variant="primary" size="compact"
                  disabled={commenting || !commentText.trim()}
                  onClick={() => void handleComment()}
                >
                  {commenting && <Loader kind="coding" size={13} />}
                  <span>发送评论</span>
                </TButton>
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="wb-pr-pane">
      <div className="wb-pr-toolbar">
        <Segmented label="PR 状态筛选" className="wb-pr-seg">
          {STATE_OPTIONS.map((opt) => (
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              key={opt.key}
              type="button"
              role="radio"
              aria-checked={filter === opt.key}
              className={filter === opt.key ? "on" : ""}
              onClick={() => setFilter(opt.key)}
            >
              {opt.label}
            </TButton>
          ))}
        </Segmented>
        <span className="sp" />
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          disabled={loading}
          aria-label="刷新 PR 列表"
          data-tip="刷新 PR 列表"
          onClick={() => void loadList()}
        >
          {loading ? <Loader kind="reading" size={13} /> : <Icon name="retry" />}
        </TButton>
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          aria-label="新建 PR"
          data-tip="新建 PR"
          onClick={() => setCreating(true)}
        >
          <Icon name="plus" />
        </TButton>
      </div>

      {loading && prs.length === 0 ? (
        <div className="wb-code-note">
          <Loader kind="reading" size={14} />
          <span>正在通过 gh 读取 PR…</span>
        </div>
      ) : error ? (
        <div className="wb-pr-error">
          <div>{error}</div>
          <TButton
            type="button"
            variant="secondary" size="compact"
            onClick={() => void loadList()}
          >
            重试
          </TButton>
        </div>
      ) : prs.length === 0 ? (
        <div className="blank wb-pr-empty">
          <div>当前筛选下没有 Pull Request</div>
          <TButton
            type="button"
            variant="secondary" size="compact"
            onClick={() => setCreating(true)}
          >
            新建 PR
          </TButton>
        </div>
      ) : (
        <div className="list wb-pr-list">
          {prs.map((pr) => (
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              key={pr.number}
              type="button"
              className="wb-li-btn wb-pr-item"
              onClick={() => void openDetail(pr.number)}
            >
              <span className="vg">
                <Icon name="pr" />
              </span>
              <div className="wb-li-body">
                <div className="t1 wb-pr-item-title">
                  <span className="mono wb-pr-num">#{pr.number}</span>{" "}
                  <span>{pr.title}</span>
                </div>
                <div className="t2 wb-li-sub">
                  {stateLabel(pr.state, pr.is_draft)} · {pr.head_ref_name} →{" "}
                  {pr.base_ref_name}
                </div>
              </div>
            </TButton>
          ))}
        </div>
      )}
    </div>
  );
}

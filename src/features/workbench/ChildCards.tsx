// 旁聊 / 子代理在父会话里的呈现：对话流里的委派卡片（T3 SubagentTimelineLink，结束后仍留在对话里）、
// 子会话审批冒泡到父会话（T3 ChildThreadApprovals）。
import { useState } from "react";
import { Icon, Loader, stepAnimKind } from "../../components/visual";
import type { ApprovalDecision, ApprovalRequest, Task, Turn } from "../../ipc";
import { live, stateNames } from "../context";
import { threadTab } from "../../state/rightPanel";
import type { WorkbenchProps } from "./types";
import { invokeApprove } from "./utils";

export const childTitle = (child: Task) =>
  child.title || (child.kind === "side" ? "新旁聊" : "新子代理任务");

export const childKindLabel = (child: Task) => (child.kind === "side" ? "旁聊" : "子代理");

/** 子会话当前挂起的审批（只看最后一轮，和主区内联审批同一来源） */
export function pendingApproval(child: Task): { turn: Turn; request: ApprovalRequest } | null {
  if (child.state !== "ask") return null;
  const turn = child.turns.at(-1);
  if (!turn?.approval) return null;
  return { turn, request: turn.approval };
}

/** 子会话状态字形：运行中按步骤选 Poetic Glyphs，子代理运行中固定「分派」 */
export function ChildGlyph({ child, size = 14 }: { child: Task; size?: number }) {
  const last = child.turns.at(-1);
  if (child.state === "draft") return <Icon name={child.kind === "side" ? "comment" : "rel"} size={size} />;
  const kind =
    child.kind === "subagent" && child.state === "run"
      ? "delegating"
      : stepAnimKind(child.state, child.title, last);
  return <Loader kind={kind} size={size} />;
}

/** 一行结果：完成取回复首行，失败取错误首行，待审批写出请求标题 */
export function childResultLine(child: Task): string {
  const last = child.turns.at(-1);
  const firstLine = (text: string) => text.trim().split("\n").find((line) => line.trim())?.trim() ?? "";
  if (!last) return "尚未开始";
  const pending = pendingApproval(child);
  if (pending) return `等待审批：${pending.request.title}`;
  if (child.state === "failed" || last.error) return firstLine(last.error ?? "") || "执行失败";
  if (child.state === "stop") return last.denied ? "已拒绝操作" : "已停止";
  if (child.state === "wait") return "排队中";
  if (live(child)) return last.steps.at(-1)?.input?.slice(0, 120) || "正在执行";
  return firstLine(last.reply) || "已完成，没有文字结果";
}

/** 对话流里的委派卡片：标题 + 状态字形 + 一行结果，「在右栏打开」进入子会话标签 */
export function DelegationCard({ wb, child }: { wb: WorkbenchProps; child: Task }) {
  const pending = pendingApproval(child);
  const tone =
    child.state === "failed" ? "bad" : child.state === "done" ? "ok" : pending ? "warn" : "run";
  return (
    <div className={`wb-deleg ${tone}`} data-child-id={child.id}>
      <span className="wb-deleg-g">
        <ChildGlyph child={child} size={16} />
      </span>
      <div className="wb-deleg-body">
        <div className="wb-deleg-t">
          <span className="wb-deleg-k">{childKindLabel(child)}</span>
          <b>{childTitle(child)}</b>
          <span className="wb-deleg-s">{stateNames[child.state]}</span>
        </div>
        <div className="wb-deleg-r">{childResultLine(child)}</div>
      </div>
      <button
        type="button"
        className="btn ghost wb-deleg-open"
        onClick={() => wb.showInspector(threadTab(child.id))}
      >
        <Icon name="side" size={14} />
        <span>在右栏打开</span>
      </button>
    </div>
  );
}

/**
 * 子会话的审批冒泡到父会话：父会话对话末尾出现内联审批卡，按钮直接作用在子会话上。
 * 需要回答问题（questions）的请求只给「在右栏回答」，表单留在子会话里。
 */
export function ChildApprovals({ wb, parent }: { wb: WorkbenchProps; parent: Task }) {
  const [busy, setBusy] = useState<string | null>(null);
  const children = (wb.workspace?.tasks ?? []).filter((t) => t.parent_id === parent.id);
  const pending = children
    .map((child) => ({ child, pending: pendingApproval(child) }))
    .filter((item): item is { child: Task; pending: NonNullable<ReturnType<typeof pendingApproval>> } =>
      Boolean(item.pending),
    );
  if (pending.length === 0) return null;
  const decide = async (child: Task, turn: Turn, request: ApprovalRequest, decision: ApprovalDecision) => {
    if (busy) return;
    setBusy(request.id);
    try {
      await invokeApprove(wb, child.id, turn.id, request.id, decision);
    } catch (error) {
      wb.reportError(error);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="wb-child-approvals">
      {pending.map(({ child, pending: { turn, request } }) => (
        <section
          key={request.id}
          className="approve wb-child-approve"
          aria-label={`${childKindLabel(child)}「${childTitle(child)}」请求审批`}
          data-child-id={child.id}
        >
          <div className="q">
            <span className="wb-pulse-dot" aria-hidden="true" />
            <Icon name="shield" />
            <span>
              {childKindLabel(child)}「{childTitle(child)}」：{request.title}
            </span>
          </div>
          {!request.questions && (
            <pre className="wb-approve-pre">
              {request.details || turn.command || (turn.planned_file ? `修改 ${turn.planned_file}` : "执行操作")}
            </pre>
          )}
          <div className="inline-acts">
            {request.questions ? (
              <button type="button" className="btn pri" onClick={() => wb.showInspector(threadTab(child.id))}>
                在右栏回答
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn pri"
                  disabled={busy !== null}
                  onClick={() => void decide(child, turn, request, "allow_once")}
                >
                  允许本次
                </button>
                {request.can_remember && (
                  <button
                    type="button"
                    className="btn sec"
                    disabled={busy !== null}
                    onClick={() => void decide(child, turn, request, "allow_session")}
                  >
                    本会话允许
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy !== null}
                  onClick={() => void decide(child, turn, request, "deny")}
                >
                  拒绝
                </button>
                <span className="sp" />
                <button type="button" className="btn ghost" onClick={() => wb.showInspector(threadTab(child.id))}>
                  在右栏查看
                </button>
              </>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}


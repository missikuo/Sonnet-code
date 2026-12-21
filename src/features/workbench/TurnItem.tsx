import { Fragment, useState, type ReactNode } from "react";
import { Icon, Meter, ProviderLogo } from "../../components/visual";
import type { Task, Turn } from "../../ipc";
import { stateNames } from "../context";
import type { WorkbenchProps } from "./types";
import {
  FILE_PATH_REGEX,
  deriveCouplet,
  estimateRollbackStats,
  findProfile,
  fmtDuration,
  fmtMmss,
  invokeApprove,
  invokeRollback,
  invokeStopTurn,
  tagClassForState,
} from "./utils";

interface TurnItemProps {
  wb: WorkbenchProps;
  task: Task;
  turn: Turn;
  index: number;
  isLast: boolean;
  elapsedSeconds: number;
  onRetry: (prompt: string) => void;
  onRestorePrompt: (prompt: string) => void;
}

function fmtShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function renderReplyWithLinks(
  text: string,
  onOpenFile: (path: string) => void,
): ReactNode {
  if (!text) return null;
  const paragraphs = text.split("\n");
  return paragraphs.map((para, pi) => {
    const parts: ReactNode[] = [];
    let lastIndex = 0;
    const regex = new RegExp(FILE_PATH_REGEX.source, "g");
    let match: RegExpExecArray | null = regex.exec(para);
    while (match !== null) {
      if (match.index > lastIndex) {
        parts.push(para.slice(lastIndex, match.index));
      }
      const path = match[1];
      parts.push(
        <button
          key={`${pi}-${match.index}`}
          type="button"
          className="lk"
          onClick={() => onOpenFile(path)}
        >
          {path}
        </button>,
      );
      lastIndex = match.index + match[0].length;
      match = regex.exec(para);
    }
    if (lastIndex < para.length) {
      parts.push(para.slice(lastIndex));
    }
    return (
      <p key={pi} className="wb-reply-para">
        {parts.length > 0 ? parts : " "}
      </p>
    );
  });
}

export function TurnItem({
  wb,
  task,
  turn,
  index,
  isLast,
  elapsedSeconds,
  onRetry,
  onRestorePrompt,
}: TurnItemProps) {
  const [logExpanded, setLogExpanded] = useState(false);
  const [approving, setApproving] = useState(false);

  const profile = findProfile(wb.snapshot, turn.profile_id);
  const state = isLast ? task.state : turn.state;
  const showApprove =
    Boolean(turn.approval) || (state === "ask" && isLast);
  const couplet = deriveCouplet(turn);
  const canRollback =
    !["run", "ask", "wait", "closed"].includes(task.state) &&
    Boolean(turn.snapshot_ref || task.turns.length > 0);
  const isReadOnly = task.mode === "ReadOnly";

  const handleDecision = async (
    decision: "allow_once" | "allow_session" | "deny",
  ) => {
    if (approving) return;
    setApproving(true);
    try {
      const requestId = turn.approval?.id ?? turn.id;
      await invokeApprove(wb, task.id, turn.id, requestId, decision);
    } catch (err) {
      wb.reportError(err);
    } finally {
      setApproving(false);
    }
  };

  const handleRollback = async () => {
    const { removedTurns, removedCommits } = estimateRollbackStats(task, index);
    const body = `将恢复 ${task.branch} 的工作区快照，移除最近 ${removedTurns} 轮对话和 ${removedCommits} 条提交。这一轮的指令会放回输入框。`;
    const ok = await wb.confirm("回滚到转折点？", body, "回滚", true);
    if (!ok) return;
    try {
      await invokeRollback(wb, task.id, turn.id);
      onRestorePrompt(turn.prompt);
      wb.notify("已回滚到转折点，指令已放回输入框");
    } catch (err) {
      wb.reportError(err);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(turn.reply || turn.prompt);
      wb.notify("已复制回复");
    } catch (err) {
      wb.reportError(err);
    }
  };

  const handleStop = () => {
    void invokeStopTurn(wb, task.id, turn.id).catch(wb.reportError);
  };

  const errLines = turn.error ? turn.error.split("\n") : [];
  const hasMoreLog = errLines.length > 4;
  const shownErr =
    logExpanded || !hasMoreLog
      ? turn.error
      : `${errLines.slice(0, 4).join("\n")}\n…`;

  return (
    <div className="wb-turn">
      {/* User message bubble */}
      <div className="user">
        {turn.refs.length > 0 && (
          <div className="chips wb-chips-inline">
            {turn.refs.map((r) => (
              <span
                className="chip"
                key={r.kind === "file" ? `f:${r.path}` : `n:${r.id}`}
              >
                <Icon name={r.kind === "note" ? "note" : "clip"} />
                <span>
                  {r.kind === "file"
                    ? r.path.split(/[\\/]/).pop() || r.path
                    : wb.workspace?.notes.find((n) => n.id === r.id)?.title ??
                      r.id}
                </span>
              </span>
            ))}
          </div>
        )}
        <div>{turn.prompt}</div>
      </div>

      {/* Agent header */}
      <div className="ahead">
        {profile && <ProviderLogo provider={profile.provider} size={14} />}
        <b>{turn.model}</b>
        <span className={`tag ${tagClassForState(state)}`}>
          {stateNames[state]}
          {state === "run" && isLast && ` ${fmtMmss(elapsedSeconds)}`}
        </span>
        <span>
          {state === "done"
            ? `用时 ${fmtDuration(turn.elapsed || task.elapsed)}`
            : state === "stop"
              ? `用时 ${fmtDuration(turn.elapsed)}`
              : turn.time}
        </span>
      </div>

      {/* Tool steps */}
      {(turn.steps.length > 0 || (state === "run" && isLast)) && (
        <div className="steps">
          {turn.steps.map((step) => (
            <div key={step.id}>
              <span>✓</span>
              {step.name}
              {step.input ? ` · ${step.input.slice(0, 96)}` : ""}
            </div>
          ))}
          {state === "run" && isLast && (
            <div className="now">
              <Meter active />
              <i>{turn.reply || "正在处理…"}</i>
              <button
                type="button"
                className="btn sec"
                onClick={handleStop}
              >
                停止 <kbd>Esc</kbd>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Inline approval block */}
      {showApprove && (
        <Fragment>
          {turn.reply && <p className="wb-reply-para">{turn.reply}</p>}
          <div className="approve">
            <div className="q">
              <Icon name="shield" />
              <span>{turn.approval?.title || "允许执行以下操作？"}</span>
            </div>
            <pre className="wb-approve-pre">
              {turn.approval?.details ||
                turn.command ||
                (turn.planned_file ? `修改 ${turn.planned_file}` : "执行操作")}
            </pre>
            <div className="inline-acts">
              <button
                type="button"
                className="btn pri"
                disabled={approving}
                onClick={() => void handleDecision("allow_once")}
              >
                允许本次 <kbd className="wb-key-hint">Y</kbd>
              </button>
              <button
                type="button"
                className="btn sec"
                disabled={approving || isReadOnly}
                title={isReadOnly ? "只读模式下不可总是允许" : undefined}
                onClick={() => void handleDecision("allow_session")}
              >
                总是允许 <kbd>A</kbd>
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={approving}
                onClick={() => void handleDecision("deny")}
              >
                拒绝 <kbd>N</kbd>
              </button>
            </div>
          </div>
        </Fragment>
      )}

      {/* Wait state */}
      {state === "wait" && isLast && !showApprove && (
        <div className="done-approve">
          <Icon name="clock" />
          <span>{turn.reply || "已加入队列，其他任务结束后自动开始。"}</span>
          <button type="button" className="btn ghost" onClick={handleStop}>
            取消排队
          </button>
        </div>
      )}

      {/* Reply body (skip when running without final output or waiting for approval) */}
      {!(state === "run" && isLast) &&
        !(state === "wait" && isLast) &&
        !showApprove &&
        renderReplyWithLinks(turn.reply, (p) => wb.showCode(p))}

      {/* Error block */}
      {turn.error && (
        <div className={`errblk ${logExpanded ? "open" : ""}`.trim()}>
          <div className="eh">
            <Icon name="shield" />
            <b>执行出错</b>
            <span className="sp" />
            {hasMoreLog && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => setLogExpanded((v) => !v)}
              >
                {logExpanded ? "收起日志" : "展开日志"}
              </button>
            )}
          </div>
          <pre className="elog wb-err-log">{shownErr}</pre>
          <div className="wb-err-acts">
            <button
              type="button"
              className="btn pri"
              onClick={() => onRetry(turn.prompt)}
            >
              重试
            </button>
            <button
              type="button"
              className="btn sec"
              onClick={() => wb.showTerminal(true)}
            >
              打开终端
            </button>
            {canRollback && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => void handleRollback()}
              >
                回滚到转折点
              </button>
            )}
          </div>
        </div>
      )}

      {/* Stop / Denied banner */}
      {state === "stop" && (
        <div className="done-approve">
          <Icon name="x" />
          <span>
            {turn.denied ? "已拒绝操作，文件保持不变。" : "本轮已停止。"}
          </span>
          <button
            type="button"
            className="btn ghost"
            onClick={() => onRetry(turn.prompt)}
          >
            重新执行
          </button>
        </div>
      )}

      {/* Honest 2-line couplet */}
      {couplet && (
        <div className="couplet">
          {couplet[0]}
          <br />
          {couplet[1]}
        </div>
      )}

      {/* Action row */}
      {!(state === "run" && isLast) && !showApprove && (
        <div className="actions">
          <button
            type="button"
            className="ib"
            aria-label="复制回复"
            data-tip="复制回复"
            onClick={() => void handleCopy()}
          >
            <Icon name="copy" />
          </button>
          <button
            type="button"
            className="ib"
            aria-label="重新执行"
            data-tip="重新执行"
            onClick={() => onRetry(turn.prompt)}
          >
            <Icon name="retry" />
          </button>
          <button
            type="button"
            className="ib"
            aria-label="回滚到本轮开始前"
            data-tip="回滚到本轮开始前"
            disabled={!canRollback}
            onClick={() => void handleRollback()}
          >
            <Icon name="undo" />
          </button>
          <span className="volta">
            <Icon name="volta" />
            <span>转折点 {fmtShortTime(turn.time)}</span>
          </span>
          <span className="sp" />
          {turn.changed_files.length > 0 && task.files.length > 0 && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => wb.showReview(turn.changed_files[0].path)}
            >
              审阅 {turn.changed_files.length} 个文件
            </button>
          )}
        </div>
      )}
    </div>
  );
}

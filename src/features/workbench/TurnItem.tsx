import { Fragment, useState, type ReactNode } from "react";
import {
  Icon,
  LOADER_META,
  Loader,
  ProviderLogo,
  stepAnimKind,
} from "../../components/visual";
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
  formatDisplayTime,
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

const TRAILING_PUNCT_RE = /^[。，；：、！？）.,;:)!?]+/;

function safeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function renderTextWithFileLinks(
  text: string,
  keyPrefix: string,
  onOpenFile: (path: string) => void,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let cursor = 0;
  const regex = new RegExp(FILE_PATH_REGEX.source, "g");
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (match.index > cursor) {
      parts.push(text.slice(cursor, match.index));
    }
    const path = match[1];
    const afterStart = match.index + match[0].length;
    const punctMatch = TRAILING_PUNCT_RE.exec(text.slice(afterStart));
    const trailingPunct = punctMatch ? punctMatch[0] : "";

    parts.push(
      <span className="wb-lk-group" key={`${keyPrefix}-f-${match.index}`}>
        <button
          type="button"
          className="lk"
          onClick={() => onOpenFile(path)}
        >
          {path}
        </button>
        {trailingPunct}
      </span>,
    );
    cursor = afterStart + trailingPunct.length;
    regex.lastIndex = cursor;
    match = regex.exec(text);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

const INLINE_MD_RE =
  /(`[^`]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|(?<!\w)\*(?!\s)[^*\n]+(?<!\s)\*(?!\w)|\[[^\]\n]+\]\([^)\s]+\))/g;

function renderInlineMarkdown(
  text: string,
  keyPrefix: string,
  onOpenFile: (path: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  const regex = new RegExp(INLINE_MD_RE.source, "g");
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (match.index > cursor) {
      nodes.push(
        ...renderTextWithFileLinks(
          text.slice(cursor, match.index),
          `${keyPrefix}-t-${cursor}`,
          onOpenFile,
        ),
      );
    }
    const tok = match[0];
    const key = `${keyPrefix}-m-${match.index}`;
    if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(
        <code className="wb-md-code" key={key}>
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(
        <strong key={key}>
          {renderTextWithFileLinks(tok.slice(2, -2), `${key}-b`, onOpenFile)}
        </strong>,
      );
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      nodes.push(
        <del key={key}>
          {renderTextWithFileLinks(tok.slice(2, -2), `${key}-d`, onOpenFile)}
        </del>,
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(
        <em key={key}>
          {renderTextWithFileLinks(tok.slice(1, -1), `${key}-i`, onOpenFile)}
        </em>,
      );
    } else if (tok.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      const url = linkMatch ? safeExternalUrl(linkMatch[2]) : null;
      if (linkMatch && url) {
        nodes.push(
          <a
            key={key}
            className="lk"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(tok);
      }
    }
    cursor = match.index + tok.length;
    match = regex.exec(text);
  }
  if (cursor < text.length) {
    nodes.push(
      ...renderTextWithFileLinks(
        text.slice(cursor),
        `${keyPrefix}-tail`,
        onOpenFile,
      ),
    );
  }
  return nodes;
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line.trim());
}

function ReplyMarkdown({
  text,
  onOpenFile,
  onCopyCode,
}: {
  text: string;
  onOpenFile: (path: string) => void;
  onCopyCode: (code: string) => void;
}) {
  if (!text) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^```([\w.+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || "text";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      blocks.push(
        <div className="wb-md-pre-wrap" key={`pre-${i}`}>
          <div className="wb-md-pre-head">
            <span>{lang}</span>
            <button
              type="button"
              className="ib"
              aria-label="复制代码"
              data-tip="复制代码"
              onClick={() => onCopyCode(codeText)}
            >
              <Icon name="copy" size={13} />
            </button>
          </div>
          <pre className="wb-md-pre">
            <code>{codeText}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const cls = `wb-md-h wb-md-h${level}`;
      const content = renderInlineMarkdown(heading[2], `h-${i}`, onOpenFile);
      blocks.push(
        level === 1 ? (
          <h3 className={cls} key={`h-${i}`}>
            {content}
          </h3>
        ) : level === 2 ? (
          <h4 className={cls} key={`h-${i}`}>
            {content}
          </h4>
        ) : (
          <h5 className={cls} key={`h-${i}`}>
            {content}
          </h5>
        ),
      );
      i += 1;
      continue;
    }

    // Pipe table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      blocks.push(
        <div className="wb-md-table-wrap" key={`tbl-${i}`}>
          <table className="wb-md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>
                    {renderInlineMarkdown(h, `th-${i}-${hi}`, onOpenFile)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>
                      {renderInlineMarkdown(
                        row[ci] ?? "",
                        `td-${i}-${ri}-${ci}`,
                        onOpenFile,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote className="wb-md-quote" key={`q-${i}`}>
          {quoteLines.map((ql, qi) => (
            <div key={qi}>
              {renderInlineMarkdown(ql, `q-${i}-${qi}`, onOpenFile)}
            </div>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul className="wb-md-list" key={`ul-${i}`}>
          {items.map((it, ii) => (
            <li key={ii}>
              {renderInlineMarkdown(it, `ul-${i}-${ii}`, onOpenFile)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol className="wb-md-list" key={`ol-${i}`}>
          {items.map((it, ii) => (
            <li key={ii}>
              {renderInlineMarkdown(it, `ol-${i}-${ii}`, onOpenFile)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      if (
        lines[i].includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="wb-reply-para">
        {paraLines.map((pl, pi) => (
          <Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInlineMarkdown(pl, `p-${i}-${pi}`, onOpenFile)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="wb-md">{blocks}</div>;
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
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(() => new Set());

  const profile = findProfile(wb.snapshot, turn.profile_id);
  const state = isLast ? task.state : turn.state;
  const aheadKind = stepAnimKind(state, task.title, turn);
  const showApprove = Boolean(turn.approval) || (state === "ask" && isLast);
  const couplet = deriveCouplet(turn);
  const canRollback =
    !["run", "ask", "wait", "closed"].includes(task.state) &&
    Boolean(turn.snapshot_ref);
  const isReadOnly = task.mode === "ReadOnly";

  const toggleStep = (id: string) => {
    setExpandedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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
    if (!turn.snapshot_ref) return;
    const { removedTurns, removedCommits } = estimateRollbackStats(task, index);
    const body = `将恢复 ${task.branch || "当前目录"} 的工作区快照，移除最近 ${removedTurns} 轮对话和 ${removedCommits} 条提交。这一轮的指令会放回输入框。`;
    const ok = await wb.confirm("回滚到转折点？", body, "回滚", true);
    if (!ok) return;
    try {
      const rolledBack = await invokeRollback(wb, task.id, turn.id);
      if (rolledBack) {
        onRestorePrompt(turn.prompt);
        wb.notify("已回滚到转折点，指令已放回输入框");
      }
    } catch (err) {
      wb.reportError(err);
    }
  };

  const handleCopy = async () => {
    const isFallbackPrompt = !turn.reply;
    try {
      await navigator.clipboard.writeText(turn.reply || turn.prompt);
      wb.notify(isFallbackPrompt ? "已复制指令" : "已复制回复");
    } catch (err) {
      wb.reportError(err);
    }
  };

  const handleCopyCode = (code: string) => {
    void navigator.clipboard
      .writeText(code)
      .then(() => wb.notify("已复制代码"))
      .catch(wb.reportError);
  };

  const handleStop = () => {
    void invokeStopTurn(wb, task.id, turn.id).catch(wb.reportError);
  };

  const errLines = turn.error ? turn.error.split("\n") : [];
  const hasMoreLog = errLines.length > 5;
  const shownErr =
    logExpanded || !hasMoreLog
      ? turn.error
      : `${errLines.slice(0, 4).join("\n")}\n…`;

  const displayTime = formatDisplayTime(turn.time);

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
        <Loader kind={aheadKind} size={15} />
        <span className={`tag ${tagClassForState(state)}`}>
          {stateNames[state]}
          {state === "run" && isLast && ` ${fmtMmss(elapsedSeconds)}`}
        </span>
        <span>
          {state === "done"
            ? `用时 ${fmtDuration(turn.elapsed || task.elapsed)}`
            : state === "stop"
              ? `用时 ${fmtDuration(turn.elapsed)}`
              : displayTime}
        </span>
      </div>

      {/* Tool steps */}
      {turn.steps.length > 0 && (
        <div className="steps">
          {turn.steps.map((step) => {
            const open = expandedSteps.has(step.id);
            const hasDetail = Boolean(step.input || step.output);
            return (
              <div key={step.id}>
                {hasDetail ? (
                  <button
                    type="button"
                    className="wb-step-btn"
                    aria-expanded={open}
                    onClick={() => toggleStep(step.id)}
                  >
                    <span className="wb-step-mark">✓</span>
                    <span className="wb-step-text">
                      {step.name}
                      {step.input ? ` · ${step.input}` : ""}
                    </span>
                  </button>
                ) : (
                  <div>
                    <span>✓</span>
                    {step.name}
                  </div>
                )}
                {open && (
                  <div className="wb-step-detail">
                    {step.input && (
                      <>
                        <div className="wb-step-detail-label">输入</div>
                        <div>{step.input}</div>
                      </>
                    )}
                    {step.output && (
                      <>
                        <div
                          className="wb-step-detail-label"
                          style={step.input ? { marginTop: 6 } : undefined}
                        >
                          输出
                        </div>
                        <div>{step.output}</div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Active thinking / running card */}
      {state === "run" && isLast && (
        <div className="think-card">
          <Loader kind={aheadKind} size={20} />
          <div className="tc-body">
            <div className="tc-title">
              <span>{turn.model}</span>
              <span className={`px-mode ${aheadKind}`}>
                {LOADER_META[aheadKind].label}
              </span>
              <em>{fmtMmss(elapsedSeconds)}</em>
            </div>
            <div className="tc-text">
              {turn.steps.length > 0
                ? `${turn.steps[turn.steps.length - 1].name}${turn.steps[turn.steps.length - 1].input ? ` · ${turn.steps[turn.steps.length - 1].input}` : ""}`
                : turn.reply || "正在思考…"}
            </div>
          </div>
          <button type="button" className="btn sec" onClick={handleStop}>
            停止 <kbd>Esc</kbd>
          </button>
        </div>
      )}

      {/* Live streaming reply body while running */}
      {state === "run" && isLast && turn.reply && (
        <div className="wb-live-reply">
          <ReplyMarkdown
            text={turn.reply}
            onOpenFile={(p) => wb.showCode(p)}
            onCopyCode={handleCopyCode}
          />
        </div>
      )}

      {/* Inline approval block */}
      {showApprove && (
        <Fragment>
          {turn.reply && (
            <ReplyMarkdown
              text={turn.reply}
              onOpenFile={(p) => wb.showCode(p)}
              onCopyCode={handleCopyCode}
            />
          )}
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
                data-tip={isReadOnly ? "只读模式下不可总是允许" : undefined}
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
          <Loader kind="waiting" size={18} />
          <span>{turn.reply || "已加入队列，其他任务结束后自动开始。"}</span>
          <button type="button" className="btn ghost" onClick={handleStop}>
            取消排队
          </button>
        </div>
      )}

      {/* Reply body */}
      {!(state === "run" && isLast) &&
        !(state === "wait" && isLast) &&
        !showApprove && (
          <ReplyMarkdown
            text={turn.reply}
            onOpenFile={(p) => wb.showCode(p)}
            onCopyCode={handleCopyCode}
          />
        )}

      {/* Error block */}
      {turn.error && (
        <div className={`errblk ${logExpanded ? "open" : ""}`.trim()}>
          <div className="eh">
            <Loader kind="failed" size={20} />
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
          <Loader kind="failed" size={18} />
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
            aria-label={turn.reply ? "复制回复" : "复制指令"}
            data-tip={turn.reply ? "复制回复" : "复制指令"}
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
            data-tip={
              canRollback ? "回滚到本轮开始前" : "无可用转折点快照"
            }
            disabled={!canRollback}
            onClick={() => void handleRollback()}
          >
            <Icon name="undo" />
          </button>
          <span className="volta">
            <Icon name="volta" />
            <span>转折点 {displayTime}</span>
          </span>
          <span className="sp" />
          {turn.changed_files.length > 0 && (
            <button
              type="button"
              className="btn ghost"
              onClick={() =>
                task.files.length > 0
                  ? wb.showReview(turn.changed_files[0].path)
                  : wb.showInspector("history")
              }
            >
              {task.files.length > 0
                ? `审阅 ${turn.changed_files.length} 个文件`
                : `查看 ${turn.changed_files.length} 个已提交文件`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

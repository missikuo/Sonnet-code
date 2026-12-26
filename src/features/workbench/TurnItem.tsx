import {quote} from "../../ipc/excerpts";
import { TabList, useSmoothStream } from "../../components/ui";
import { FENCE_OPEN_RE, HEADING_RE, isTableSeparator, prepareStreamingMarkdown } from "./streamMarkdown";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Icon,
  Loader,
  ProviderLogo,
  stepAnimKind,
} from "../../components/visual";
import { desktop, type ApprovalDecision, type InputQuestion, type Task, type Turn } from "../../ipc";
import { stateNames } from "../context";
import type { WorkbenchProps } from "./types";
import { feedbackAvailable, setTurnFeedback, useTurnFeedback } from "./feedback";
import {
  FILE_PATH_REGEX,
  findProfile,
  fmtDuration,
  fmtMmss,
  formatDisplayTime,
  invokeApprove,
  openRollbackMenu,
  invokeStopTurn,
  isCommandStep,
  isOverlayOpen,
  summarizeTurnWork,
  tagClassForState,
} from "./utils";
import { DelegationCard } from "./ChildCards";

interface TurnItemProps {
  wb: WorkbenchProps;
  task: Task;
  turn: Turn;
  index: number;
  isLast: boolean;
  elapsedSeconds: number;
  onRetry: (prompt: string) => void;
  onRevise: (turn: Turn, replacement?: string) => Promise<boolean>;
  /** 在右侧面板的子会话标签里渲染：去掉撤回 / 编辑 / 回滚这些要在主区完成的操作 */
  inPanel?: boolean;
}

/**
 * 问题卡：编号选项，数字键 1–9 直选，↵ 提交 / 下一题，Esc 跳过；
 * 最后一行是「其他答案」输入（仅当问题接受自由文本）+「跳过」。多题时顶部用 Q1 · Q2 小标签逐题切换。
 * 「跳过」= 以 null 回答，后端按拒绝处理整组追问。
 */
function UserInputForm({
  questions,
  message,
  submit,
}: {
  questions: InputQuestion[];
  message: string;
  submit: (answers: Record<string, string[]> | null) => Promise<void>;
}) {
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [active, setActive] = useState(0);
  const formRef = useRef<HTMLFormElement | null>(null);
  const answers = Object.fromEntries(questions.map(({ id, multiple }) => {
    const text = (custom[id] ?? "").trim();
    const selected = choices[id] ?? [];
    return [id, text ? (multiple ? [...new Set([...selected, text])] : [text]) : selected];
  }));
  const ready = questions.every(({ id, required }) => !required || answers[id].length > 0);
  const current = questions[Math.min(active, Math.max(0, questions.length - 1))];
  const isLastQ = active >= questions.length - 1;

  const pick = (question: InputQuestion, label: string, on?: boolean) => {
    const selected = choices[question.id] ?? [];
    const next = question.multiple
      ? (on ?? !selected.includes(label))
        ? [...selected.filter((l) => l !== label), label]
        : selected.filter((l) => l !== label)
      : [label];
    setChoices((prev) => ({ ...prev, [question.id]: next }));
    if (!question.multiple) setCustom((prev) => ({ ...prev, [question.id]: "" }));
  };

  const doSubmit = async (value: Record<string, string[]> | null) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await submit(value);
    } finally {
      setSubmitting(false);
    }
  };

  const advance = () => {
    if (!isLastQ) {
      setActive((i) => i + 1);
      return;
    }
    if (ready) void doSubmit(answers);
  };

  // 数字键直选 / ↵ 提交 / Esc 跳过：只在焦点不在其他输入框时生效
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || submitting) return;
      if (isOverlayOpen()) return;
      const target = e.target as HTMLElement | null;
      const isChoice =
        target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox");
      const inField =
        !!target &&
        !isChoice &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      const inOwnField = inField && !!formRef.current?.contains(target);
      if (inField && !inOwnField) return;
      if (!inField && current && /^[1-9]$/.test(e.key)) {
        const option = current.options[Number(e.key) - 1];
        if (!option) return;
        e.preventDefault();
        pick(current, option.label);
        return;
      }
      const enterScope =
        !target || target === document.body || (!!formRef.current?.contains(target) && target.tagName !== "BUTTON");
      if (e.key === "Enter" && !e.shiftKey && !inField && enterScope) {
        e.preventDefault();
        advance();
        return;
      }
      if (e.key === "Escape" && !inField) {
        e.preventDefault();
        void doSubmit(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <form ref={formRef} className="wb-qcard" onSubmit={(event) => {
      event.preventDefault();
      advance();
    }}>
      {message && <pre className="wb-approve-pre wb-qmsg">{message}</pre>}
      {questions.length > 1 && (
        <TabList className="wb-qtabs edge-fade" label="问题">
          {questions.map((question, qi) => (
            <button
              key={question.id}
              type="button"
              role="tab"
              aria-selected={qi === active}
              className={`wb-qtab ${qi === active ? "on" : ""} ${answers[question.id].length ? "done" : ""}`.trim()}
              onClick={() => setActive(qi)}
              title={question.header || question.question}
            >
              Q{qi + 1}
              {answers[question.id].length > 0 && <Icon name="check" size={10} />}
            </button>
          ))}
        </TabList>
      )}
      {current && (
        <fieldset key={current.id} className="wb-qbody" disabled={submitting}>
          <legend className="wb-qtitle">{current.question}</legend>
          {current.options.map((option, oi) => {
            const selected = (choices[current.id] ?? []).includes(option.label);
            return (
              <label key={option.label} className={`wb-qopt ${selected ? "on" : ""}`.trim()}>
                <input
                  name={current.id}
                  type={current.multiple ? "checkbox" : "radio"}
                  checked={selected}
                  onChange={(event) => pick(current, option.label, event.target.checked)}
                />
                <span className="wb-qnum">{oi < 9 ? oi + 1 : "·"}</span>
                <span className="wb-qlabel">
                  {option.label}
                  {option.description && <small>{option.description}</small>}
                </span>
              </label>
            );
          })}
          <div className="wb-qother">
            {current.accepts_text ? (
              <input
                className="tinput sm"
                value={custom[current.id] ?? ""}
                aria-label={`${current.header || current.question}的其他答案`}
                placeholder="其他答案…"
                onChange={(event) => {
                  const value = event.target.value;
                  setCustom((prev) => ({ ...prev, [current.id]: value }));
                  if (!current.multiple) setChoices((prev) => ({ ...prev, [current.id]: [] }));
                }}
              />
            ) : (
              <span className="wb-qhint">数字键 1–{Math.min(9, current.options.length)} 选择</span>
            )}
            <button type="button" className="btn ghost" disabled={submitting} onClick={() => void doSubmit(null)}>
              跳过 <kbd>Esc</kbd>
            </button>
            <button
              type="submit"
              className="btn pri"
              disabled={submitting || (isLastQ && !ready)}
            >
              {isLastQ ? "提交" : "下一题"} <kbd>↵</kbd>
            </button>
          </div>
        </fieldset>
      )}
      {!current && (
        <div className="wb-qother">
          <span className="wb-qhint" />
          <button type="button" className="btn ghost" disabled={submitting} onClick={() => void doSubmit(null)}>拒绝</button>
          <button type="submit" className="btn pri" disabled={submitting}>继续 <kbd>↵</kbd></button>
        </div>
      )}
    </form>
  );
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
  depth = 0,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  const regex = new RegExp(INLINE_MD_RE.source, "g");
  let match: RegExpExecArray | null = regex.exec(text);
  const renderNested = (inner: string, nestedKey: string) =>
    depth < 4
      ? renderInlineMarkdown(inner, nestedKey, onOpenFile, depth + 1)
      : renderTextWithFileLinks(inner, nestedKey, onOpenFile);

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
          {renderNested(tok.slice(2, -2), `${key}-b`)}
        </strong>,
      );
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      nodes.push(
        <del key={key}>
          {renderNested(tok.slice(2, -2), `${key}-d`)}
        </del>,
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      nodes.push(
        <em key={key}>
          {renderNested(tok.slice(1, -1), `${key}-i`)}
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

function tableAlignment(cell: string): "left" | "center" | "right" | undefined {
  if (cell.endsWith(":")) return cell.startsWith(":") ? "center" : "right";
  if (cell.startsWith(":")) return "left";
}

const LIST_ITEM = /^([\t ]*)([-*]|\d+\.)([\t ]+)(.*)$/;

function listColumn(whitespace: string, start = 0): number {
  let column = start;
  for (const character of whitespace) {
    column += character === "\t" ? 4 - (column % 4) : 1;
  }
  return column;
}

function readListItem(line: string | undefined) {
  const match = line?.match(LIST_ITEM);
  if (!match) return null;
  const [, prefix, marker, gap, text] = match;
  const indent = listColumn(prefix);
  const end = indent + marker.length;
  const gapWidth = listColumn(gap, end) - end;
  return {
    indent,
    contentColumn: end + (gapWidth <= 4 ? gapWidth : 1),
    start: marker.endsWith(".") ? Number.parseInt(marker, 10) : undefined,
    text,
  };
}

function renderReplyList(
  lines: string[],
  start: number,
  first: NonNullable<ReturnType<typeof readListItem>>,
  onOpenFile: (path: string) => void,
): { node: ReactNode; next: number } {
  const ordered = first.start !== undefined;
  const List = ordered ? "ol" : "ul";
  const items: ReactNode[] = [];
  let next = start;
  let item = first;

  while (true) {
    const line = next++;
    const children: ReactNode[] = [];
    let followingLine = next;
    while (followingLine < lines.length && !lines[followingLine].trim()) followingLine++;
    let following = readListItem(lines[followingLine]);
    while (following && following.indent >= item.contentColumn) {
      const child = renderReplyList(lines, followingLine, following, onOpenFile);
      children.push(child.node);
      next = child.next;
      followingLine = next;
      while (followingLine < lines.length && !lines[followingLine].trim()) followingLine++;
      following = readListItem(lines[followingLine]);
    }
    items.push(
      <li key={line}>
        {renderInlineMarkdown(item.text, `li-${line}`, onOpenFile)}
        {children}
      </li>,
    );
    if (!following || following.indent < first.indent || (following.start !== undefined) !== ordered) break;
    item = following;
    next = followingLine;
  }

  return {
    node: <List className="wb-md-list" key={`list-${start}`} start={first.start}>{items}</List>,
    next,
  };
}


function ReplyMarkdown({
  text: rawText,
  onOpenFile,
  onCopyCode,
  streaming = false,
}: {
  text: string;
  onOpenFile: (path: string) => void;
  onCopyCode: (code: string) => void;
  streaming?: boolean;
}) {
  // vibedesign 030：流式时按稳定速度放字（完成 / 停止立即放完），并补齐末尾未闭合的标记，
  // 避免半截的 **、[链接](、``` 先按普通文字画出来、闭合时再跳变
  const smooth = useSmoothStream(rawText, streaming);
  const text = streaming ? prepareStreamingMarkdown(smooth) : rawText;
  if (!text) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    // 以块的起始行作 key：流式追加时已有块不会被重新挂载（新块才有入场动画）
    const start = i;
    const line = lines[i];

    // Fenced code block
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const lang = fence[1].trim().split(/\s+/)[0] || "text";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      blocks.push(
        <div className="wb-md-pre-wrap" key={`pre-${start}`}>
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
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      const cls = `wb-md-h wb-md-h${level}`;
      const content = renderInlineMarkdown(heading[2], `h-${i}`, onOpenFile);
      blocks.push(
        level === 1 ? (
          <h3 className={cls} key={`h-${start}`}>
            {content}
          </h3>
        ) : level === 2 ? (
          <h4 className={cls} key={`h-${start}`}>
            {content}
          </h4>
        ) : (
          <h5 className={cls} key={`h-${start}`}>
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
      const alignment = splitTableCells(lines[i + 1]).map(tableAlignment);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      blocks.push(
        <div className="wb-md-table-wrap" key={`tbl-${start}`}>
          <table className="wb-md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} scope="col" style={alignment[hi] ? { textAlign: alignment[hi] } : undefined}>
                    {renderInlineMarkdown(h, `th-${start}-${hi}`, onOpenFile)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={alignment[ci] ? { textAlign: alignment[ci] } : undefined}>
                      {renderInlineMarkdown(
                        row[ci] ?? "",
                        `td-${start}-${ri}-${ci}`,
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
        <blockquote className="wb-md-quote" key={`q-${start}`}>
          {quoteLines.map((ql, qi) => (
            <div key={qi}>
              {renderInlineMarkdown(ql, `q-${i}-${qi}`, onOpenFile)}
            </div>
          ))}
        </blockquote>,
      );
      continue;
    }

    const item = readListItem(line);
    if (item) {
      const list = renderReplyList(lines, i, item, onOpenFile);
      blocks.push(list.node);
      i = list.next;
      continue;
    }

    // Paragraph (consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE_OPEN_RE.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !LIST_ITEM.test(lines[i])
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
    if (paraLines.length === 0) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${start}`} className="wb-reply-para">
        {paraLines.map((pl, pi) => (
          <Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInlineMarkdown(pl, `p-${i}-${pi}`, onOpenFile)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div className={`wb-md ${streaming ? "streaming" : ""}`.trim()} aria-busy={streaming || undefined}>
      {blocks}
    </div>
  );
}

/** 把工具名映射成「已执行命令 / 已读取 …」这类完成态动词；识别不了就保留原名。 */
function stepVerb(name: string): string {
  if (isCommandStep(name)) return "已执行命令";
  if (/^(read|view|cat|open)|读取|阅读|查看/i.test(name)) return "已读取";
  if (/edit|write|patch|create|apply|编辑|写入|修改|新建/i.test(name)) return "已编辑";
  if (/search|grep|glob|find|检索|搜索|查找/i.test(name)) return "已检索";
  if (/fetch|web|browse|网页/i.test(name)) return "已访问";
  if (/todo|plan|计划|待办/i.test(name)) return "已更新计划";
  return name;
}

const FAIL_STATUS = new Set(["failed", "declined", "rejected"]);
const OK_STATUS = new Set(["completed", "accepted"]);

/** 等宽耗时：12s / 3m05s */
function fmtSecs(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(s % 60).padStart(2, "0")}s`;
}

/**
 * 工具组：「查看 N 个步骤 ⌄」，展开后是带 1px 引导线的白底细边卡片，上下 mask 渐隐；
 * 运行中默认展开、箭头 ±1px 轻晃；结束后自动折叠并显示等宽用时。
 */
/**
 * 深度思考块：「深度思考 ⌄」，与工具组同一套卡片（白底细边、左侧 1px 引导线、上下 mask 渐隐）。
 * 内容只来自提供方真实下发的推理文本（turn.reasoning）；思考中默认展开并跟随到底部，
 * 推理段一结束就自动折叠，右侧显示推理流实际持续的时长（turn.reasoning_ms）。
 *
 * 后端只有累计的 reasoning_ms，没有「推理段结束」事件，所以在前端按本轮的先后顺序推断：
 * 记下推理文本最后一次增长时「之后才会出现的内容」（工具步骤、审批、计划、正文）的签名，
 * 签名一变（第一个工具步骤 / 审批 / 计划 / 正文到达）即视为推理段结束；推理再次增长则重新进入思考。
 * 用户手动展开或折叠过之后，不再自动改动。
 */
function afterReasoningSignature(turn: Turn): string {
  return [
    turn.steps.length,
    turn.reply.length > 0 ? 1 : 0,
    turn.approval?.id ?? "",
    turn.pending_approvals.length,
    turn.proposed_plan ? 1 : 0,
  ].join("|");
}

function hasContentAfterReasoning(turn: Turn): boolean {
  return (
    turn.steps.length > 0 ||
    turn.reply.length > 0 ||
    Boolean(turn.approval) ||
    turn.pending_approvals.length > 0 ||
    Boolean(turn.proposed_plan)
  );
}

function ThinkingBlock({
  turn,
  running,
  onOpenFile,
  onCopyCode,
}: {
  turn: Turn;
  running: boolean;
  onOpenFile: (path: string) => void;
  onCopyCode: (code: string) => void;
}) {
  const text = turn.reasoning ?? "";
  const signature = afterReasoningSignature(turn);
  // 推理文本最后一次增长时的签名；挂载时若后续内容已经出现，说明推理段早已结束（null）。
  const [segment, setSegment] = useState(() => ({
    len: text.length,
    sig: hasContentAfterReasoning(turn) ? null : signature,
  }));
  if (text.length !== segment.len) {
    // 渲染期派生状态：推理增长（新的推理段或继续流式）时记下当下签名。
    setSegment({ len: text.length, sig: signature });
  }
  const live = running && segment.sig === signature;

  const [open, setOpen] = useState(live);
  const manual = useRef(false);
  const wasLive = useRef(live);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!manual.current) {
      if (wasLive.current && !live) setOpen(false);
      if (!wasLive.current && live) setOpen(true);
    }
    wasLive.current = live;
  }, [live]);
  useEffect(() => {
    const el = scrollRef.current;
    if (live && open && el) el.scrollTop = el.scrollHeight;
  }, [text, live, open]);

  const seconds = (turn.reasoning_ms ?? 0) / 1000;
  return (
    <div className={`wb-act wb-think ${open ? "open" : ""} ${live ? "running" : ""}`.trim()}>
      <button
        type="button"
        className="wb-act-head"
        aria-expanded={open}
        onClick={() => {
          manual.current = true;
          setOpen((v) => !v);
        }}
      >
        <Icon name="think" size={13} />
        <span>深度思考</span>
        <Icon name="down" size={12} className="wb-act-chev" />
        {!live && seconds > 0 && (
          <span className="wb-act-time" data-tip={`思考用时 ${fmtDuration(Math.max(1, Math.round(seconds)))}`}>
            {seconds < 1 ? "< 1 秒" : fmtSecs(seconds)}
          </span>
        )}
      </button>
      {open && (
        <div className="wb-act-body">
          <div className="wb-act-card">
            <div className="wb-act-scroll wb-think-scroll" ref={scrollRef}>
              <ReplyMarkdown
                text={text}
                streaming={live}
                onOpenFile={onOpenFile}
                onCopyCode={onCopyCode}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StepGroup({ turn, running, label }: { turn: Turn; running: boolean; label?: string }) {
  const [open, setOpen] = useState(running);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const wasRunning = useRef(running);
  useEffect(() => {
    // 运行 → 结束：自动折叠；重新运行：自动展开
    if (wasRunning.current && !running) setOpen(false);
    if (!wasRunning.current && running) setOpen(true);
    wasRunning.current = running;
  }, [running]);

  const toggleStep = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const count = turn.steps.length;
  return (
    <div className={`wb-act ${open ? "open" : ""} ${running ? "running" : ""}`.trim()}>
      <button
        type="button"
        className="wb-act-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="term" size={13} />
        <span>{label ?? `查看 ${count} 个步骤`}</span>
        <Icon name="down" size={12} className="wb-act-chev" />
      </button>
      {open && (
        <div className="wb-act-body">
          <div className="wb-act-card">
            <div className="wb-act-scroll">
            {turn.steps.map((step, si) => {
              const status = step.status ?? "";
              const live = running && si === count - 1 && !status;
              const failed = FAIL_STATUS.has(status);
              const ok = OK_STATUS.has(status) || (!running && !failed && !status);
              const hasDetail = Boolean(step.input || step.output);
              const stepOpen = expanded.has(step.id);
              const label = ok ? stepVerb(step.name) : step.name;
              return (
                <div key={step.id} className="wb-act-item">
                  <button
                    type="button"
                    className="wb-step-btn"
                    aria-expanded={hasDetail ? stepOpen : undefined}
                    disabled={!hasDetail}
                    onClick={() => toggleStep(step.id)}
                    title={step.status}
                  >
                    <span className={`wb-step-mark ${failed ? "bad" : live ? "live" : ok ? "ok" : "mut"}`}>
                      {failed ? (
                        <Icon name="x" size={12} />
                      ) : live ? (
                        // Poetic Glyphs：运行中的步骤用逐帧字形，不再用旋转 spinner（README：不做旋转）
                        <Loader kind={stepAnimKind("run", step.name, { reply: "", steps: [step] })} size={12} />
                      ) : ok ? (
                        <Icon name="check" size={12} />
                      ) : status === "cancelled" ? (
                        "–"
                      ) : status === "notice" ? (
                        <Icon name="info" size={12} />
                      ) : (
                        "·"
                      )}
                    </span>
                    <span className="wb-step-name">{label}</span>
                    {step.input && <span className="wb-step-text">{step.input.slice(0, 200)}</span>}
                  </button>
                  {stepOpen && (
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
                            style={step.input ? { marginTop: "var(--space-2)" } : undefined}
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
          </div>
        </div>
      )}
    </div>
  );
}

export function TurnItem({
  wb,
  task,
  turn,
  index,
  isLast,
  elapsedSeconds,
  onRetry,
  onRevise,
  inPanel = false,
}: TurnItemProps) {
  const [revision, setRevision] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const revise = async (text?: string) => {
    if (revising || !canRollback) return;
    setRevising(true);
    try {
      if (await onRevise(turn, text)) setRevision(null);
    } catch (error) {
      wb.reportError(error);
    } finally {
      setRevising(false);
    }
  };
  const [logExpanded, setLogExpanded] = useState(false);
  const [approving, setApproving] = useState(false);
  const [executingPlan, setExecutingPlan] = useState(false);
  const feedback = useTurnFeedback(task.id)[turn.id] ?? null;

  const profile = findProfile(wb.snapshot, turn.profile_id);
  const state = isLast ? task.state : turn.state;
  const aheadKind = stepAnimKind(state, task.title, turn);
  const request = isLast && state === "ask" ? turn.approval : null;
  const showApprove = request !== null;
  const running = state === "run" && isLast;
  const [workOpen, setWorkOpen] = useState(false);
  const canRollback =
    !inPanel && !["run", "ask", "wait", "closed"].includes(task.state);

  const handleDecision = async (decision: ApprovalDecision) => {
    if (approving || !request || request.questions) return;
    setApproving(true);
    try {
      await invokeApprove(wb, task.id, turn.id, request.id, decision);
    } catch (err) {
      wb.reportError(err);
    } finally {
      setApproving(false);
    }
  };

  const handleExecutePlan = async () => {
    setExecutingPlan(true);
    try {
      const result = await desktop.executePlan(task.id, turn.id);
      if (result.kind === "conflict") {
        wb.notify("当前目录有任务正在运行，完成后可重试");
      }
      await wb.refreshTask(task.id);
    } catch (error) {
      wb.reportError(error);
    } finally {
      setExecutingPlan(false);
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

  const handleFeedback = (value: "up" | "down") => {
    void setTurnFeedback(task.id, turn.id, feedback === value ? null : value).catch(
      wb.reportError,
    );
  };

  const handleCopyCode = (code: string) => {
    void navigator.clipboard
      .writeText(code)
      .then(() => wb.notify("已复制代码"))
      .catch(wb.reportError);
  };

  const handleStop = () => {
    void invokeStopTurn(wb, task.id, turn.id, true).catch(wb.reportError);
  };

  const errLines = turn.error ? turn.error.split("\n") : [];
  const hasMoreLog = errLines.length > 5;
  const shownErr =
    logExpanded || !hasMoreLog
      ? turn.error
      : `${errLines.slice(0, 4).join("\n")}\n…`;

  const displayTime = formatDisplayTime(turn.time);
  const waitingQueue = state === "wait" && isLast && !showApprove;
  const finishedElapsed =
    state === "done" || state === "stop" || state === "failed" ? turn.elapsed : 0;
  // 回合结束后，思考与工具步骤收进一行折叠头「工作了 N 秒 ›」（T3 Worked for）；运行中照旧逐步展开。
  const workSummary = summarizeTurnWork(turn);
  const hasWork = Boolean(turn.reasoning) || turn.steps.length > 0 || Boolean(workSummary);
  const workHeader = finishedElapsed > 0 || (!running && !isLast && hasWork);
  const showWork = !workHeader || workOpen;
  const delegated =
    wb.workspace?.tasks.filter(
      (child) =>
        child.parent_id === task.id &&
        child.kind === "subagent" &&
        child.parent_turn_id === turn.id,
    ) ?? [];

  return (
    <div className="wb-turn" data-turn={index}>
      <div className="wb-prompt">
      <div className="user wb-user">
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
                    : r.kind==="attachment"?r.name: wb.workspace?.notes.find((n) => n.id === r.id)?.title ??
                      r.id}
                </span>
              </span>
            ))}
          </div>
        )}
        {revision !== null && canRollback ? (
          <textarea autoFocus aria-label="编辑消息" value={revision} disabled={revising}
            onChange={event => setRevision(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              event.stopPropagation();
              if (event.key === "Escape") setRevision(null);
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && (revision.trim() || turn.refs.length)) void revise(revision);
            }} />
        ) : <div className="wb-user-text">{turn.prompt}</div>}
      </div>
      <div className="wb-prompt-actions">
        {revision !== null && canRollback ? <>
          <button className="btn ghost" disabled={revising} onClick={() => setRevision(null)}>取消</button>
          <button className="btn pri" disabled={revising || (!revision.trim() && !turn.refs.length)} onClick={() => void revise(revision)}>编辑并重发</button>
        </> : canRollback && <>
          <button className="ib" aria-label="撤回消息" data-tip="撤回消息" disabled={revising} onClick={() => void revise()}><Icon name="undo" /></button>
          <button className="ib" aria-label="编辑消息" data-tip="编辑消息" disabled={revising} onClick={() => setRevision(turn.prompt)}><Icon name="edit" /></button>
        </>}
        <button className="ib" aria-label="复制消息" data-tip="复制消息" onClick={() => void navigator.clipboard.writeText(turn.prompt).then(() => wb.notify("已复制消息")).catch(wb.reportError)}><Icon name="copy" /></button>
      </div>
      </div>

      {/* 助手头：模型 + 状态 */}
      <div className="ahead">
        {profile && <ProviderLogo provider={profile.provider} size={14} />}
        <b>{turn.model}</b>
        {state === "ask" && isLast ? (
          <span className="wb-pulse-dot" aria-hidden="true" />
        ) : (
          <Loader kind={aheadKind} size={15} />
        )}
        <span className={`tag ${tagClassForState(state)}`}>
          {stateNames[state]}
          {running && ` ${fmtMmss(elapsedSeconds)}`}
        </span>
        <span>{displayTime}</span>
      </div>

      {workHeader && (
        <button
          type="button"
          className={`wb-worked ${workOpen ? "open" : ""}`.trim()}
          aria-expanded={hasWork ? workOpen : undefined}
          disabled={!hasWork}
          data-tip={finishedElapsed > 0 ? `用时 ${fmtDuration(finishedElapsed)}` : undefined}
          onClick={() => setWorkOpen((v) => !v)}
        >
          <span>{finishedElapsed > 0 ? `工作了 ${fmtDuration(finishedElapsed)}` : "工作过程"}</span>
          {hasWork && <Icon name="chev" size={12} className="wb-worked-chev" />}
        </button>
      )}
      {workHeader && workOpen && workSummary && turn.steps.length === 0 && (
        <div className="wb-worked-sum">{workSummary}</div>
      )}

      {/* 深度思考：只在提供方真实下发推理内容时出现 */}
      {showWork && turn.reasoning && (
        <ThinkingBlock
          turn={turn}
          running={running}
          onOpenFile={(p) => wb.showCode(p)}
          onCopyCode={handleCopyCode}
        />
      )}

      {/* 工具组 */}
      {showWork && turn.steps.length > 0 && (
        <StepGroup
          turn={turn}
          running={running}
          label={workHeader ? (workSummary ?? undefined) : undefined}
        />
      )}

      {/* 本轮分派的子代理：状态字形 + 一行结果，可在右栏打开 */}
      {delegated.length > 0 && (
        <div className="wb-deleg-group">
          {delegated.map((child) => (
            <DelegationCard key={child.id} wb={wb} child={child} />
          ))}
        </div>
      )}

      {/* 回答前的等待：轮次头部已经有唯一的实时字形，这里只留一行安静的文字占位。
          300ms 内首块到达则根本不出现（CSS 延迟淡入），出现后与正文共用同一起笔位置、同一行高，
          首块到达时原位替换，不推挤下方内容（vibedesign 017 / 028 / 030）。 */}
      {running && !turn.reply && (
        <div className="wb-answer-wait" role="status" aria-live="polite">
          正在组织回答
        </div>
      )}

      {/* 正文：运行中流式、完成后同一位置，不重新挂载 */}
      {!waitingQueue && (
        <ReplyMarkdown
          text={turn.reply}
          streaming={running}
          onOpenFile={(p) => wb.showCode(p)}
          onCopyCode={handleCopyCode}
        />
      )}

      {/* Inline approval block */}
      {request && (
        <Fragment>
          {turn.pending_approvals.length > 0 && (
            <small>另有 {turn.pending_approvals.length} 项请求待处理</small>
          )}
          {request.questions ? (
            <UserInputForm
              key={request.id}
              questions={request.questions}
              message={request.details}
              submit={async (answers) => {
                try {
                  await desktop.answerInput(task.id, turn.id, request.id, answers);
                  await wb.refreshTask(task.id);
                } catch (error) {
                  wb.reportError(error);
                }
              }}
            />
          ) : <div className="approve">
            <div className="q">
              <span className="wb-pulse-dot" aria-hidden="true" />
              <Icon name="shield" />
              <span>{request.title}</span>
            </div>
            <pre className="wb-approve-pre">
              {request.details ||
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
              {request.can_remember && <button
                type="button"
                className="btn sec"
                disabled={approving}
                onClick={() => void handleDecision("allow_session")}
              >
                本会话允许 <kbd>A</kbd>
              </button>}
              {request.can_remember && <button
                type="button"
                className="btn sec"
                disabled={approving}
                onClick={() => void handleDecision("allow_always")}
              >
                此项目允许
              </button>}
              {request.can_remember && <button
                type="button"
                className="btn sec"
                disabled={approving}
                onClick={() => void handleDecision("allow_global")}
              >
                所有项目允许
              </button>}
              <button
                type="button"
                className="btn ghost"
                disabled={approving}
                onClick={() => void handleDecision("deny")}
              >
                拒绝 <kbd>N</kbd>
              </button>
            </div>
          </div>}
        </Fragment>
      )}

      {turn.proposed_plan && (
        <section className="approve" aria-label="实施计划">
          <ReplyMarkdown
            text={turn.proposed_plan}
            onOpenFile={(path) => wb.showCode(path)}
            onCopyCode={handleCopyCode}
          />
          {isLast && state === "done" && task.kind !== "side" && (
            <div className="inline-acts">
              <button type="button" className="btn pri" onClick={() => void handleExecutePlan()} disabled={executingPlan}>
                执行计划
              </button>
            </div>
          )}
        </section>
      )}

      {/* 排队中：主色呼吸点 */}
      {waitingQueue && (
        <div className="done-approve">
          <span className="wb-pulse-dot" aria-hidden="true" />
          <span>{turn.reply || "已加入队列，其他任务结束后自动开始。"}</span>
          <button type="button" className="btn ghost" onClick={handleStop}>
            取消目录等待
          </button>
        </div>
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
                onClick={(event) => openRollbackMenu(wb, event.currentTarget, task, index)}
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

      {/* 回复操作行：复制 / 赞 / 踩 / 分支 / 引用 / 重试 / 回滚 … 右侧等宽耗时。
          赞 / 踩只在有回复时出现，评价保存在本机会话库。 */}
      {!running && !showApprove && !waitingQueue && (
        <div className="actions wb-actions">
          <button
            type="button"
            className="ib"
            aria-label={turn.reply ? "复制回复" : "复制指令"}
            data-tip={turn.reply ? "复制回复" : "复制指令"}
            onClick={() => void handleCopy()}
          >
            <Icon name="copy" />
          </button>
          {turn.reply && feedbackAvailable() && (
            <>
              <button
                type="button"
                className={`ib wb-fb ${feedback === "up" ? "on" : ""}`.trim()}
                aria-label="有帮助"
                aria-pressed={feedback === "up"}
                data-tip={feedback === "up" ? "取消评价" : "有帮助"}
                onClick={() => handleFeedback("up")}
              >
                <Icon name="thumbup" />
              </button>
              <button
                type="button"
                className={`ib wb-fb ${feedback === "down" ? "on" : ""}`.trim()}
                aria-label="没帮助"
                aria-pressed={feedback === "down"}
                data-tip={feedback === "down" ? "取消评价" : "没帮助"}
                onClick={() => handleFeedback("down")}
              >
                <Icon name="thumbdown" />
              </button>
            </>
          )}
          {task.kind === "root" && wb.createChildTask && turn.reply && (
            <button
              type="button"
              className="ib"
              aria-label="就这条回复旁聊"
              data-tip="就这条回复旁聊（在右栏打开）"
              onClick={() =>
                void wb.createChildTask?.(task.id, "side", `回复：${turn.prompt.slice(0, 16)}`, turn.id, {
                  reply: { name: `回复 · ${displayTime}`, text: turn.reply },
                })
              }
            >
              <Icon name="comment" />
            </button>
          )}
          {task.kind === "root" && wb.createChildTask && (
            <button
              type="button"
              className="ib"
              aria-label="从此处分支"
              data-tip="从此处分支：旁聊带上到这一轮为止的对话（在右栏打开）"
              onClick={() => void wb.createChildTask?.(task.id, "side", undefined, turn.id)}
            >
              <Icon name="branch" />
            </button>
          )}
          <button type="button" className="ib" aria-label="引用本轮" data-tip="引用本轮" onClick={()=>void quote(wb,task,"历史消息 · "+displayTime,[turn.id,turn.prompt,turn.reply].join("\n")).catch(wb.reportError)}><Icon name="clip"/></button>
          <button
            type="button"
            className="ib"
            aria-label="重新执行"
            data-tip="重新执行"
            onClick={() => onRetry(turn.prompt)}
          >
            <Icon name="retry" />
          </button>
          {!inPanel && <button
            type="button"
            className="ib"
            aria-label="回滚到本轮开始前"
            data-tip={
              canRollback ? "回滚到本轮开始前" : "当前状态无法回滚"
            }
            disabled={!canRollback}
            onClick={(event) => openRollbackMenu(wb, event.currentTarget, task, index)}
          >
            <Icon name="undo" />
          </button>}
          {!inPanel && <span className="volta">
            <Icon name="volta" />
            <span>转折点 {displayTime}</span>
          </span>}
          <span className="sp" />
          {turn.changed_files.length > 0 && (
            <button
              type="button"
              className="btn ghost wb-turn-review"
              onClick={() =>
                wb.showReview(turn.changed_files[0].path, turn.id)
              }
            >
              <span>审阅本轮 {turn.changed_files.length} 个变更文件</span>
              <Icon name="chev" size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

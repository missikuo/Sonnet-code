import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import {quote} from "../../ipc/excerpts";
import { TabList, useSmoothStream } from "../../components/ui";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  Icon,
  Loader,
  ProviderLogo,
  stepAnimKind,
} from "../../components/visual";
import { TahoeIsland } from "../../components/tahoeui/sonnet/TahoeIsland";
import { approvalPart, stepToPart } from "../../components/tahoeui/sonnet/toolParts";
import { ToolCall as TahoeToolCall, type ApprovalAction, type AnyToolView } from "../../components/tahoeui/ui/tool-call";
import { RowIndex, Rows } from "../../components/tahoeui/ui/step";
import { Reasoning } from "../../components/tahoeui/ui/reasoning";
import { Response } from "../../components/tahoeui/ui/response";
import { UserBubble } from "../../components/tahoeui/sonnet/UserBubble";
import { OpenFileProvider } from "../../components/tahoeui/sonnet/fileLinks";
import { desktop, type ApprovalDecision, type InputQuestion, type Task, type Turn } from "../../ipc";
import { stateNames } from "../context";
import type { WorkbenchProps } from "./types";
import { feedbackAvailable, setTurnFeedback, useTurnFeedback } from "./feedback";
import {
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
              <TInput
                className="sm"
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
            <TButton type="button" variant="ghost" size="compact" disabled={submitting} onClick={() => void doSubmit(null)}>
              跳过 <kbd>Esc</kbd>
            </TButton>
            <TButton
              type="submit"
              variant="primary" size="compact"
              disabled={submitting || (isLastQ && !ready)}
            >
              {isLastQ ? "提交" : "下一题"} <kbd>↵</kbd>
            </TButton>
          </div>
        </fieldset>
      )}
      {!current && (
        <div className="wb-qother">
          <span className="wb-qhint" />
          <TButton type="button" variant="ghost" size="compact" disabled={submitting} onClick={() => void doSubmit(null)}>拒绝</TButton>
          <TButton type="submit" variant="primary" size="compact" disabled={submitting}>继续 <kbd>↵</kbd></TButton>
        </div>
      )}
    </form>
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
}: {
  turn: Turn;
  running: boolean;
  onOpenFile: (path: string) => void;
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

  const seconds = (turn.reasoning_ms ?? 0) / 1000;
  // Tahoe UI 实验：深度思考换成 Tahoe 的 Reasoning（思考中滚动显示最后三行，结束后折成一行「思考了 N 秒」）
  return (
    <TahoeIsland className="wb-tahoe-think">
      <OpenFileProvider value={onOpenFile}>
        <Reasoning text={text} streaming={live} seconds={!live && seconds > 0 ? Math.max(1, seconds) : undefined} />
      </OpenFileProvider>
    </TahoeIsland>
  );
}

/** 步骤行右侧的灰字：输入的前 200 个字符（Sonnet 的步骤输入是一段文本）。 */
const STEP_VIEW = {
  detail: (input: unknown) => (typeof input === "string" ? input.slice(0, 200) : undefined),
} as AnyToolView;

/** Tahoe UI 实验：回复正文用 Tahoe 的 Response（streamdown 渲染，流式时保持格式完整），
 *  仍然沿用 Sonnet 的匀速放字和文件路径点击；字体、字号跟随「对话正文」设置。 */
function TahoeReply({ text, streaming = false, onOpenFile }: { text: string; streaming?: boolean; onOpenFile: (path: string) => void }) {
  const smooth = useSmoothStream(text, streaming);
  if (!text) return null;
  return (
    <TahoeIsland className="wb-tahoe-reply">
      <OpenFileProvider value={onOpenFile}>
        <Response text={streaming ? smooth : text} streaming={streaming} caret={streaming} />
      </OpenFileProvider>
    </TahoeIsland>
  );
}

function StepGroup({ turn, running, label }: { turn: Turn; running: boolean; label?: string }) {
  const [open, setOpen] = useState(running);
  const wasRunning = useRef(running);
  useEffect(() => {
    // 运行 → 结束：自动折叠；重新运行：自动展开
    if (wasRunning.current && !running) setOpen(false);
    if (!wasRunning.current && running) setOpen(true);
    wasRunning.current = running;
  }, [running]);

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
          {/* Tahoe UI 实验：每个工具步骤用 Tahoe 的 ToolCall 行（运行中一盏光、完成打勾、可展开看输入 / 输出） */}
          <TahoeIsland className="wb-act-card wb-tahoe-steps">
            <div className="wb-act-scroll">
              <Rows>
                {turn.steps.map((step, si) => {
                  const status = step.status ?? "";
                  const live = running && si === count - 1 && !status;
                  const failed = FAIL_STATUS.has(status);
                  const ok = OK_STATUS.has(status) || (!running && !failed && !status);
                  return (
                    <RowIndex key={step.id} value={si}>
                      <TahoeToolCall
                        part={stepToPart(step, { live, title: ok ? stepVerb(step.name) : step.name })}
                        active={live}
                        view={STEP_VIEW}
                      />
                    </RowIndex>
                  );
                })}
              </Rows>
            </div>
          </TahoeIsland>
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
      {/* Tahoe UI 实验：用户消息用 Tahoe 的气泡样式 */}
      <TahoeIsland className="wb-tahoe-user">
      <UserBubble>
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
            </UserBubble>
      </TahoeIsland>
      <div className="wb-prompt-actions">
        {revision !== null && canRollback ? <>
          <TButton variant="ghost" size="compact" disabled={revising} onClick={() => setRevision(null)}>取消</TButton>
          <TButton variant="primary" size="compact" disabled={revising || (!revision.trim() && !turn.refs.length)} onClick={() => void revise(revision)}>编辑并重发</TButton>
        </> : canRollback && <>
          <TButton variant="ghost" size="icon-compact" aria-label="撤回消息" data-tip="撤回消息" disabled={revising} onClick={() => void revise()}><Icon name="undo" /></TButton>
          <TButton variant="ghost" size="icon-compact" aria-label="编辑消息" data-tip="编辑消息" disabled={revising} onClick={() => setRevision(turn.prompt)}><Icon name="edit" /></TButton>
        </>}
        <TButton variant="ghost" size="icon-compact" aria-label="复制消息" data-tip="复制消息" onClick={() => void navigator.clipboard.writeText(turn.prompt).then(() => wb.notify("已复制消息")).catch(wb.reportError)}><Icon name="copy" /></TButton>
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
        <TahoeReply text={turn.reply} streaming={running} onOpenFile={(p) => wb.showCode(p)} />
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
          ) : (
            // Tahoe UI 实验：审批卡换成 Tahoe ToolCall 的审批卡，五档按钮通过 approval 覆盖传入
            <TahoeIsland className="wb-tahoe-approval">
              <TahoeToolCall
                part={approvalPart(request.id, request.title)}
                approval={{
                  title: request.title,
                  details:
                    request.details ||
                    turn.command ||
                    (turn.planned_file ? `修改 ${turn.planned_file}` : "执行操作"),
                  actions: [
                    { label: <>拒绝 <kbd className="wb-key-hint">N</kbd></>, variant: "ghost", disabled: approving, onClick: () => void handleDecision("deny") },
                    ...(request.can_remember
                      ? ([
                          { label: "所有项目允许", disabled: approving, onClick: () => void handleDecision("allow_global") },
                          { label: "此项目允许", disabled: approving, onClick: () => void handleDecision("allow_always") },
                          { label: <>本会话允许 <kbd className="wb-key-hint">A</kbd></>, disabled: approving, onClick: () => void handleDecision("allow_session") },
                        ] satisfies ApprovalAction[])
                      : []),
                    { label: <>允许本次 <kbd className="wb-key-hint">Y</kbd></>, variant: "primary", disabled: approving, onClick: () => void handleDecision("allow_once") },
                  ],
                }}
              />
            </TahoeIsland>
          )}
        </Fragment>
      )}

      {turn.proposed_plan && (
        <section className="approve" aria-label="实施计划">
          <TahoeReply text={turn.proposed_plan} onOpenFile={(path) => wb.showCode(path)} />
          {isLast && state === "done" && task.kind !== "side" && (
            <div className="inline-acts">
              <TButton type="button" variant="primary" size="compact" onClick={() => void handleExecutePlan()} disabled={executingPlan}>
                执行计划
              </TButton>
            </div>
          )}
        </section>
      )}

      {/* 排队中：主色呼吸点 */}
      {waitingQueue && (
        <div className="done-approve">
          <span className="wb-pulse-dot" aria-hidden="true" />
          <span>{turn.reply || "已加入队列，其他任务结束后自动开始。"}</span>
          <TButton type="button" variant="ghost" size="compact" onClick={handleStop}>
            取消目录等待
          </TButton>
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
              <TButton
                type="button"
                variant="ghost" size="compact"
                onClick={() => setLogExpanded((v) => !v)}
              >
                {logExpanded ? "收起日志" : "展开日志"}
              </TButton>
            )}
          </div>
          <pre className="elog wb-err-log">{shownErr}</pre>
          <div className="wb-err-acts">
            <TButton
              type="button"
              variant="primary" size="compact"
              onClick={() => onRetry(turn.prompt)}
            >
              重试
            </TButton>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => wb.showTerminal(true)}
            >
              打开终端
            </TButton>
            {canRollback && (
              <TButton
                type="button"
                variant="ghost" size="compact"
                onClick={(event) => openRollbackMenu(wb, event.currentTarget, task, index)}
              >
                回滚到转折点
              </TButton>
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
          <TButton
            type="button"
            variant="ghost" size="compact"
            onClick={() => onRetry(turn.prompt)}
          >
            重新执行
          </TButton>
        </div>
      )}

      {/* 回复操作行：复制 / 赞 / 踩 / 分支 / 引用 / 重试 / 回滚 … 右侧等宽耗时。
          赞 / 踩只在有回复时出现，评价保存在本机会话库。 */}
      {!running && !showApprove && !waitingQueue && (
        <div className="actions wb-actions">
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            aria-label={turn.reply ? "复制回复" : "复制指令"}
            data-tip={turn.reply ? "复制回复" : "复制指令"}
            onClick={() => void handleCopy()}
          >
            <Icon name="copy" />
          </TButton>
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
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="就这条回复旁聊"
              data-tip="就这条回复旁聊（在右栏打开）"
              onClick={() =>
                void wb.createChildTask?.(task.id, "side", `回复：${turn.prompt.slice(0, 16)}`, turn.id, {
                  reply: { name: `回复 · ${displayTime}`, text: turn.reply },
                })
              }
            >
              <Icon name="comment" />
            </TButton>
          )}
          {task.kind === "root" && wb.createChildTask && (
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="从此处分支"
              data-tip="从此处分支：旁聊带上到这一轮为止的对话（在右栏打开）"
              onClick={() => void wb.createChildTask?.(task.id, "side", undefined, turn.id)}
            >
              <Icon name="branch" />
            </TButton>
          )}
          <TButton type="button" variant="ghost" size="icon-compact" aria-label="引用本轮" data-tip="引用本轮" onClick={()=>void quote(wb,task,"历史消息 · "+displayTime,[turn.id,turn.prompt,turn.reply].join("\n")).catch(wb.reportError)}><Icon name="clip"/></TButton>
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            aria-label="重新执行"
            data-tip="重新执行"
            onClick={() => onRetry(turn.prompt)}
          >
            <Icon name="retry" />
          </TButton>
          {!inPanel && <TButton
            type="button"
            variant="ghost" size="icon-compact"
            aria-label="回滚到本轮开始前"
            data-tip={
              canRollback ? "回滚到本轮开始前" : "当前状态无法回滚"
            }
            disabled={!canRollback}
            onClick={(event) => openRollbackMenu(wb, event.currentTarget, task, index)}
          >
            <Icon name="undo" />
          </TButton>}
          {!inPanel && <span className="volta">
            <Icon name="volta" />
            <span>转折点 {displayTime}</span>
          </span>}
          <span className="sp" />
          {turn.changed_files.length > 0 && (
            <TButton
              type="button"
              variant="ghost" size="compact" className="wb-turn-review"
              onClick={() =>
                wb.showReview(turn.changed_files[0].path, turn.id)
              }
            >
              <span>审阅本轮 {turn.changed_files.length} 个变更文件</span>
              <Icon name="chev" size={12} />
            </TButton>
          )}
        </div>
      )}
    </div>
  );
}

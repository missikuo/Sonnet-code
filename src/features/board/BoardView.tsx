import { TButton } from "../../components/tahoeui/sonnet/controls";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent,
} from "react";
import { TabList } from "../../components/ui";
import { EmptyArt } from "../../components/illustrations/Illustrations";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  Icon,
  Loader,
  ProviderLogo,
  stepAnimKind,
  useDocumentVisible,
  type LoaderKind,
} from "../../components/visual";
import type {
  ApprovalDecision,
  ApprovalRequest,
  SendInput,
  Task,
  TaskState,
  Turn,
} from "../../ipc";
import {
  providerNames,
  taskRequestKind,
  taskRequestPreview,
  taskStateLabel,
  type ViewProps,
} from "../context";
import { durationMs } from "../../styles/tokens";
import "../../styles/pages.css";
import "./board.css";

export interface BoardViewProps extends ViewProps {
  onStop?: (taskId: string, turnId: string, waiting: boolean) => Promise<boolean>;
  onApprove?: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => Promise<boolean | void>;
}

type BoardFilter = "all" | "active" | "ask";

interface PendingApprovalModal {
  taskId: string;
  taskTitle: string;
  branch: string;
  providerLabel: string;
  accountLabel: string;
  turnId: string;
  request: ApprovalRequest;
}

/** 空列的提示：对应状态的字形 + 一句引导。 */
const LANE_EMPTY: Record<string, { kind: LoaderKind; text: string }> = {
  running: { kind: "thinking", text: "没有在跑的会话，Ctrl N 开一个" },
  attention: { kind: "done", text: "没有需要你处理的事" },
  completed: { kind: "settle", text: "完成的会话会出现在这里" },
};

const LANE_DEFS: Array<{ id: string; label: string; states: TaskState[] }> = [
  { id: "running", label: "运行与排队", states: ["run", "wait"] },
  { id: "attention", label: "需要处理", states: ["ask", "failed", "paused"] },
  { id: "completed", label: "已结束", states: ["done", "stop"] },
];

const ARCHIVED_LANE_DEF: { id: string; label: string; states: TaskState[] } = {
  id: "archived",
  label: "已归档",
  states: ["closed"],
};

const formatElapsed = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m${rem > 0 ? ` ${rem}s` : ""}`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
};

const liveElapsed = (task: Task, nowMs: number): number => {
  if (task.state === "run" && task.started_at) {
    const startedMs = Date.parse(task.started_at);
    if (!Number.isNaN(startedMs)) {
      return Math.max(task.elapsed, Math.floor((nowMs - startedMs) / 1000));
    }
  }
  return task.elapsed;
};

const lastTurnOf = (task: Task): Turn | undefined =>
  task.turns.length > 0 ? task.turns[task.turns.length - 1] : undefined;

const diffTotals = (task: Task): { plus: number; minus: number } =>
  task.files.reduce(
    (acc, f) => ({ plus: acc.plus + f.plus, minus: acc.minus + f.minus }),
    { plus: 0, minus: 0 },
  );

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
};

const stateTagClass = (state: TaskState): string => {
  if (state === "run") return "tag t-run";
  if (state === "ask") return "tag t-wait";
  if (state === "failed") return "tag t-fail";
  if (state === "paused") return "tag t-pause";
  if (state === "wait") return "tag t-queue";
  return "";
};

export function BoardView(props: BoardViewProps): JSX.Element {
  const {
    snapshot,
    workspace,
    openTask,
    newTask,
    send,
    taskMenu,
    onStop,
    onApprove,
    reportError,
    notify,
  } = props;
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [showArchived, setShowArchived] = useState(false);
  const [approvalModal, setApprovalModal] =
    useState<PendingApprovalModal | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const pageVisible = useDocumentVisible();

  const busyRef = useRef<string | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const primaryModalBtnRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const setBusy = useCallback((id: string | null) => {
    busyRef.current = id;
    setBusyTaskId(id);
  }, []);

  const profilesById = useMemo(() => {
    const map = new Map<string, (typeof snapshot.profiles)[number]>();
    for (const p of snapshot.profiles) map.set(p.id, p);
    return map;
  }, [snapshot.profiles]);

  const { boardTasks, archivedCount } = useMemo(() => {
    if (!workspace) return { boardTasks: [] as Task[], archivedCount: 0 };
    let archived = 0;
    const list: Task[] = [];
    for (const t of workspace.tasks) {
      if (t.state === "draft") continue;
      if (t.state === "closed") {
        archived += 1;
        if (showArchived) list.push(t);
        continue;
      }
      list.push(t);
    }
    return { boardTasks: list, archivedCount: archived };
  }, [workspace, showArchived]);

  const counts = useMemo(() => {
    let run = 0;
    let wait = 0;
    let ask = 0;
    let failed = 0;
    let unread = 0;
    for (const t of boardTasks) {
      if (t.state === "run") run += 1;
      else if (t.state === "wait") wait += 1;
      else if (t.state === "ask") ask += 1;
      else if (t.state === "failed" || t.state === "paused") failed += 1;
      if (t.unread) unread += 1;
    }
    return { run, wait, ask, failed, unread };
  }, [boardTasks]);

  const hasRunningTask = counts.run > 0;

  // Tick elapsed timer smoothly only while at least one task is running and visible
  useEffect(() => {
    if (!hasRunningTask || !pageVisible) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), durationMs.elapsedRefresh);
    return () => window.clearInterval(id);
  }, [hasRunningTask, pageVisible]);

  const visibleTasks = useMemo(() => {
    return boardTasks.filter((t) => {
      if (filter === "ask") return t.state === "ask";
      if (filter === "active") {
        return (
          t.state === "run" ||
          t.state === "wait" ||
          t.state === "ask" ||
          t.state === "failed" ||
          t.state === "paused" ||
          t.unread
        );
      }
      return true;
    });
  }, [boardTasks, filter]);

  const lanes = useMemo(() => {
    const defs =
      showArchived && filter === "all"
        ? [...LANE_DEFS, ARCHIVED_LANE_DEF]
        : LANE_DEFS;
    const mapped = defs.map((def) => ({
      ...def,
      tasks: visibleTasks.filter((t) => def.states.includes(t.state)),
    }));
    // Hide unrelated empty lanes when filtering strictly to pending approvals
    if (filter === "ask") {
      return mapped.filter((lane) => lane.tasks.length > 0);
    }
    return mapped;
  }, [visibleTasks, filter, showArchived]);

  const isEmpty = visibleTasks.length === 0;

  const closeModal = useCallback(() => {
    setApprovalModal(null);
    const prev = openerRef.current;
    openerRef.current = null;
    if (prev && prev.isConnected) {
      requestAnimationFrame(() => prev.focus());
    }
  }, []);

  const submitApproval = useCallback(
    async (modal: PendingApprovalModal, decision: ApprovalDecision) => {
      if (busyRef.current === modal.taskId) return;
      if (!onApprove) {
        closeModal();
        openTask(modal.taskId, "inbox");
        return;
      }
      setBusy(modal.taskId);
      try {
        const result = await onApprove(
          modal.taskId,
          modal.turnId,
          modal.request.id,
          decision,
        );
        if (result === false) {
          return;
        }
        closeModal();
        const label =
          decision === "allow_once"
            ? "已允许本次操作"
            : decision === "allow_session"
              ? "已设为本会话总是允许"
              : "已拒绝该操作";
        notify(label);
      } catch (err) {
        reportError(err);
      } finally {
        setBusy(null);
      }
    },
    [closeModal, notify, onApprove, openTask, reportError, setBusy],
  );

  // Focus primary action on open + trap Tab + capture Escape/Y/A/N
  useEffect(() => {
    if (!approvalModal) return;
    requestAnimationFrame(() => primaryModalBtnRef.current?.focus());

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeModal();
        return;
      }

      if (e.key === "Tab") {
        const container = modalRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !container.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !container.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (
        e.repeat ||
        isEditableTarget(e.target) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        return;
      }
      if (busyRef.current === approvalModal.taskId) return;

      if (e.key === "y" || e.key === "Y") {
        e.preventDefault();
        e.stopPropagation();
        void submitApproval(approvalModal, "allow_once");
      } else if ((e.key === "a" || e.key === "A") && approvalModal.request.can_remember) {
        e.preventDefault();
        e.stopPropagation();
        void submitApproval(approvalModal, "allow_session");
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        e.stopPropagation();
        void submitApproval(approvalModal, "deny");
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [approvalModal, closeModal, submitApproval]);

  const handleStop = useCallback(
    async (e: MouseEvent, task: Task) => {
      e.stopPropagation();
      if (busyRef.current === task.id) return;

      const turn = lastTurnOf(task);
      if (!onStop || !turn) {
        openTask(task.id, "work");
        return;
      }
      setBusy(task.id);
      try {
        if (await onStop(task.id, turn.id, task.state === "wait") && task.state !== "wait") {
          notify("已请求停止");
        }
      } catch (err) {
        reportError(err);
      } finally {
        setBusy(null);
      }
    },
    [notify, onStop, openTask, reportError, setBusy],
  );

  const handleRetry = useCallback(
    async (e: MouseEvent, task: Task) => {
      e.stopPropagation();
      if (busyRef.current === task.id) return;
      const turn = lastTurnOf(task);
      const profileId = turn?.profile_id ?? task.profile_id;
      const profile = profileId ? profilesById.get(profileId) : undefined;
      const model = turn?.model ?? task.model;
      if (!turn || !profile || !model) {
        openTask(task.id, "work");
        return;
      }
      setBusy(task.id);
      try {
        const sendFn = send as (input: SendInput) => Promise<boolean | void>;
        const result = await sendFn({
          task_id: task.id,
          prompt: turn.prompt,
          refs: turn.refs,
          profile_id: profile.id,
          model,
          effort: turn.effort ?? task.effort,
          mode: task.mode,
          dir: task.dir,
          conflict: null,
        });
        if (result === false) return;
        notify("已重新发送任务");
      } catch (err) {
        reportError(err);
      } finally {
        setBusy(null);
      }
    },
    [notify, openTask, profilesById, reportError, send, setBusy],
  );

  const handleOpenApproval = (
    e: MouseEvent<HTMLButtonElement>,
    task: Task,
  ) => {
    e.stopPropagation();
    const turn = lastTurnOf(task);
    const request = turn?.approval;
    if (request?.questions) {
      openTask(task.id, "inbox");
      return;
    }
    if (!turn || !request) {
      openTask(task.id, "inbox");
      return;
    }
    const profile =
      (turn.profile_id ? profilesById.get(turn.profile_id) : undefined) ??
      (task.profile_id ? profilesById.get(task.profile_id) : undefined);
    openerRef.current = e.currentTarget;
    setApprovalModal({
      taskId: task.id,
      taskTitle: task.title,
      branch: task.branch,
      providerLabel: profile ? providerNames[profile.provider] : "未知提供方",
      accountLabel: profile ? profile.label : "原账号不可用",
      turnId: turn.id,
      request,
    });
  };

  const handleReview = (e: MouseEvent, task: Task) => {
    e.stopPropagation();
    openTask(task.id, "review");
  };

  const renderStatusMark = (task: Task) => {
    if (
      task.state === "run" ||
      task.state === "ask" ||
      task.state === "wait" ||
      task.state === "paused" ||
      task.state === "failed" ||
      task.state === "stop"
    ) {
      return (
        <Loader
          kind={stepAnimKind(task.state, task.title, lastTurnOf(task))}
          size={15}
        />
      );
    }
    if (task.state === "done" || task.state === "closed") {
      return <span className="st done" aria-hidden="true" />;
    }
    return <span className="st" aria-hidden="true" />;
  };

  const renderTaskCard = (task: Task) => {
    const turn = lastTurnOf(task);
    const profileId = task.profile_id ?? turn?.profile_id ?? null;
    const profile = profileId ? profilesById.get(profileId) : undefined;
    const diffs = diffTotals(task);
    const requestKind = taskRequestKind(task);
    const statusLabel = taskStateLabel(task);
    const promptSnippet = taskRequestPreview(task);
    const metaParts: string[] = [];
    if (task.branch) metaParts.push(task.branch);
    if (profile) {
      metaParts.push(providerNames[profile.provider], profile.label);
    }
    const elapsedSec = liveElapsed(task, nowMs);
    const elapsedText =
      elapsedSec > 0
        ? formatElapsed(elapsedSec)
        : task.state === "wait"
          ? "排队"
          : "";
    const badgeCls = stateTagClass(task.state);
    const isBusy = busyTaskId === task.id;
    const canRetry =
      (task.state === "failed" ||
        task.state === "paused" ||
        task.state === "stop") &&
      Boolean(turn);

    return (
      <article key={task.id} className="item">
        <TButton variant="ghost" size="compact" data-layout="sonnet"
          type="button"
          className="board-card-main"
          onClick={() => openTask(task.id, "work")}
        >
          <div className="it1">
            <span className="sti">{renderStatusMark(task)}</span>
            <div className="it1-body">
              <b data-tip={task.title}>{task.title}</b>
              <span className="it1-meta">
                {task.unread && task.state !== "ask" && (
                  <span className="udot" data-tip="未读" />
                )}
                {badgeCls ? (
                  <span className={badgeCls}>
                    {statusLabel}
                    {elapsedText && task.state !== "wait" ? (
                      <span className="board-tag-elapsed">· {elapsedText}</span>
                    ) : null}
                  </span>
                ) : (
                  <span className="board-state-time">
                    {statusLabel}
                    {elapsedText ? ` · ${elapsedText}` : ""}
                  </span>
                )}
              </span>
            </div>
          </div>

          <div className="it3">{promptSnippet}</div>
        </TButton>

        <div className="it4 board-item-actions">
          <div className="board-meta-group">
            {profile && (
              <ProviderLogo
                provider={profile.provider}
                size={12}
                className="ag"
                label={providerNames[profile.provider]}
              />
            )}
            <span className="board-meta-branch" data-tip={metaParts.join(" · ")}>
              {task.branch || (task.dir === "tree" ? "工作树" : "主目录")}
            </span>
            {task.state === "failed" && turn?.error ? (
              <span className="board-err" data-tip={turn.error}>
                {turn.error}
              </span>
            ) : task.files.length > 0 ? (
              <span className="board-diff">
                <span className="board-add">+{diffs.plus}</span>{" "}
                <span className="board-del">−{diffs.minus}</span>
              </span>
            ) : null}
            <TButton
              type="button"
              variant="ghost" size="icon-compact" className="board-more-btn"
              aria-label={`更多操作：${task.title}`}
              data-tip="更多操作"
              onClick={(e) => {
                e.stopPropagation();
                taskMenu(e.currentTarget, task);
              }}
            >
              <Icon name="more" size={14} />
            </TButton>
          </div>
          <div className="board-card-acts">
            <span className="sp" />
            {task.state === "ask" && (
              <TButton
                type="button"
                variant="secondary" size="compact" className="board-ask-btn"
                disabled={isBusy}
                onClick={(e) => handleOpenApproval(e, task)}
              >
                {requestKind === "question"
                  ? "查看并回答"
                  : requestKind === "permit"
                    ? "查看授权"
                    : "查看详情"}
              </TButton>
            )}

            {(task.state === "run" || task.state === "wait") && (
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={isBusy}
                onClick={(e) => void handleStop(e, task)}
              >
                {task.state === "wait" ? "取消目录等待" : "停止"}
              </TButton>
            )}

            {canRetry && (
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={isBusy}
                onClick={(e) => void handleRetry(e, task)}
              >
                {task.state === "paused" ? "继续" : "重试"}
              </TButton>
            )}

            {task.files.length > 0 &&
              (task.state === "done" ||
                task.state === "stop" ||
                task.state === "failed") && (
                <TButton
                  type="button"
                  variant="secondary" size="compact" className="board-review-btn"
                  onClick={(e) => handleReview(e, task)}
                >
                  审阅 {task.files.length} 个文件
                </TButton>
              )}
          </div>
        </div>
      </article>
    );
  };

  const modalNode =
    approvalModal &&
    createPortal(
      <>
        <div className="scrim show" onMouseDown={closeModal} />
        <div
          ref={modalRef}
          className="dlg show"
          role="dialog"
          aria-modal="true"
          aria-labelledby="board-approval-title"
        >
          <h3 id="board-approval-title">
            审批请求 · {approvalModal.taskTitle}
          </h3>
          <div className="board-modal-meta">
            {approvalModal.branch} · {approvalModal.providerLabel} ·{" "}
            {approvalModal.accountLabel}
          </div>
          <div className="board-modal-approve">
            <div className="board-modal-q">
              <Icon name="shield" size={14} />
              <span>{approvalModal.request.title}</span>
            </div>
            <pre className="board-modal-details">
              {approvalModal.request.details || "无额外详情"}
            </pre>
          </div>
          <div className="board-modal-actions">
            <TButton
              type="button"
              variant="ghost" size="compact"
              onClick={() => {
                const id = approvalModal.taskId;
                closeModal();
                openTask(id, "inbox");
              }}
            >
              收件箱查看
            </TButton>
            <span className="sp" />
            <TButton
              type="button"
              variant="ghost" size="compact" className="act-n"
              disabled={busyTaskId === approvalModal.taskId}
              onClick={() => void submitApproval(approvalModal, "deny")}
            >
              拒绝 <kbd>N</kbd>
            </TButton>
            <TButton
              type="button"
              variant="secondary" size="compact" className="act-a"
              disabled={busyTaskId === approvalModal.taskId || !approvalModal.request.can_remember}
              onClick={() => void submitApproval(approvalModal, "allow_session")}
            >
              本会话允许 <kbd>A</kbd>
            </TButton>
            <TButton
              ref={primaryModalBtnRef}
              type="button"
              variant="primary" size="compact"
              disabled={busyTaskId === approvalModal.taskId}
              onClick={() => void submitApproval(approvalModal, "allow_once")}
            >
              允许本次 <kbd className="kbd-hint">Y</kbd>
            </TButton>
          </div>
        </div>
      </>,
      document.body,
    );

  return (
    <section className={`view show${isEmpty ? " isempty" : ""}`} id="v-board">
      <div className="vhead">
        <h1>并行看板</h1>
        <p className="board-summary">
          <span className="board-stat">运行 <b>{counts.run}</b></span>
          {counts.wait > 0 && <span className="board-stat">等待目录 <b>{counts.wait}</b></span>}
          <span className="board-stat">待处理 <b>{counts.ask}</b></span>
          {counts.failed > 0 && <span className="board-stat is-bad">异常 <b>{counts.failed}</b></span>}
        </p>
        <span className="sp" />
      </div>

      <div className="pbar">
        <TabList className="ptabs edge-fade" label="看板筛选">
          {(
            [
              { value: "all", label: "全部" },
              { value: "active", label: "运行中和未读" },
              { value: "ask", label: "待回答和授权" },
            ] as const
          ).map((option) => (
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              key={option.value}
              type="button"
              role="tab"
              aria-selected={filter === option.value}
              className={filter === option.value ? "on" : ""}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
              {option.value === "ask" && counts.ask > 0 && <em>{counts.ask}</em>}
            </TButton>
          ))}
        </TabList>
        {archivedCount > 0 && filter === "all" && (
          <div className="pchips edge-fade">
            <TButton variant="tertiary" size="compact" active={showArchived}
              type="button"
              className="board-archive-toggle"
              aria-pressed={showArchived}
              onClick={() => setShowArchived((v) => !v)}
            >
              已归档
            </TButton>
          </div>
        )}
      </div>

      <div
        className={`lanes${filter === "ask" && lanes.length === 1 ? " board-lanes-single" : ""}`}
        style={
          {
            // 空列收窄，把宽度留给有会话的列
            "--lane-cols": lanes
              .map((lane) =>
                lane.tasks.length > 0 ? "minmax(0, 1fr)" : "minmax(140px, 200px)",
              )
              .join(" "),
          } as CSSProperties
        }
      >
        {lanes.map((lane) => (
          <div key={lane.id} className="lane">
            <div className="lh">
              <span className={`lh-dot is-${lane.id}`} aria-hidden="true" />
              <span>{lane.label}</span>
              <em>{lane.tasks.length}</em>
            </div>
            {lane.tasks.length > 0 ? (
              lane.tasks.map(renderTaskCard)
            ) : (
              <div className="board-lane-empty">
                <Loader kind={LANE_EMPTY[lane.id]?.kind ?? "thinking"} size={18} />
                <span>{LANE_EMPTY[lane.id]?.text ?? "暂无会话"}</span>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="emptyblock">
        <div>
          <EmptyArt slot="board" fallback={<Loader kind="thinking" size={52} />} />
          <b>
            {filter === "all"
              ? "并行看板为空"
              : filter === "ask"
                ? "当前没有待审批的会话"
                : "没有匹配筛选条件的会话"}
          </b>
          <p>
            {filter === "all"
              ? "新建会话并发送指令后，任务会按状态出现在这里。"
              : "尝试切换筛选条件以查看其他会话。"}
          </p>
          {filter === "all" ? (
            <TButton
              type="button"
              variant="primary" size="compact"
              onClick={() => void newTask()}
            >
              新建会话
            </TButton>
          ) : (
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => setFilter("all")}
            >
              显示全部
            </TButton>
          )}
        </div>
      </div>

      {modalNode}
    </section>
  );
}

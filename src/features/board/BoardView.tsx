import { useEffect, useMemo, useState, type JSX, type KeyboardEvent, type MouseEvent } from "react";
import { Icon, Meter, ProviderLogo } from "../../components/visual";
import type { ApprovalDecision, ApprovalRequest, Task, TaskState, Turn } from "../../ipc";
import { providerNames, stateNames, type ViewProps } from "../context";
import "./board.css";

export interface BoardViewProps extends ViewProps {
  onStop?: (taskId: string, turnId: string) => Promise<void>;
  onApprove?: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => Promise<void>;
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

const LANE_DEFS: Array<{ id: string; label: string; states: TaskState[] }> = [
  { id: "running", label: "运行与排队", states: ["run", "wait"] },
  { id: "attention", label: "需要处理", states: ["ask", "failed", "paused"] },
  { id: "completed", label: "已完成", states: ["done", "stop"] },
];

const formatElapsed = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m${rem > 0 ? ` ${rem}s` : ""}`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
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
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

export function BoardView(props: BoardViewProps): JSX.Element {
  const { snapshot, workspace, openTask, newTask, onStop, onApprove, reportError, notify } = props;
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [approvalModal, setApprovalModal] = useState<PendingApprovalModal | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const profilesById = useMemo(() => {
    const map = new Map<string, (typeof snapshot.profiles)[number]>();
    for (const p of snapshot.profiles) map.set(p.id, p);
    return map;
  }, [snapshot.profiles]);

  const boardTasks = useMemo(() => {
    if (!workspace) return [];
    return workspace.tasks.filter((t) => t.state !== "draft" && t.state !== "closed");
  }, [workspace]);

  const counts = useMemo(() => {
    let run = 0;
    let wait = 0;
    let ask = 0;
    let unread = 0;
    for (const t of boardTasks) {
      if (t.state === "run") run += 1;
      else if (t.state === "wait") wait += 1;
      else if (t.state === "ask") ask += 1;
      if (t.unread) unread += 1;
    }
    return { run, wait, ask, unread };
  }, [boardTasks]);

  const visibleTasks = useMemo(() => {
    return boardTasks.filter((t) => {
      if (filter === "ask") return t.state === "ask";
      if (filter === "active") {
        return t.state === "run" || t.state === "wait" || t.state === "ask" || t.unread;
      }
      return true;
    });
  }, [boardTasks, filter]);

  const lanes = useMemo(
    () =>
      LANE_DEFS.map((def) => ({
        ...def,
        tasks: visibleTasks.filter((t) => def.states.includes(t.state)),
      })),
    [visibleTasks],
  );

  const isEmpty = visibleTasks.length === 0;

  const submitApproval = async (modal: PendingApprovalModal, decision: ApprovalDecision) => {
    if (!onApprove) {
      setApprovalModal(null);
      openTask(modal.taskId, "inbox");
      return;
    }
    setBusyTaskId(modal.taskId);
    try {
      await onApprove(modal.taskId, modal.turnId, modal.request.id, decision);
      setApprovalModal(null);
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
      setBusyTaskId(null);
    }
  };

  useEffect(() => {
    if (!approvalModal) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setApprovalModal(null);
      } else if (e.key === "y" || e.key === "Y") {
        e.preventDefault();
        void submitApproval(approvalModal, "allow_once");
      } else if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        void submitApproval(approvalModal, "allow_session");
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        void submitApproval(approvalModal, "deny");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [approvalModal, onApprove]);

  const handleStop = async (e: MouseEvent, task: Task) => {
    e.stopPropagation();
    const turn = lastTurnOf(task);
    if (task.state === "wait" && (!onStop || !turn) && task.queue.length > 0) {
      try {
        await props.editTask(task.id, { kind: "remove_queued", id: task.queue[0].id });
        notify("已取消排队");
      } catch (err) {
        reportError(err);
      }
      return;
    }
    if (!onStop || !turn) {
      openTask(task.id, "work");
      return;
    }
    setBusyTaskId(task.id);
    try {
      await onStop(task.id, turn.id);
      notify(task.state === "wait" ? "已取消排队" : "已停止任务");
    } catch (err) {
      reportError(err);
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleOpenApproval = (e: MouseEvent, task: Task) => {
    e.stopPropagation();
    const turn = lastTurnOf(task);
    const request = turn?.approval;
    if (!turn || !request) {
      openTask(task.id, "inbox");
      return;
    }
    const profile =
      (turn.profile_id ? profilesById.get(turn.profile_id) : undefined) ??
      (task.profile_id ? profilesById.get(task.profile_id) : undefined);
    setApprovalModal({
      taskId: task.id,
      taskTitle: task.title,
      branch: task.branch,
      providerLabel: profile ? providerNames[profile.provider] : "未知提供方",
      accountLabel: profile ? profile.label : "默认账号",
      turnId: turn.id,
      request,
    });
  };

  const handleReview = (e: MouseEvent, task: Task) => {
    e.stopPropagation();
    openTask(task.id, "review");
  };

  const handleItemKeyDown = (e: KeyboardEvent<HTMLDivElement>, taskId: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openTask(taskId, "work");
    }
  };

  const renderStatusMark = (state: TaskState) => {
    if (state === "run") return <Meter active />;
    if (state === "ask") return <span className="st wait" aria-hidden="true" />;
    if (state === "failed") return <span className="st fail" aria-hidden="true" />;
    if (state === "done" || state === "stop") return <span className="st done" aria-hidden="true" />;
    return <span className="st" aria-hidden="true" />;
  };

  const renderTaskCard = (task: Task) => {
    const turn = lastTurnOf(task);
    const profileId = task.profile_id ?? turn?.profile_id ?? null;
    const profile = profileId ? profilesById.get(profileId) : undefined;
    const diffs = diffTotals(task);
    const promptSnippet = turn?.prompt || task.draft || "暂无指令内容";
    const metaParts: string[] = [task.branch];
    if (profile) {
      metaParts.push(providerNames[profile.provider], profile.label);
    }
    const elapsedText =
      task.elapsed > 0 ? formatElapsed(task.elapsed) : task.state === "wait" ? "排队中" : "";

    const isBusy = busyTaskId === task.id;

    return (
      <div
        key={task.id}
        className="item"
        role="button"
        tabIndex={0}
        onClick={() => openTask(task.id, "work")}
        onKeyDown={(e) => handleItemKeyDown(e, task.id)}
      >
        <div className="it1">
          <span className="sti">{renderStatusMark(task.state)}</span>
          <b>{task.title}</b>
          {task.unread && <span className="udot" title="未读" />}
          <em>
            {stateNames[task.state]}
            {elapsedText ? ` · ${elapsedText}` : ""}
          </em>
        </div>

        <div className="it2">
          {profile && (
            <ProviderLogo
              provider={profile.provider}
              size={12}
              className="ag"
              label={providerNames[profile.provider]}
            />
          )}{" "}
          {metaParts.join(" · ")}
        </div>

        <div className="it3">{promptSnippet}</div>

        <div className="it4 board-item-actions">
          {task.state === "failed" && turn?.error ? (
            <span className="board-err" title={turn.error}>
              {turn.error}
            </span>
          ) : task.files.length > 0 ? (
            <span className="board-diff">
              {task.files.length} 文件 <span className="board-add">+{diffs.plus}</span>{" "}
              <span className="board-del">−{diffs.minus}</span>
            </span>
          ) : (
            <span>{task.dir === "tree" ? "工作树" : "主目录"}</span>
          )}
          <span className="sp" />

          {task.state === "ask" && (
            <button
              type="button"
              className="btn pri"
              disabled={isBusy}
              onClick={(e) => handleOpenApproval(e, task)}
            >
              处理审批
            </button>
          )}

          {(task.state === "run" || task.state === "wait") && (
            <button
              type="button"
              className="btn sec"
              disabled={isBusy}
              onClick={(e) => void handleStop(e, task)}
            >
              {task.state === "wait" ? "取消排队" : "停止"}
            </button>
          )}

          {task.state === "done" && task.files.length > 0 && (
            <button type="button" className="btn sec" onClick={(e) => handleReview(e, task)}>
              审阅
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className={`view show${isEmpty ? " isempty" : ""}`} id="v-board">
      <div className="vhead">
        <h1>并行看板</h1>
        <p>
          运行 {counts.run} · 排队 {counts.wait} · 待审批 {counts.ask}
        </p>
        <span className="sp" />
        <div className="acts">
          <div className="seg2" role="tablist" aria-label="看板筛选">
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              className={filter === "all" ? "on" : ""}
              onClick={() => setFilter("all")}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "active"}
              className={filter === "active" ? "on" : ""}
              onClick={() => setFilter("active")}
            >
              运行中和未读
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "ask"}
              className={filter === "ask" ? "on" : ""}
              onClick={() => setFilter("ask")}
            >
              仅待审批
            </button>
          </div>
        </div>
      </div>

      <div className="lanes">
        {lanes.map((lane) => (
          <div key={lane.id} className="lane">
            <div className="lh">
              <span>{lane.label}</span>
              <em>{lane.tasks.length}</em>
            </div>
            {lane.tasks.length > 0 ? (
              lane.tasks.map(renderTaskCard)
            ) : (
              <div className="board-lane-empty">暂无会话</div>
            )}
          </div>
        ))}
      </div>

      <div className="emptyblock">
        <div>
          <Icon name="board" size={28} />
          <b>{filter === "all" ? "并行看板为空" : "没有匹配筛选条件的会话"}</b>
          <p>
            {filter === "all"
              ? "新建会话并发送指令后，任务会按状态出现在这里。"
              : "尝试切换筛选条件以查看其他会话。"}
          </p>
          {filter === "all" ? (
            <button type="button" className="btn pri" onClick={() => void newTask()}>
              新建会话
            </button>
          ) : (
            <button type="button" className="btn sec" onClick={() => setFilter("all")}>
              显示全部
            </button>
          )}
        </div>
      </div>

      {approvalModal && (
        <>
          <div className="scrim show" onClick={() => setApprovalModal(null)} />
          <div
            className="dlg show"
            role="dialog"
            aria-modal="true"
            aria-labelledby="board-approval-title"
          >
            <h3 id="board-approval-title">审批请求 · {approvalModal.taskTitle}</h3>
            <div className="board-modal-meta">
              {approvalModal.branch} · {approvalModal.providerLabel} · {approvalModal.accountLabel}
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
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  const id = approvalModal.taskId;
                  setApprovalModal(null);
                  openTask(id, "inbox");
                }}
              >
                收件箱查看
              </button>
              <span className="sp" />
              <button
                type="button"
                className="btn ghost act-n"
                disabled={busyTaskId === approvalModal.taskId}
                onClick={() => void submitApproval(approvalModal, "deny")}
              >
                拒绝 <kbd>N</kbd>
              </button>
              <button
                type="button"
                className="btn sec act-a"
                disabled={busyTaskId === approvalModal.taskId}
                onClick={() => void submitApproval(approvalModal, "allow_session")}
              >
                总是允许 <kbd>A</kbd>
              </button>
              <button
                type="button"
                className="btn pri act-y"
                disabled={busyTaskId === approvalModal.taskId}
                onClick={() => void submitApproval(approvalModal, "allow_once")}
              >
                允许本次 <kbd>Y</kbd>
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

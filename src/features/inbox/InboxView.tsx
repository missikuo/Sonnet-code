import { useEffect, useMemo, useState, type JSX } from "react";
import { Icon, ProviderLogo } from "../../components/visual";
import type { ApprovalDecision, Task, TaskState, Turn } from "../../ipc";
import { providerNames, stateNames, type ViewProps } from "../context";
import "./inbox.css";

export interface InboxViewProps extends ViewProps {
  onApprove?: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => Promise<void>;
}

const lastTurnOf = (task: Task): Turn | undefined =>
  task.turns.length > 0 ? task.turns[task.turns.length - 1] : undefined;

const stateTagClass = (state: TaskState): string => {
  if (state === "ask") return "t-wait";
  if (state === "failed") return "t-fail";
  if (state === "paused") return "t-pause";
  if (state === "run") return "t-run";
  if (state === "wait") return "t-queue";
  return "t-done";
};

const formatTime = (iso: string): string => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

export function InboxView(props: InboxViewProps): JSX.Element {
  const { snapshot, workspace, task: activeTask, openTask, editTask, onApprove, notify, reportError } =
    props;

  const profilesById = useMemo(() => {
    const map = new Map<string, (typeof snapshot.profiles)[number]>();
    for (const p of snapshot.profiles) map.set(p.id, p);
    return map;
  }, [snapshot.profiles]);

  const items = useMemo(() => {
    if (!workspace) return [];
    const eligible = workspace.tasks.filter((t) => {
      if (t.state === "closed" || t.state === "draft") return false;
      if (t.state === "ask" || t.state === "failed" || t.state === "paused" || t.unread) {
        return true;
      }
      return (t.state === "done" || t.state === "stop") && t.turns.length > 0;
    });

    return [...eligible].sort((a, b) => {
      const aAsk = a.state === "ask" ? 1 : 0;
      const bAsk = b.state === "ask" ? 1 : 0;
      if (aAsk !== bAsk) return bAsk - aAsk;
      const aTime = Date.parse(a.updated_at);
      const bTime = Date.parse(b.updated_at);
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) return bTime - aTime;
      return b.updated_at.localeCompare(a.updated_at);
    });
  }, [workspace]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (activeTask && items.some((t) => t.id === activeTask.id)) return activeTask.id;
    return items[0]?.id ?? null;
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const selected = useMemo(
    () => items.find((t) => t.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    }
  }, [selected, selectedId]);

  const counts = useMemo(() => {
    let ask = 0;
    let unread = 0;
    for (const t of items) {
      if (t.state === "ask") ask += 1;
      if (t.unread) unread += 1;
    }
    return { ask, unread };
  }, [items]);

  const handleDecision = async (task: Task, turn: Turn, decision: ApprovalDecision) => {
    if (!turn.approval || !onApprove) return;
    setBusyId(task.id);
    try {
      await onApprove(task.id, turn.id, turn.approval.id, decision);
      notify(
        decision === "allow_once"
          ? "已允许本次操作"
          : decision === "allow_session"
            ? "已设为本会话总是允许"
            : "已拒绝该操作",
      );
    } catch (err) {
      reportError(err);
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkRead = async (taskId: string) => {
    setBusyId(taskId);
    try {
      await editTask(taskId, { kind: "read" });
      notify("已标为已读");
    } catch (err) {
      reportError(err);
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    const unreadTasks = items.filter((t) => t.unread);
    if (unreadTasks.length === 0) return;
    setMarkingAll(true);
    try {
      for (const t of unreadTasks) {
        await editTask(t.id, { kind: "read" });
      }
      notify(`已将 ${unreadTasks.length} 条标为已读`);
    } catch (err) {
      reportError(err);
    } finally {
      setMarkingAll(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!selected) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const idx = items.findIndex((t) => t.id === selected.id);
        if (idx < 0) return;
        const nextIdx = e.key === "ArrowDown" ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
        if (nextIdx !== idx) {
          e.preventDefault();
          setSelectedId(items[nextIdx].id);
        }
        return;
      }

      const turn = lastTurnOf(selected);
      if (selected.state === "ask" && turn?.approval && onApprove && busyId !== selected.id) {
        if (e.key === "y" || e.key === "Y") {
          e.preventDefault();
          void handleDecision(selected, turn, "allow_once");
        } else if (e.key === "a" || e.key === "A") {
          e.preventDefault();
          void handleDecision(selected, turn, "allow_session");
        } else if (e.key === "n" || e.key === "N") {
          e.preventDefault();
          void handleDecision(selected, turn, "deny");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected, items, onApprove, busyId]);

  const selectedTurn = selected ? lastTurnOf(selected) : undefined;
  const selectedProfile = selected
    ? profilesById.get(selected.profile_id ?? selectedTurn?.profile_id ?? "")
    : undefined;

  return (
    <section className={`view split show${items.length === 0 ? " isempty" : ""}`} id="v-inbox">
      <div className="vhead">
        <h1>收件箱</h1>
        <p>
          待审批 {counts.ask} · 未读 {counts.unread}
        </p>
        <span className="sp" />
        <div className="acts">
          <button
            type="button"
            className="btn sec"
            disabled={counts.unread === 0 || markingAll}
            onClick={() => void handleMarkAllRead()}
          >
            全部标为已读
          </button>
        </div>
      </div>

      <div className="list rowl" role="listbox" aria-label="收件箱列表">
        {items.map((item) => {
          const turn = lastTurnOf(item);
          const profile = profilesById.get(item.profile_id ?? turn?.profile_id ?? "");
          const isAct = selected?.id === item.id;
          const snippet =
            item.state === "ask" && turn?.approval
              ? turn.approval.title
              : item.state === "failed" && turn?.error
                ? turn.error
                : turn?.reply || turn?.prompt || item.branch;

          return (
            <div
              key={item.id}
              className={`li${isAct ? " act" : ""}`}
              role="option"
              aria-selected={isAct}
              tabIndex={0}
              onClick={() => setSelectedId(item.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSelectedId(item.id);
                }
              }}
            >
              <div className="inbox-dot-slot">
                {item.unread ? (
                  <span className="udot" title="未读" />
                ) : item.state === "ask" ? (
                  <span className="st wait" aria-hidden="true" />
                ) : item.state === "failed" ? (
                  <span className="st fail" aria-hidden="true" />
                ) : (
                  <span className="st done" aria-hidden="true" />
                )}
              </div>
              <div className="inbox-row-body">
                <div className="inbox-row-top">
                  <span className="t1">{item.title}</span>
                  <span className={`tag ${stateTagClass(item.state)}`}>
                    {stateNames[item.state]}
                  </span>
                </div>
                <div className="t2">
                  {item.branch}
                  {profile ? ` · ${profile.label}` : ""} · {formatTime(item.updated_at)}
                </div>
                <div className="inbox-snippet">{snippet}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="detail">
        {selected && (
          <>
            <h2>{selected.title}</h2>
            <div className="inbox-meta-row">
              <span className={`tag ${stateTagClass(selected.state)}`}>
                {stateNames[selected.state]}
              </span>
              <span className="mono">{selected.branch}</span>
              {selectedProfile && (
                <>
                  <span>·</span>
                  <ProviderLogo
                    provider={selectedProfile.provider}
                    size={13}
                    label={providerNames[selectedProfile.provider]}
                  />
                  <span>
                    {providerNames[selectedProfile.provider]} · {selectedProfile.label}
                  </span>
                </>
              )}
              {(selected.model || selectedTurn?.model) && (
                <>
                  <span>·</span>
                  <span className="mono">{selected.model ?? selectedTurn?.model}</span>
                </>
              )}
              <span>· {formatTime(selected.updated_at)}</span>
            </div>

            {selected.state === "ask" && selectedTurn?.approval && (
              <div className="approve">
                <div className="q">
                  <Icon name="shield" size={14} />
                  <span>{selectedTurn.approval.title}</span>
                </div>
                <pre className="inbox-detail-pre">
                  {selectedTurn.approval.details || "无额外详情"}
                </pre>
                {selectedTurn.command && !selectedTurn.approval.details.includes(selectedTurn.command) && (
                  <pre className="inbox-detail-pre">$ {selectedTurn.command}</pre>
                )}
                {selectedTurn.planned_file &&
                  !selectedTurn.approval.details.includes(selectedTurn.planned_file) && (
                    <pre className="inbox-detail-pre">{selectedTurn.planned_file}</pre>
                  )}
                <div className="inline-acts">
                  <button
                    type="button"
                    className="btn pri act-y"
                    disabled={!onApprove || busyId === selected.id}
                    onClick={() => void handleDecision(selected, selectedTurn, "allow_once")}
                  >
                    允许本次 <kbd>Y</kbd>
                  </button>
                  <button
                    type="button"
                    className="btn sec act-a"
                    disabled={!onApprove || busyId === selected.id}
                    onClick={() => void handleDecision(selected, selectedTurn, "allow_session")}
                  >
                    总是允许 <kbd>A</kbd>
                  </button>
                  <button
                    type="button"
                    className="btn ghost act-n"
                    disabled={!onApprove || busyId === selected.id}
                    onClick={() => void handleDecision(selected, selectedTurn, "deny")}
                  >
                    拒绝 <kbd>N</kbd>
                  </button>
                </div>
              </div>
            )}

            {(selected.state === "failed" || selected.state === "paused" || selectedTurn?.error) && (
              <div className="errblk">
                <div className="eh">
                  <Icon name="info" size={14} />
                  <b>{selected.state === "paused" ? "已暂停" : "执行失败"}</b>
                </div>
                <pre className="elog">
                  {selectedTurn?.error ??
                    (selected.state === "paused"
                      ? "会话已暂停，打开会话可继续处理。"
                      : "未记录详细错误信息。")}
                </pre>
              </div>
            )}

            {selectedTurn?.denied && (
              <div className="inbox-denied-note">此轮审批已被拒绝。</div>
            )}

            <div className="inbox-sec-label">指令</div>
            <p>{selectedTurn?.prompt || selected.draft || "暂无指令内容"}</p>

            <div className="inbox-sec-label">最新回复</div>
            <div className="inbox-reply">{selectedTurn?.reply || "暂无回复"}</div>

            <div className="inbox-actions">
              <button
                type="button"
                className={selected.state === "ask" ? "btn sec" : "btn pri"}
                onClick={() => openTask(selected.id, "work")}
              >
                打开会话
              </button>
              {selected.files.length > 0 && (
                <button
                  type="button"
                  className="btn sec"
                  onClick={() => openTask(selected.id, "review")}
                >
                  审阅变更 ({selected.files.length})
                </button>
              )}
              <button
                type="button"
                className="btn ghost"
                disabled={!selected.unread || busyId === selected.id}
                onClick={() => void handleMarkRead(selected.id)}
              >
                {selected.unread ? "标为已读" : "已读"}
              </button>
            </div>
          </>
        )}
      </div>

      <div className="emptyblock">
        <div>
          <Icon name="inbox" size={28} />
          <b>收件箱为空</b>
          <p>待审批请求、失败提醒和已完成的会话通知会出现在这里。</p>
        </div>
      </div>
    </section>
  );
}

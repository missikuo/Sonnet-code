import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { TabList, hasOpenOverlay, useFirstMountStagger } from "../../components/ui";
import {
  Icon,
  Loader,
  ProviderLogo,
  useDocumentVisible,
} from "../../components/visual";
import type { ApprovalDecision, InputQuestion, Task, TaskState, Turn } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import {
  providerNames,
  taskRequestKind,
  taskRequestPreview,
  taskStateLabel,
  type MenuEntry,
  type ViewProps,
} from "../context";
import { EmptyArt } from "../../components/illustrations/Illustrations";
import { durationMs } from "../../styles/tokens";
import "../../styles/pages.css";
import "./inbox.css";

export interface InboxViewProps extends ViewProps {
  onApprove?: (
    taskId: string,
    turnId: string,
    requestId: string,
    decision: ApprovalDecision,
  ) => Promise<boolean | void>;
}

type InboxFilter = "all" | "ask" | "unread" | "failed";

interface TriageState {
  snoozed: Record<string, number>;
  dismissed: Record<string, string>;
}

const EMPTY_TRIAGE: TriageState = { snoozed: {}, dismissed: {} };

const triageKey = (workspaceId: string) => `sonnet:inbox-triage:${workspaceId}`;

const loadTriage = (workspaceId: string | undefined): TriageState => {
  if (!workspaceId) return EMPTY_TRIAGE;
  try {
    const raw = localStorage.getItem(triageKey(workspaceId));
    if (!raw) return EMPTY_TRIAGE;
    const parsed = JSON.parse(raw) as Partial<TriageState>;
    return {
      snoozed:
        parsed && typeof parsed.snoozed === "object" && parsed.snoozed
          ? parsed.snoozed
          : {},
      dismissed:
        parsed && typeof parsed.dismissed === "object" && parsed.dismissed
          ? parsed.dismissed
          : {},
    };
  } catch {
    return EMPTY_TRIAGE;
  }
};

const saveTriage = (workspaceId: string | undefined, state: TriageState) => {
  if (!workspaceId) return;
  try {
    localStorage.setItem(triageKey(workspaceId), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
};

// 「今日已处理」：只记录用户在收件箱里真实做过的操作（审批、答题、标为已读、移出、稍后提醒），
// 保存在本机，不从任务状态推测。
type HandledAction = "allow" | "deny" | "answer" | "read" | "dismiss" | "snooze";

interface HandledEntry {
  id: string;
  title: string;
  action: HandledAction;
  at: number;
}

const HANDLED_LABEL: Record<HandledAction, string> = {
  allow: "已允许",
  deny: "已拒绝",
  answer: "已回答",
  read: "已读",
  dismiss: "已移出",
  snooze: "稍后提醒",
};

const handledKey = (workspaceId: string) => `sonnet:inbox-handled:${workspaceId}`;
const HANDLED_KEEP_MS = 7 * 86_400_000;

const loadHandled = (workspaceId: string | undefined): HandledEntry[] => {
  if (!workspaceId) return [];
  try {
    const raw = localStorage.getItem(handledKey(workspaceId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is HandledEntry =>
        Boolean(entry) &&
        typeof entry.id === "string" &&
        typeof entry.title === "string" &&
        typeof entry.at === "number" &&
        entry.action in HANDLED_LABEL,
    );
  } catch {
    return [];
  }
};

const saveHandled = (workspaceId: string | undefined, entries: HandledEntry[]) => {
  if (!workspaceId) return;
  try {
    localStorage.setItem(handledKey(workspaceId), JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
};

const startOfToday = (nowMs: number): number => {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** 收件箱里就地答题：数字键 1–9 直选当前题，↵ 提交。 */
function InboxQuestionForm({
  questions,
  message,
  disabled,
  autoFocus,
  onSubmit,
}: {
  questions: InputQuestion[];
  message: string;
  disabled: boolean;
  autoFocus?: boolean;
  onSubmit: (answers: Record<string, string[]> | null) => Promise<void>;
}) {
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const answers = Object.fromEntries(
    questions.map(({ id, multiple }) => {
      const text = (custom[id] ?? "").trim();
      const selected = choices[id] ?? [];
      return [
        id,
        text ? (multiple ? [...new Set([...selected, text])] : [text]) : selected,
      ];
    }),
  );
  const ready = questions.every(({ id, required }) => !required || answers[id].length > 0);
  const busy = disabled || submitting;

  const pick = (question: InputQuestion, label: string, checked: boolean) => {
    const selected = choices[question.id] ?? [];
    const next = question.multiple
      ? checked
        ? [...selected, label]
        : selected.filter((item) => item !== label)
      : [label];
    setChoices((prev) => ({ ...prev, [question.id]: next }));
    if (!question.multiple) setCustom((prev) => ({ ...prev, [question.id]: "" }));
  };

  const run = async (value: Record<string, string[]> | null) => {
    if (busy) return;
    setSubmitting(true);
    try {
      await onSubmit(value);
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (autoFocus) formRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  return (
    <form
      ref={formRef}
      className="inbox-qform"
      tabIndex={-1}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        const target = event.target as HTMLElement;
        if (target.tagName === "INPUT" && (target as HTMLInputElement).type === "text") return;
        const first = questions[0];
        const n = Number(event.key);
        if (first && questions.length === 1 && n >= 1 && n <= Math.min(9, first.options.length)) {
          event.preventDefault();
          const label = first.options[n - 1].label;
          const on = (choices[first.id] ?? []).includes(label);
          pick(first, label, !on);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void run(answers);
      }}
    >
      {message && <pre className="inbox-detail-pre">{message}</pre>}
      {questions.map((question, qi) => (
        <fieldset key={question.id} className="inbox-q" disabled={busy}>
          <legend>
            {questions.length > 1 && <span className="inbox-q-tag">Q{qi + 1}</span>}
            {question.question}
          </legend>
          {question.options.map((option, oi) => {
            const checked = (choices[question.id] ?? []).includes(option.label);
            return (
              <label key={option.label} className={`inbox-q-opt${checked ? " on" : ""}`}>
                <input
                  name={`${question.id}`}
                  type={question.multiple ? "checkbox" : "radio"}
                  checked={checked}
                  onChange={(event) => pick(question, option.label, event.target.checked)}
                />
                <em>{oi + 1}</em>
                <span>
                  {option.label}
                  {option.description && <small>{option.description}</small>}
                </span>
              </label>
            );
          })}
          {question.accepts_text && (
            <TInput
              type="text"
              className="sm"
              value={custom[question.id] ?? ""}
              aria-label={`${question.header || question.question}的其他答案`}
              placeholder="其他答案"
              onChange={(event) => {
                setCustom((prev) => ({ ...prev, [question.id]: event.target.value }));
                if (!question.multiple) setChoices((prev) => ({ ...prev, [question.id]: [] }));
              }}
            />
          )}
        </fieldset>
      ))}
      <div className="inline-acts">
        <TButton type="submit" variant="primary" size="compact" disabled={!ready || busy}>
          {submitting && <Loader kind="planning" size={13} />}
          {questions.length ? "提交答案" : "继续"} <kbd>↵</kbd>
        </TButton>
        <TButton type="button" variant="ghost" size="compact" disabled={busy} onClick={() => void run(null)}>
          跳过
        </TButton>
      </div>
    </form>
  );
}


const isInteractiveKeyTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A" ||
    target.isContentEditable
  );
};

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

const formatTime = (iso: string, nowMs: number): string => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
};

const tomorrowMorning = (nowMs: number): number => {
  const d = new Date(nowMs);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
};

export function InboxView(props: InboxViewProps): JSX.Element {
  const {
    snapshot,
    workspace,
    task: activeTask,
    openTask,
    editTask,
    pickWorkspace,
    menu,
    onApprove,
    notify,
    reportError,
  } = props;

  const [filter, setFilter] = useState<InboxFilter>("all");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const pageVisible = useDocumentVisible();
  const [triage, setTriage] = useState<TriageState>(() =>
    loadTriage(workspace?.id),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [handled, setHandled] = useState<HandledEntry[]>(() => loadHandled(workspace?.id));
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const busyRef = useRef<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const setBusy = useCallback((id: string | null) => {
    busyRef.current = id;
    setBusyId(id);
  }, []);

  useEffect(() => {
    setTriage(loadTriage(workspace?.id));
    setHandled(loadHandled(workspace?.id));
    setExpandedId(null);
    setFilter("all");
  }, [workspace?.id]);

  // Refresh relative timestamps and expire snoozes only while visible
  useEffect(() => {
    if (!pageVisible) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), durationMs.relativeTimeRefresh);
    return () => window.clearInterval(id);
  }, [pageVisible]);

  const recordHandled = useCallback(
    (task: Task, action: HandledAction) => {
      const wsId = workspace?.id;
      if (!wsId) return;
      const now = Date.now();
      const next = [
        { id: task.id, title: task.title, action, at: now },
        ...loadHandled(wsId).filter((entry) => now - entry.at < HANDLED_KEEP_MS),
      ].slice(0, 200);
      saveHandled(wsId, next);
      setHandled(next);
    },
    [workspace?.id],
  );

  const handledToday = useMemo(() => {
    const start = startOfToday(nowMs);
    return handled.filter((entry) => entry.at >= start);
  }, [handled, nowMs]);

  const updateTriage = useCallback(
    (wsId: string | undefined, next: TriageState) => {
      if (wsId && wsId === workspace?.id) {
        setTriage(next);
      }
      saveTriage(wsId, next);
    },
    [workspace?.id],
  );

  const profilesById = useMemo(() => {
    const map = new Map<string, (typeof snapshot.profiles)[number]>();
    for (const p of snapshot.profiles) map.set(p.id, p);
    return map;
  }, [snapshot.profiles]);

  const { allItems, hiddenCount } = useMemo(() => {
    if (!workspace) return { allItems: [] as Task[], hiddenCount: 0 };
    let hidden = 0;
    const eligible = workspace.tasks.filter((t) => {
      if (t.state === "closed" || t.state === "draft") return false;
      const inInbox =
        t.state === "ask" ||
        t.state === "failed" ||
        t.state === "paused" ||
        t.unread ||
        ((t.state === "done" || t.state === "stop") && t.turns.length > 0);
      if (!inInbox) return false;

      // Critical pending approval requests always surface
      if (t.state === "ask") return true;

      const snoozeUntil = triage.snoozed[t.id];
      if (typeof snoozeUntil === "number" && snoozeUntil > nowMs) {
        hidden += 1;
        return false;
      }

      const dismissedAt = triage.dismissed[t.id];
      if (dismissedAt && dismissedAt === t.updated_at) {
        hidden += 1;
        return false;
      }

      return true;
    });

    eligible.sort((a, b) => {
      const aAsk = a.state === "ask" ? 1 : 0;
      const bAsk = b.state === "ask" ? 1 : 0;
      if (aAsk !== bAsk) return bAsk - aAsk;
      const aTime = Date.parse(a.updated_at);
      const bTime = Date.parse(b.updated_at);
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) return bTime - aTime;
      return b.updated_at.localeCompare(a.updated_at);
    });

    return { allItems: eligible, hiddenCount: hidden };
  }, [workspace, triage, nowMs]);

  const counts = useMemo(() => {
    let ask = 0;
    let unread = 0;
    let failed = 0;
    for (const t of allItems) {
      if (t.state === "ask") ask += 1;
      if (t.unread) unread += 1;
      if (t.state === "failed" || t.state === "paused") failed += 1;
    }
    return { ask, unread, failed };
  }, [allItems]);

  const items = useMemo(() => {
    return allItems.filter((t) => {
      if (filter === "ask") return t.state === "ask";
      if (filter === "unread") return t.unread;
      if (filter === "failed") return t.state === "failed" || t.state === "paused";
      return true;
    });
  }, [allItems, filter]);
  // 列表首屏错开入场：只在本视图挂载后第一次有条目时播放，切筛选 / 数据刷新不再播
  const listRef = useRef<HTMLDivElement>(null);
  useFirstMountStagger(listRef, ".li", items.length > 0);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (activeTask && allItems.some((t) => t.id === activeTask.id)) {
      return activeTask.id;
    }
    return allItems[0]?.id ?? null;
  });

  const selected = useMemo(
    () => items.find((t) => t.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    } else if (!selected && selectedId !== null) {
      setSelectedId(null);
    }
  }, [selected, selectedId]);

  const handleDecision = useCallback(
    async (task: Task, turn: Turn, decision: ApprovalDecision) => {
      if (!turn.approval || turn.approval.questions || !onApprove) return;
      if (decision === "allow_session" && !turn.approval.can_remember) return;
      if (busyRef.current === task.id) return;
      setBusy(task.id);
      try {
        const result = await onApprove(
          task.id,
          turn.id,
          turn.approval.id,
          decision,
        );
        if (result === false) return;
        recordHandled(task, decision === "deny" ? "deny" : "allow");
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
        setBusy(null);
      }
    },
    [notify, onApprove, recordHandled, reportError, setBusy],
  );

  const handleAnswer = useCallback(
    async (task: Task, turn: Turn, answers: Record<string, string[]> | null) => {
      if (!turn.approval) return;
      if (!isTauriRuntime()) {
        // 浏览器预览没有后端，不伪造答题结果
        notify("浏览器预览无法提交答案，请在桌面端处理");
        return;
      }
      if (busyRef.current === task.id) return;
      setBusy(task.id);
      try {
        await desktop.answerInput(task.id, turn.id, turn.approval.id, answers);
        await props.refreshTask(task.id);
        recordHandled(task, "answer");
        setExpandedId(null);
        notify(answers ? "已提交答案" : "已跳过提问");
      } catch (err) {
        reportError(err);
      } finally {
        setBusy(null);
      }
    },
    [notify, props.refreshTask, recordHandled, reportError, setBusy],
  );

  const handleMarkRead = useCallback(
    async (taskId: string) => {
      if (busyRef.current === taskId) return;
      setBusy(taskId);
      try {
        await editTask(taskId, { kind: "read" });
        const task = allItems.find((t) => t.id === taskId);
        if (task) recordHandled(task, "read");
        notify("已标为已读");
      } catch (err) {
        reportError(err);
      } finally {
        setBusy(null);
      }
    },
    [allItems, editTask, notify, recordHandled, reportError, setBusy],
  );

  const handleMarkAllRead = useCallback(async () => {
    const unreadTasks = allItems.filter((t) => t.unread);
    if (unreadTasks.length === 0 || markingAll) return;
    setMarkingAll(true);
    let succeeded = 0;
    let firstError: unknown = null;
    try {
      for (const t of unreadTasks) {
        try {
          await editTask(t.id, { kind: "read" });
          succeeded += 1;
        } catch (err) {
          if (firstError === null) firstError = err;
        }
      }
      const failed = unreadTasks.length - succeeded;
      if (failed === 0) {
        notify(`已将 ${succeeded} 条标为已读`);
      } else {
        notify(`已标为已读 ${succeeded} 条，${failed} 条失败`);
        if (firstError !== null) reportError(firstError);
      }
    } finally {
      setMarkingAll(false);
    }
  }, [allItems, editTask, markingAll, notify, reportError]);

  const handleSnooze = useCallback(
    (anchor: HTMLElement, task: Task) => {
      const wsId = workspace?.id;
      if (!wsId) return;
      const apply = (untilMs: number, label: string) => {
        const prev = loadTriage(wsId);
        const next: TriageState = {
          ...prev,
          snoozed: { ...prev.snoozed, [task.id]: untilMs },
        };
        updateTriage(wsId, next);
        setNowMs(Date.now());
        recordHandled(task, "snooze");
        notify(`已将「${task.title}」稍后提醒（${label}）`, () => {
          updateTriage(wsId, prev);
          setSelectedId(task.id);
        });
      };
      const base = Date.now();
      const entries: MenuEntry[] = [
        { label: "30 分钟后", run: () => apply(base + 30 * 60_000, "30 分钟后") },
        { label: "2 小时后", run: () => apply(base + 2 * 3600_000, "2 小时后") },
        {
          label: "明天 09:00",
          run: () => apply(tomorrowMorning(base), "明天 09:00"),
        },
      ];
      menu(anchor, entries);
    },
    [menu, notify, recordHandled, updateTriage, workspace?.id],
  );

  const handleDismiss = useCallback(
    (task: Task) => {
      const wsId = workspace?.id;
      if (!wsId) return;
      const prev = loadTriage(wsId);
      const next: TriageState = {
        ...prev,
        dismissed: { ...prev.dismissed, [task.id]: task.updated_at },
      };
      updateTriage(wsId, next);
      recordHandled(task, "dismiss");
      notify(`已将「${task.title}」移出收件箱`, () => {
        updateTriage(wsId, prev);
        setSelectedId(task.id);
      });
    },
    [notify, recordHandled, updateTriage, workspace?.id],
  );

  const showHandledToday = useCallback(
    (anchor: HTMLElement) => {
      if (handledToday.length === 0) return;
      const entries: MenuEntry[] = handledToday.slice(0, 20).map((entry) => {
        const d = new Date(entry.at);
        const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        return {
          label: `${HANDLED_LABEL[entry.action]} · ${entry.title}`,
          hint: hhmm,
          run: () => openTask(entry.id, "work"),
        };
      });
      menu(anchor, entries);
    },
    [handledToday, menu, openTask],
  );

  const handleRestoreHidden = useCallback(() => {
    const wsId = workspace?.id;
    if (!wsId) return;
    const prev = loadTriage(wsId);
    updateTriage(wsId, EMPTY_TRIAGE);
    notify("已恢复全部隐藏与稍后提醒的通知", () => {
      updateTriage(wsId, prev);
    });
  }, [notify, updateTriage, workspace?.id]);

  // Scoped keyboard navigation & approval hotkeys (guarded against overlays & buttons)
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (hasOpenOverlay()) return;
      if (isInteractiveKeyTarget(e.target)) return;
      if (!selected) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const idx = items.findIndex((t) => t.id === selected.id);
        if (idx < 0) return;
        const nextIdx =
          e.key === "ArrowDown"
            ? Math.min(items.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        if (nextIdx !== idx) {
          e.preventDefault();
          const nextItem = items[nextIdx];
          setSelectedId(nextItem.id);
          requestAnimationFrame(() => {
            rowRefs.current.get(nextItem.id)?.scrollIntoView({ block: "nearest" });
          });
        }
        return;
      }

      const turn = lastTurnOf(selected);
      if (
        selected.state === "ask" &&
        turn?.approval &&
        !turn.approval.questions &&
        onApprove &&
        busyRef.current !== selected.id
      ) {
        if (e.key === "y" || e.key === "Y") {
          e.preventDefault();
          void handleDecision(selected, turn, "allow_once");
        } else if ((e.key === "a" || e.key === "A") && turn.approval.can_remember) {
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
  }, [selected, items, onApprove, handleDecision]);

  if (!workspace) {
    return (
      <section className="view split show isempty" id="v-inbox">
        <div className="vhead">
          <h1>收件箱</h1>
        </div>
        <div className="emptyblock on">
          <div>
            <EmptyArt slot="inbox" fallback={<Loader kind="waiting" size={52} />} />
            <b>尚未打开工作区</b>
            <p>选择一个项目文件夹后，审批请求与完成通知会集中显示在这里。</p>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void pickWorkspace().catch(reportError)}
            >
              选择项目
            </TButton>
          </div>
        </div>
      </section>
    );
  }

  const selectedTurn = selected ? lastTurnOf(selected) : undefined;
  const selectedProfile = selected
    ? profilesById.get(selected.profile_id ?? selectedTurn?.profile_id ?? "")
    : undefined;
  const trulyEmpty = allItems.length === 0 && hiddenCount === 0;

  /** 待处理请求的就地操作：提问 → 答题表单；审批 → 允许 / 本会话允许 / 拒绝。 */
  const renderPendingActions = (task: Task, turn: Turn, inline: boolean) => {
    const approval = turn.approval;
    if (!approval) return null;
    const busy = busyId === task.id;
    if (approval.questions) {
      return (
        <InboxQuestionForm
          key={approval.id}
          questions={approval.questions}
          message={inline ? "" : approval.details}
          disabled={busy}
          autoFocus={inline}
          onSubmit={(answers) => handleAnswer(task, turn, answers)}
        />
      );
    }
    return (
      <div className="inline-acts" onClick={(event) => event.stopPropagation()}>
        <TButton
          type="button"
          variant="primary" size="compact"
          disabled={!onApprove || busy}
          onClick={() => void handleDecision(task, turn, "allow_once")}
        >
          允许本次 <kbd className="inbox-kbd-on-pri">Y</kbd>
        </TButton>
        {approval.can_remember && (
          <TButton
            type="button"
            variant="secondary" size="compact" className="act-a"
            disabled={!onApprove || busy}
            onClick={() => void handleDecision(task, turn, "allow_session")}
          >
            本会话允许 <kbd>A</kbd>
          </TButton>
        )}
        <TButton
          type="button"
          variant="ghost" size="compact" className="act-n"
          disabled={!onApprove || busy}
          onClick={() => void handleDecision(task, turn, "deny")}
        >
          拒绝 <kbd>N</kbd>
        </TButton>
      </div>
    );
  };

  return (
    <section
      className={`view split show${trulyEmpty ? " isempty" : ""}`}
      id="v-inbox"
    >
      <div className="vhead">
        <h1>收件箱</h1>
        <p>
          待处理 {counts.ask}
          <span className="meta-sep" aria-hidden="true">·</span>
          未读 {counts.unread}
          {counts.failed > 0 && (
            <>
              <span className="meta-sep" aria-hidden="true">·</span>
              异常 {counts.failed}
            </>
          )}
        </p>
        <span className="sp" />
        <div className="acts">
          <button
            type="button"
            className="inbox-handled"
            disabled={handledToday.length === 0}
            data-tip={handledToday.length > 0 ? "查看今日已处理" : "今天还没有在收件箱处理过通知"}
            onClick={(e) => showHandledToday(e.currentTarget)}
          >
            <Icon name="check" size={12} />
            今日已处理 <b>{handledToday.length}</b>
          </button>
          <TButton
            type="button"
            variant="secondary" size="compact"
            disabled={counts.unread === 0 || markingAll}
            onClick={() => void handleMarkAllRead()}
          >
            {markingAll && <Loader kind="planning" size={13} />}
            {markingAll ? "处理中…" : "全部标为已读"}
          </TButton>
        </div>
      </div>

      <div className="pbar">
        <TabList className="ptabs edge-fade" label="收件箱筛选">
          {(
            [
              { value: "all", label: "全部", count: 0 },
              { value: "ask", label: "待回答和授权", count: counts.ask },
              { value: "unread", label: "未读", count: counts.unread },
              { value: "failed", label: "失败", count: counts.failed },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={filter === option.value}
              className={filter === option.value ? "on" : ""}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
              {option.count > 0 && <em>{option.count}</em>}
            </button>
          ))}
        </TabList>
      </div>

      <div className="inbox-list-col">
        <div
          ref={listRef}
          className="list rowl inbox-list-scroll"
          role="listbox"
          aria-label="收件箱列表"
        >
          {items.length === 0 ? (
            <div className="inbox-list-empty">
              <span>
                {filter === "all"
                  ? hiddenCount > 0
                    ? "所有通知均已隐藏或稍后提醒"
                    : "没有待处理的通知"
                  : "当前筛选下没有通知"}
              </span>
              {filter !== "all" ? (
                <TButton
                  type="button"
                  variant="secondary" size="compact"
                  onClick={() => setFilter("all")}
                >
                  显示全部
                </TButton>
              ) : hiddenCount > 0 ? (
                <TButton
                  type="button"
                  variant="secondary" size="compact"
                  onClick={handleRestoreHidden}
                >
                  恢复隐藏 ({hiddenCount})
                </TButton>
              ) : null}
            </div>
          ) : (
            items.map((item) => {
              const turn = lastTurnOf(item);
              const profile = profilesById.get(
                item.profile_id ?? turn?.profile_id ?? "",
              );
              const isAct = selected?.id === item.id;
              const pending = item.state === "ask" && turn?.approval ? turn : undefined;
              const expanded = Boolean(pending) && expandedId === item.id;
              const requestKind = taskRequestKind(item);
              const snippet =
                item.state === "ask"
                  ? taskRequestPreview(item)
                  : item.state === "failed" && turn?.error
                    ? turn.error
                    : turn?.reply || turn?.prompt || item.branch;

              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(item.id, el);
                    else rowRefs.current.delete(item.id);
                  }}
                  className={`li${isAct ? " act" : ""}${expanded ? " open" : ""}`}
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
                      <span className="udot" data-tip="未读" />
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
                      <span className="t1" data-tip={item.title}>
                        {item.title}
                      </span>
                      <span className={`tag ${stateTagClass(item.state)}`}>
                        {taskStateLabel(item)}
                      </span>
                    </div>
                    <div className="t2">
                      {(item.branch || profile) && (
                        <span className="t2-main">
                          {item.branch && (
                            <span className="mono">{item.branch}</span>
                          )}
                          {item.branch && profile ? (
                            <span className="meta-sep" aria-hidden="true">·</span>
                          ) : null}
                          {profile ? profile.label : ""}
                        </span>
                      )}
                      <span className="t2-time">
                        {item.branch || profile ? (
                          <span className="meta-sep" aria-hidden="true">·</span>
                        ) : null}
                        {formatTime(item.updated_at, nowMs)}
                      </span>
                    </div>
                    <div className="inbox-snippet">{snippet}</div>
                    {expanded && pending && (
                      <div className="inbox-inline">
                        {pending.approval && !pending.approval.questions && (
                          <pre className="inbox-detail-pre">
                            {pending.approval.details || pending.command || "无额外详情"}
                          </pre>
                        )}
                        {renderPendingActions(item, pending, true)}
                      </div>
                    )}
                  </div>
                  {pending && (
                    <button
                      type="button"
                      className={`ib inbox-expand${expanded ? " on" : ""}`}
                      aria-expanded={expanded}
                      aria-label={
                        expanded
                          ? "收起"
                          : requestKind === "question"
                            ? "展开答题"
                            : "展开授权"
                      }
                      data-tip={
                        expanded
                          ? "收起"
                          : requestKind === "question"
                            ? "就地答题"
                            : "就地授权"
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId(item.id);
                        setExpandedId(expanded ? null : item.id);
                      }}
                    >
                      <Icon name="down" size={14} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {hiddenCount > 0 && (
          <div className="inbox-hidden-bar">
            <span>已隐藏 / 稍后提醒 {hiddenCount} 条</span>
            <TButton
              type="button"
              variant="ghost" size="compact"
              onClick={handleRestoreHidden}
            >
              全部恢复
            </TButton>
          </div>
        )}
      </div>

      <div className="detail">
        {selected ? (
          <>
            <h2 className="inbox-h2">{selected.title}</h2>
            <div className="inbox-meta-row">
              <span className={`tag ${stateTagClass(selected.state)}`}>
                {taskStateLabel(selected)}
              </span>
              {selected.branch && (
                <span className="inbox-meta-item mono">{selected.branch}</span>
              )}
              {selectedProfile && (
                <span className="inbox-meta-item">
                  <ProviderLogo
                    provider={selectedProfile.provider}
                    size={13}
                    label={providerNames[selectedProfile.provider]}
                  />
                  <span>
                    {providerNames[selectedProfile.provider]} ·{" "}
                    {selectedProfile.label}
                  </span>
                </span>
              )}
              {(selected.model || selectedTurn?.model) && (
                <span className="inbox-meta-item mono">
                  {selected.model ?? selectedTurn?.model}
                </span>
              )}
              <span className="inbox-meta-item">
                {formatTime(selected.updated_at, nowMs)}
              </span>
            </div>

            {selected.state === "ask" && selectedTurn?.approval && (
              <div className="approve">
                <div className="q">
                  <Icon name="shield" size={14} />
                  <span>{selectedTurn.approval.title}</span>
                </div>
                {!selectedTurn.approval.questions && (
                  <pre className="inbox-detail-pre">
                    {selectedTurn.approval.details || "无额外详情"}
                  </pre>
                )}
                {selectedTurn.command &&
                  !selectedTurn.approval.details.includes(
                    selectedTurn.command,
                  ) && (
                    <pre className="inbox-detail-pre">
                      $ {selectedTurn.command}
                    </pre>
                  )}
                {selectedTurn.planned_file &&
                  !selectedTurn.approval.details.includes(
                    selectedTurn.planned_file,
                  ) && (
                    <pre className="inbox-detail-pre">
                      {selectedTurn.planned_file}
                    </pre>
                  )}
                {renderPendingActions(selected, selectedTurn, false)}
              </div>
            )}

            {(selected.state === "failed" ||
              selected.state === "paused" ||
              selectedTurn?.error) && (
              <div className="errblk">
                <div className="eh">
                  <Loader
                    kind={selected.state === "paused" ? "waiting" : "failed"}
                    size={16}
                  />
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
            <p className="inbox-prompt">
              {selectedTurn?.prompt || selected.draft || "暂无指令内容"}
            </p>

            <div className="inbox-sec-label">最新回复</div>
            <div className="inbox-reply">
              {selectedTurn?.reply || "暂无回复"}
            </div>

            <div className="inbox-actions">
              <div className="inbox-actions-main">
                <TButton
                  type="button"
                  variant={selected.state === "ask" ? "secondary" : "primary"}
                  size="compact"
                  onClick={() => openTask(selected.id, "work")}
                >
                  打开会话
                </TButton>
                {selected.files.length > 0 && (
                  <TButton
                    type="button"
                    variant="secondary" size="compact"
                    onClick={() => openTask(selected.id, "review")}
                  >
                    审阅变更 ({selected.files.length})
                  </TButton>
                )}
              </div>
              <div className="inbox-actions-util">
                {selected.unread ? (
                  <TButton
                    type="button"
                    variant="ghost" size="compact"
                    disabled={busyId === selected.id}
                    onClick={() => void handleMarkRead(selected.id)}
                  >
                    标为已读
                  </TButton>
                ) : (
                  <span className="inbox-read-state">
                    <Icon name="check" size={12} />
                    已读
                  </span>
                )}
                {selected.state !== "ask" && (
                  <>
                    <TButton
                      type="button"
                      variant="ghost" size="compact"
                      onClick={(e) => handleSnooze(e.currentTarget, selected)}
                    >
                      稍后提醒
                    </TButton>
                    <TButton
                      type="button"
                      variant="ghost" size="compact"
                      onClick={() => handleDismiss(selected)}
                    >
                      移出收件箱
                    </TButton>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="inbox-list-empty">
            <span>选择左侧通知查看详情</span>
          </div>
        )}
      </div>

      <div className="emptyblock">
        <div>
          <EmptyArt slot="inbox" fallback={<Loader kind="waiting" size={52} />} />
          <b>收件箱为空</b>
          <p>待审批请求、失败提醒和已完成的会话通知会出现在这里。</p>
        </div>
      </div>
    </section>
  );
}

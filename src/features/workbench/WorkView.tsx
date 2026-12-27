import { TButton } from "../../components/tahoeui/sonnet/controls";
import { isTauri } from "@tauri-apps/api/core";
import {quote} from "../../ipc/excerpts";
import { useProfileStatuses } from "../../ipc/accounts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, Loader, stepAnimKind, useDocumentVisible } from "../../components/visual";
import type { ApprovalMode, Reference, Task, TaskDir, Turn } from "../../ipc";
import { live, operationAccountMismatch, providerNames, type MenuEntry } from "../context";
import { CodeSplit } from "./CodeSplit";
import { BranchPicker } from "./BranchPicker";
import { Composer } from "./Composer";
import { ChildApprovals, DelegationCard, childTitle } from "./ChildCards";
import { SubagentActivity, SubagentReadOnlyBar } from "./SubagentViews";
import { threadTab } from "../../state/rightPanel";
import { DetailsCard } from "./DetailsCard";
import { RunStrip } from "./RunStrip";
import { ThreadRail } from "./ThreadRail";
import { TurnItem } from "./TurnItem";
import type { WorkbenchProps } from "./types";
import {
  STARTER_PROMPTS,
  asBoolOrVoid,
  findProfile,
  getElapsedSeconds,
  invokeApprove,
  invokeRollback,
  invokeStopTurn,
  isNewTask,
  isOverlayOpen,
  isProfileExhausted,
  accountModelTarget,
  supportsMode,
  resolveActiveModel,
} from "./utils";
import { useAutoCollapse } from "../../state/autoCollapse";
import { draftMemory } from "../../state/draftMemory";
import { durationMs } from "../../styles/tokens";
import "./workbench.css";

const VIRTUALIZE_THRESHOLD = 20;
const LEAVE_LATEST_DISTANCE = 48;
const REACH_LATEST_DISTANCE = 2;

function threadPosition(el: HTMLDivElement) {
  return { top: el.scrollTop, end: el.scrollHeight - el.clientHeight };
}

function keepsComposerOpen(target: EventTarget | null) {
  return target instanceof Element && target.closest("[data-composer-focus]") !== null;
}

interface PendingSend {
  delivery?:"queue"|"steer"|"interrupt";
  prompt: string;
  refs: Reference[];
  profile_id: string;
  model: string;
  effort: string | null;
  mode: ApprovalMode;
  dir: TaskDir;
}

export function WorkView(props: WorkbenchProps) {
  const {
    task,
    workspace,
    snapshot,
    codePath,
    detailsMode = "auto",
    onCloseDetails,
  } = props;
  const accountStatuses = useProfileStatuses(snapshot.profiles);
  const [draft, setDraft] = useState(task?.draft ?? "");
  const [refs, setRefs] = useState<Reference[]>(task?.refs ?? []);
  const [newTaskOpts, setNewTaskOpts] = useState<{
    profile_id: string | null;
    model: string | null;
    effort: string | null;
    mode: ApprovalMode;
    dir: TaskDir;
  }>(() => ({
    profile_id: null,
    model: null,
    effort: null,
    mode: snapshot.preferences.default_mode,
    dir: snapshot.preferences.worktree ? "tree" : "current",
  }));
  const detailsEffectiveOpen = detailsMode !== "off";
  const detailsNarrowOpen = detailsMode === "on";
  const [codeWidth, setCodeWidth] = useState(420);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pageVisible = useDocumentVisible();
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(
    null,
  );
  const [showJump, setShowJump] = useState(false);
  const [autoCollapse] = useAutoCollapse();
  const [composerFocused, setComposerFocused] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const compCollapsed = autoCollapse && showJump && !composerFocused && task?.kind !== "subagent";

  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<HTMLDivElement | null>(null);
  const pinnedBottomRef = useRef(true);
  const threadPositionRef = useRef<ReturnType<typeof threadPosition> | null>(null);
  const prevTaskIdRef = useRef<string | null>(task?.id ?? null);
  const autoFocusedTaskRef = useRef<string | null>(null);
  const prevTurnsLenRef = useRef<number>(task?.turns.length ?? 0);
  const lastHistory = useRef<{ taskId: string; count: number; last?: string } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{
    taskId: string;
    text: string;
    refs: Reference[];
  } | null>(null);
  const pendingSendRef = useRef<PendingSend | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const editTaskRef = useRef(props.editTask);
  editTaskRef.current = props.editTask;

  const flushDraftSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    if (!pending) return;
    pendingDraftRef.current = null;
    void editTaskRef
      .current(pending.taskId, {
        kind: "draft",
        text: pending.text,
        refs: pending.refs,
      })
      .catch(() => undefined);
  }, []);

  const cancelDraftSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingDraftRef.current = null;
  }, []);

  // Flush any pending draft on unmount
  useEffect(() => {
    return () => {
      flushDraftSave();
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, [flushDraftSave]);

  // Sync draft/refs when switching tasks (flush pending save for previous task first)
  useEffect(() => {
    const nextId = task?.id ?? null;
    if (prevTaskIdRef.current !== nextId) {
      flushDraftSave();
      prevTaskIdRef.current = nextId;
      autoFocusedTaskRef.current = null;
      setDraft(task?.draft ?? "");
      setRefs(task?.refs ?? []);
      setDismissedBannerKey(null);
      pinnedBottomRef.current = true;
      prevTurnsLenRef.current = task?.turns.length ?? 0;
      setShowJump(false);
    }
  }, [flushDraftSave, task?.draft, task?.id, task?.refs, task?.turns.length]);

  // Restore composer focus & saved caret whenever opening a session that has a draft
  useEffect(() => {
    if (!task || autoFocusedTaskRef.current === task.id) return;
    const taskId = task.id;
    if (!task.draft.trim() && task.refs.length === 0) {
      autoFocusedTaskRef.current = taskId;
      return;
    }
    const raf = requestAnimationFrame(() => {
      autoFocusedTaskRef.current = taskId;
      if (isOverlayOpen()) return;
      if (document.querySelector(".sess.renaming")) return;
      const active = document.activeElement;
      if (active?.closest(".term, [role='dialog'], .tt-edit")) return;
      const el = taRef.current;
      if (!el || !el.isConnected) return;
      el.focus({ preventScroll: true });
      const saved = draftMemory.getCaret(taskId);
      if (saved) {
        const len = el.value.length;
        const start = Math.max(0, Math.min(saved.start, len));
        const end = Math.max(0, Math.min(saved.end, len));
        el.setSelectionRange(start, end, saved.direction);
        el.scrollTop = saved.scrollTop;
      } else {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [task?.id, task?.draft, task?.refs.length]);

  // Clear local draft when backend advances turn count for the same task and clears task.draft
  useEffect(() => {
    if (!task) return;
    const prev = lastHistory.current;
    const count = task.turns.length;
    const last = task.turns.at(-1)?.id;
    if (prev?.taskId === task.id && (count < prev.count || last !== prev.last)) {
      cancelDraftSave();
      setDraft(task.draft);
      setRefs(task.refs);
    }
    lastHistory.current = { taskId: task.id, count, last };
  }, [cancelDraftSave, task]);

  // Submit pending prompt immediately once a newly created draft task arrives
  useEffect(() => {
    const pending = pendingSendRef.current;
    if (!pending || !task || task.state !== "draft" || task.turns.length > 0) {
      return;
    }
    pendingSendRef.current = null;
    void (async () => {
      try {
        const res = asBoolOrVoid(
          await props.send({
            task_id: task.id,
            ...pending,
            conflict: null,
          }),
        );
        if (res !== false) {
          cancelDraftSave();
          setDraft("");
          setRefs([]);
        }
      } catch (err) {
        props.reportError(err);
      }
    })();
  }, [cancelDraftSave, props, task]);

  // Persist draft edits (debounced per task)
  const scheduleDraftSave = useCallback(
    (nextText: string, nextRefs: Reference[]) => {
      if (!task) return;
      pendingDraftRef.current = {
        taskId: task.id,
        text: nextText,
        refs: nextRefs,
      };
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const pending = pendingDraftRef.current;
        if (!pending) return;
        pendingDraftRef.current = null;
        void editTaskRef
          .current(pending.taskId, {
            kind: "draft",
            text: pending.text,
            refs: pending.refs,
          })
          .catch(() => undefined);
      }, durationMs.draftSave);
    },
    [task],
  );

  const handleDraftChange = useCallback(
    (text: string) => {
      setDraft(text);
      if (task) {
        if (text.trim().length === 0 && refs.length === 0) {
          draftMemory.clearTask(task.id);
        } else if (text.trim().length > 0) {
          draftMemory.markOrigin(task.id);
        }
      }
      scheduleDraftSave(text, refs);
    },
    [refs, scheduleDraftSave, task],
  );

  const handleRefsChange = useCallback(
    (nextRefs: Reference[]) => {
      setRefs(nextRefs);
      if (task) {
        if (draft.trim().length === 0 && nextRefs.length === 0) {
          draftMemory.clearTask(task.id);
        } else if (nextRefs.length > 0) {
          draftMemory.markOrigin(task.id);
        }
      }
      scheduleDraftSave(draft, nextRefs);
    },
    [draft, scheduleDraftSave, task],
  );

  useEffect(()=>{
    const append=(e:Event)=>{
      const detail=(e as CustomEvent<{taskId:string,attachment:Reference}>).detail;
      if(task?.id!==detail.taskId)return;
      e.preventDefault();
      handleRefsChange([...refs,detail.attachment]);
    };
    window.addEventListener("sonnet:excerpt",append);
    return ()=>window.removeEventListener("sonnet:excerpt",append);
  },[task?.id,refs,handleRefsChange]);

  // Live 1s timer while running (paused completely in background tabs)
  useEffect(() => {
    if (!task || task.state !== "run" || !pageVisible) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), durationMs.elapsedRefresh);
    return () => window.clearInterval(id);
  }, [task?.id, task?.state, pageVisible]);

  const turns = task?.turns ?? [];
  const shouldVirtualize = turns.length > VIRTUALIZE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? turns.length : 0,
    getScrollElement: () => threadRef.current,
    estimateSize: () => 220,
    overscan: 6,
  });

  // Avoid repeated scrollToIndex calls on streamed deltas.
  const lastReplyLen = turns[turns.length - 1]?.reply.length ?? 0;
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !pinnedBottomRef.current) {
      prevTurnsLenRef.current = turns.length;
      return;
    }
    const turnAdded = turns.length > prevTurnsLenRef.current;
    prevTurnsLenRef.current = turns.length;

    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const node = threadRef.current;
      if (!node || !pinnedBottomRef.current) return;
      if (shouldVirtualize && turnAdded && turns.length > 0) {
        virtualizer.scrollToIndex(turns.length - 1, { align: "end" });
      } else {
        node.scrollTop = node.scrollHeight;
      }
      threadPositionRef.current = threadPosition(node);
    });
  }, [lastReplyLen, shouldVirtualize, turns.length, virtualizer]);

  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const top = threadPositionRef.current?.top ?? thread.scrollTop;
    thread.style.removeProperty("--thread-end-space");
    if (pinnedBottomRef.current) {
      thread.scrollTop = thread.scrollHeight;
    } else {
      if (compCollapsed) {
        // Reclaim reading space without letting the shorter scroll range clamp the current line.
        const space = Math.ceil(top - threadPosition(thread).end + REACH_LATEST_DISTANCE + 1);
        if (space > 0) thread.style.setProperty("--thread-end-space", `${space}px`);
      }
      thread.scrollTop = top;
    }
    threadPositionRef.current = threadPosition(thread);
  }, [compCollapsed]);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const observer = new ResizeObserver(() => {
      if (pinnedBottomRef.current) thread.scrollTop = thread.scrollHeight;
      threadPositionRef.current = threadPosition(thread);
    });
    observer.observe(thread);
    if (virtualListRef.current) observer.observe(virtualListRef.current);
    return () => observer.disconnect();
  }, [task?.id, turns.length > 0, shouldVirtualize]);

  const readHistory = () => {
    pinnedBottomRef.current = false;
    setShowJump(true);
  };

  const scrollToBottom = () => {
    const el = threadRef.current;
    if (!el) return;
    pinnedBottomRef.current = true;
    setShowJump(false);
    if (shouldVirtualize && turns.length > 0) {
      virtualizer.scrollToIndex(turns.length - 1, { align: "end" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    threadPositionRef.current = threadPosition(el);
  };

  const returnToLatest = () => {
    scrollToBottom();
    threadRef.current?.focus({ preventScroll: true });
  };

  const handleThreadScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    const previous = threadPositionRef.current;
    const current = threadPosition(el);
    threadPositionRef.current = current;
    if (!previous || current.end !== previous.end) return;
    const distance = current.end - current.top;
    if (pinnedBottomRef.current && current.top < previous.top && distance >= LEAVE_LATEST_DISTANCE) {
      readHistory();
    } else if (!pinnedBottomRef.current && current.top > previous.top && distance <= REACH_LATEST_DISTANCE) {
      scrollToBottom();
    }
  };

  const expandComposer = () => {
    setComposerFocused(true);
    requestAnimationFrame(() => {
      if (taRef.current) {
        taRef.current.focus({ preventScroll: true });
      } else {
        setComposerFocused(false);
      }
    });
  };

  // Keyboard shortcuts Y / A / N for inline approval (gated on no open overlay)
  useEffect(() => {
    if (!task) return;
    const lastTurn = task.turns[task.turns.length - 1];
    if (!lastTurn) return;
    const request = lastTurn.approval;
    if (task.state !== "ask" || !request || request.questions) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isOverlayOpen()) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      const requestId = request.id;
      if (key === "y") {
        e.preventDefault();
        void invokeApprove(
          props,
          task.id,
          lastTurn.id,
          requestId,
          "allow_once",
        ).catch(props.reportError);
      } else if (key === "a" && request.can_remember) {
        e.preventDefault();
        void invokeApprove(
          props,
          task.id,
          lastTurn.id,
          requestId,
          "allow_session",
        ).catch(props.reportError);
      } else if (key === "n") {
        e.preventDefault();
        void invokeApprove(props, task.id, lastTurn.id, requestId, "deny").catch(
          props.reportError,
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props, task]);

  const handleStopActive = useCallback(() => {
    if (!task) return;
    const lastTurn = task.turns[task.turns.length - 1];
    if (!lastTurn) return;
    void invokeStopTurn(props, task.id, lastTurn.id, task.state === "wait").catch(props.reportError);
  }, [props, task]);

  const handleSendPrompt = useCallback(
    async (input: PendingSend): Promise<boolean> => {
      cancelDraftSave();

      // If no task exists yet, or task is archived, create a fresh task and auto-submit on mount
      if (!task || task.state === "closed") {
        pendingSendRef.current = input;
        try {
          await props.newTask();
          return true;
        } catch (err) {
          pendingSendRef.current = null;
          props.reportError(err);
          return false;
        }
      }

      const res = asBoolOrVoid(
        await props.send({
          task_id: task.id,
          ...input,
          conflict: null,
        }, input.delivery),
      );
      if (res !== false) {
        cancelDraftSave();
        setDraft("");
        setRefs([]);
        return true;
      }
      return false;
    },
    [cancelDraftSave, props, task],
  );

  const reviseMessage = async (turn: Turn, replacement?: string) => {
    if (!task || live(task) || task.state === "closed") return false;
    const profileId = task.profile_id ?? turn.profile_id;
    const model = task.model ?? turn.model;
    if (replacement !== undefined) {
      const profile = snapshot.profiles.find(item => item.id === profileId);
      const status = accountStatuses[profileId];
      if (!profile || !model || !supportsMode(profile, task.mode) || (isTauri() && status?.state !== "connected")) {
        props.notify("请先选择可用账号和模型");
        return false;
      }
      if (isProfileExhausted(snapshot, profileId, model)) {
        props.notify("当前模型额度已用尽，请先切换模型或账号");
        return false;
      }
      const inputs = status?.models?.find(item => item.id === model)?.input_types;
      if (inputs?.length && !inputs.includes("image") && turn.refs.some(ref => ref.kind !== "note" && /\.(png|webp|jpg|jpeg|gif)$/i.test(ref.kind === "file" ? ref.path : ref.name))) {
        props.notify("当前模型未声明图片输入能力，请重新选择模型");
        return false;
      }
    }
    const action = replacement === undefined ? "撤回消息" : "编辑并重发";
    const count = task.turns.length - task.turns.findIndex(item => item.id === turn.id);
    const warnings = [
      `将移除本轮及之后共 ${count} 轮对话，保留文件改动。`,
      task.queue.length ? `将清空 ${task.queue.length} 条排队消息。` : "",
      draft || refs.length ? "当前草稿将被替换。" : "",
      replacement === undefined ? "原消息和引用将放回输入框。" : `使用 ${model} 重新发送，保留原引用。`,
    ];
    if (!await props.confirm(action, warnings.filter(Boolean).join("\n"), action, true)) return false;
    if (pendingDraftRef.current) {
      cancelDraftSave();
      await props.editTask(task.id, { kind: "draft", text: draft, refs });
    }
    if (!await invokeRollback(props, task.id, turn.id, "conversation", task.turns.at(-1)?.id)) return false;
    if (prevTaskIdRef.current !== task.id) return true;
    expandComposer();
    if (replacement === undefined) return true;
    setDraft(replacement);
    setRefs(turn.refs);
    await props.editTask(task.id, { kind: "draft", text: replacement, refs: turn.refs });
    const sent = await handleSendPrompt({ prompt: replacement, refs: turn.refs, profile_id: profileId,
      model, effort: task.effort, mode: task.mode, dir: task.dir });
    if (!sent) props.notify("消息未发送，已保留编辑后的草稿");
    return true;
  };

  const handleRetryPrompt = useCallback(
    async (original:Turn) => {
      if (!task) return;
      if (task.profile_id !== original.profile_id) {
        props.reportError(operationAccountMismatch);
        return;
      }
      const profile = findProfile(snapshot, original.profile_id);
      if (!profile) {
        props.notify("请先在设置中配置账号");
        return;
      }
      try {
        await handleSendPrompt({
          prompt: original.prompt,
          refs: original.refs,
          profile_id: profile.id,
          model:original.model,
          effort: original.effort,
          mode: task.mode,
          dir: task.dir,
        });
      } catch (err) {
        props.reportError(err);
      }
    },
    [handleSendPrompt, props, snapshot, task],
  );

  if (isNewTask(task)) {
    const profile = findProfile(
      snapshot,
      task ? task.profile_id : newTaskOpts.profile_id,
    );
    const activeModel = task
      ? resolveActiveModel(task, profile)
      : (newTaskOpts.model ?? resolveActiveModel(null, profile));
    const mode: ApprovalMode = task ? task.mode : newTaskOpts.mode;
    const dir: TaskDir = task ? task.dir : newTaskOpts.dir;

    const openWorkspaceMenu = (anchor: HTMLElement) => {
      const entries: MenuEntry[] = [
        { heading: true, label: "工作区" },
        ...snapshot.workspaces.map((ws) => ({
          label: ws.name,
          hint: `${ws.tasks.length} 个会话 · ${ws.path}`,
          checked: ws.id === workspace?.id,
          run: () => props.switchWorkspace(ws.id),
        })),
        {
          label: "打开文件夹…",
          icon: <Icon name="plus" />,
          run: async () => {
            await props.pickWorkspace();
          },
        },
      ];
      props.menu(anchor, entries);
    };

    const openDirMenu = (anchor: HTMLElement) => {
      const entries: MenuEntry[] = [
        { heading: true, label: "工作目录" },
        {
          label: "独立工作树",
          hint: "隔离分支，适合并行任务",
          checked: dir === "tree",
          run: async () => {
            if (task) {
              await props.editTask(task.id, {
                kind: "options",
                profile_id: task.profile_id,
                model: task.model,
                effort: task.effort,
                mode,
                dir: "tree",
              });
            } else {
              setNewTaskOpts((prev) => ({ ...prev, dir: "tree" }));
              await props.updatePreferences({ worktree: true });
            }
          },
        },
        {
          label: "当前目录",
          hint: workspace?.path ?? "",
          checked: dir === "current",
          run: async () => {
            if (task) {
              await props.editTask(task.id, {
                kind: "options",
                profile_id: task.profile_id,
                model: task.model,
                effort: task.effort,
                mode,
                dir: "current",
              });
            } else {
              setNewTaskOpts((prev) => ({ ...prev, dir: "current" }));
              await props.updatePreferences({ worktree: false });
            }
          },
        },
      ];
      props.menu(anchor, entries);
    };

    return (
      <section className="view show" id="v-new">
        <div className="newpage">
          <div className="nmark">
            <Loader kind="thinking" size={78} />
          </div>
          <h1>写下第一行。</h1>
          {/* Project + Directory only; Model + Approval live cleanly in Composer bar */}
          <div className="nopts">
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={(e) => openWorkspaceMenu(e.currentTarget)}
            >
              <Icon name="folder" />
              <span>{workspace?.name ?? "选择项目"}</span>
              <Icon name="down" className="wb-nopts-dd" />
            </TButton>
            <TButton
              type="button"
              variant="secondary" size="compact"
              disabled={task?.branch.startsWith("sonnet/task-") && task.dir === "tree"}
              onClick={(e) => openDirMenu(e.currentTarget)}
            >
              <Icon name="layers" />
              <span>{dir === "tree" ? "新建工作树" : "当前目录"}</span>
              <Icon name="down" className="wb-nopts-dd" />
            </TButton>
            {task && <BranchPicker key={task.id} wb={props} task={task} />}
          </div>
          <Composer
            wb={props}
            task={task}
            big
            draft={draft}
            refs={refs}
            onDraftChange={handleDraftChange}
            onRefsChange={handleRefsChange}
            textareaRef={taRef}
            onSendPrompt={handleSendPrompt}
            selectedProfileId={task ? task.profile_id : newTaskOpts.profile_id}
            selectedModel={activeModel}
            selectedEffort={task ? task.effort : newTaskOpts.effort}
            selectedMode={mode}
            selectedDir={dir}
            onOptionsChange={(opts) => {
              if (!task) {
                setNewTaskOpts((prev) => ({
                  ...prev,
                  profile_id: opts.profile_id,
                  model: opts.model,
                  effort: opts.effort,
                  mode: opts.mode,
                }));
              }
            }}
          />
          {/* 新会话页上方已有项目 / 工作树选择，不显示 meta 行 */}
          <div className="starts">
            {STARTER_PROMPTS.map((text, index) => {
              const iconName = (["tree", "check", "spark", "review"] as const)[index % 4];
              return (
                <button
                  key={text}
                  type="button"
                  onClick={() => {
                    handleDraftChange(text);
                    taRef.current?.focus();
                  }}
                >
                  <Icon name={iconName} size={14} />
                  <span className="starts-label">{text}</span>
                </button>
              );
            })}
            {workspace && workspace.notes.length > 0 && (
              <button
                type="button"
                className="starts-note"
                onClick={() => {
                  const firstNote = workspace.notes[0];
                  handleRefsChange([{ kind: "note", id: firstNote.id }]);
                  handleDraftChange(`参考笔记「${firstNote.title}」：`);
                  taRef.current?.focus();
                }}
              >
                <Icon name="note" size={14} />
                <span className="starts-label">
                  从笔记「{workspace.notes[0].title}」开始
                </span>
                <span className="starts-hint">引用笔记</span>
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  const activeTask: Task = task!;
  const activeProfile = findProfile(snapshot, activeTask.profile_id);
  const quotaExhausted = isProfileExhausted(snapshot, activeTask.profile_id, activeTask.model);
  let alternative: { profile: NonNullable<typeof activeProfile>; model: string } | undefined;
  if (quotaExhausted && !live(activeTask) && activeTask.state !== "closed") {
    for (const profile of snapshot.profiles) {
      if (profile.id === activeTask.profile_id) continue;
      const target = accountModelTarget(snapshot, profile, activeTask);
      if (target.model !== undefined) {
        alternative = { profile, model: target.model };
        break;
      }
    }
  }
  const lastTurn = activeTask.turns[activeTask.turns.length - 1];
  const elapsedSeconds = getElapsedSeconds(activeTask, nowMs);
  const errText = lastTurn?.error ?? "";

  // Determine banner (never silently switch accounts)
  let banner: {
    key: string;
    tone: "warn" | "bad" | "mut";
    icon: "shield" | "clock" | "info";
    text: string;
    action?: { label: string; run: () => void };
  } | null = null;

  if (activeTask.state === "closed") {
    banner = {
      key: `closed:${activeTask.id}`,
      tone: "mut",
      icon: "info",
      text: "该会话已归档。在下方发送新指令将自动创建新会话。",
      action: {
        label: "新建会话",
        run: () => void props.newTask().catch(props.reportError),
      },
    };
  } else if (quotaExhausted && activeProfile) {
    banner = {
      key: `quota:${activeProfile.id}`,
      tone: "warn",
      icon: "info",
      text: `${providerNames[activeProfile.provider]} · ${activeProfile.label} 的当前模型额度已用尽。`,
      action: alternative
        ? {
            label: `换到 ${providerNames[alternative.profile.provider]} · ${alternative.profile.label}`,
            run: () => void props.selectTaskModel(activeTask.id, alternative.profile.id, alternative.model),
          }
        : {
            label: "账号与额度",
            run: () => props.navigate("settings", "accounts"),
          },
    };
  } else if (
    errText &&
    /conflict|合并冲突|冲突/i.test(errText)
  ) {
    banner = {
      key: `conflict:${lastTurn?.id ?? activeTask.id}`,
      tone: "warn",
      icon: "shield",
      text: "检测到合并或目录冲突，请在变更栏确认后继续。",
      action: {
        label: "打开变更栏",
        run: () => props.showInspector("changes"),
      },
    };
  } else if (
    errText &&
    /401|unauthoriz|login|登录过期|auth|token.*expir/i.test(errText)
  ) {
    banner = {
      key: `auth:${lastTurn?.id ?? activeTask.id}`,
      tone: "warn",
      icon: "shield",
      text: "当前账号登录可能已过期，请检查账号状态。",
      action: {
        label: "账号与额度",
        run: () => props.navigate("settings", "accounts"),
      },
    };
  } else if (
    errText &&
    /offline|network|enotfound|econnrefused|断网|网络/i.test(errText)
  ) {
    banner = {
      key: `offline:${lastTurn?.id ?? activeTask.id}`,
      tone: "bad",
      icon: "info",
      text: "网络连接异常，请检查网络或代理设置后重试。",
      action: lastTurn
        ? {
            label: "重试",
            run: () => void handleRetryPrompt(lastTurn),
          }
        : undefined,
    };
  } else if (activeTask.state === "failed") {
    banner = {
      key: `failed:${lastTurn?.id ?? activeTask.id}`,
      tone: "bad",
      icon: "shield",
      text: lastTurn?.error
        ? `最近一轮执行失败：${lastTurn.error.split("\n")[0]}`
        : "最近一轮执行失败，请检查错误详情后重试。",
      action: lastTurn
        ? {
            label: "重试",
            run: () => void handleRetryPrompt(lastTurn),
          }
        : undefined,
    };
  } else if (activeTask.state === "paused") {
    banner = {
      key: `paused:${activeTask.id}`,
      tone: "mut",
      icon: "clock",
      text: "会话已暂停，你可以继续发送指令或重新执行上一轮。",
      action: lastTurn
        ? {
            label: "继续重试",
            run: () => void handleRetryPrompt(lastTurn),
          }
        : undefined,
    };
  }

  const showBanner = banner && dismissedBannerKey !== banner.key;
  const codeOpen = codePath !== null;

  return (
    <section
      className={`view show ${codeOpen ? "code" : ""} ${!detailsEffectiveOpen ? "nodet" : ""} ${detailsNarrowOpen && !codeOpen ? "det-open" : ""}`.trim()}
      id="v-work"
      style={{ ["--codew" as string]: `${codeWidth}px` }}
    >
      <div
        className="chat"
        onFocusCapture={(e) => {
          if (keepsComposerOpen(e.target)) setComposerFocused(true);
        }}
        onBlurCapture={(e) => {
          if (keepsComposerOpen(e.target) && !keepsComposerOpen(e.relatedTarget)) {
            setComposerFocused(false);
          }
        }}
      >
        {showBanner && banner && (
          <div className={`banner show ${banner.tone}`} id="banner">
            <Icon name={banner.icon} className="bi" />
            <span className="bt">{banner.text}</span>
            {banner.action && (
              <TButton
                type="button"
                variant="secondary" size="compact"
                onClick={banner.action.run}
              >
                {banner.action.label}
              </TButton>
            )}
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="关闭提示"
              onClick={() => setDismissedBannerKey(banner.key)}
            >
              <Icon name="x" />
            </TButton>
          </div>
        )}

        {activeTask.parent_id&&<div className="rel-strip">
          <TButton variant="ghost" size="compact" onClick={()=>props.openTask(activeTask.parent_id!,"work")}>返回主会话</TButton>
          {lastTurn?.reply&&<TButton variant="ghost" size="compact" onClick={()=>{
            const parent=workspace?.tasks.find(t=>t.id===activeTask.parent_id);
            if(!parent)return props.notify("父会话已移除");
            void quote(props,activeTask,"子会话 · "+activeTask.title,
              [lastTurn.id,lastTurn.prompt,lastTurn.reply,lastTurn.changed_files.map(f=>f.path).join("\n")].join("\n"),parent).catch(props.reportError);
          }}>将结论带回主会话</TButton>}
        </div>}
        <div className="wb-thread-wrap">
          <div
            className="thread"
            id="w-thread"
            ref={threadRef}
            role="region"
            aria-label="会话消息"
            tabIndex={0}
            onScroll={handleThreadScroll}
          >
            {activeTask.has_earlier && (loadingEarlier ? (
              <div className="wb-skel-group" aria-label="正在加载更早的消息">
                <span className="wb-skel wb-skel-user" />
                <span className="wb-skel" />
                <span className="wb-skel wb-skel-short" />
              </div>
            ) : (
              <TButton variant="ghost" size="compact" className="wb-earlier" onClick={() => {
                setLoadingEarlier(true);
                void (props.loadEarlier?.(activeTask.id) ?? Promise.resolve())
                  .catch(props.reportError)
                  .finally(() => setLoadingEarlier(false));
              }}>加载更早的消息</TButton>
            ))}
            {shouldVirtualize ? (
              <div
                className="wb-vlist"
                ref={virtualListRef}
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const turn = turns[row.index];
                  return (
                    <div
                      key={turn.id}
                      data-index={row.index}
                      ref={virtualizer.measureElement}
                      className="wb-vitem"
                      style={{ transform: `translateY(${row.start}px)` }}
                    >
                      <TurnItem
                        wb={props}
                        task={activeTask}
                        turn={turn}
                        index={row.index}
                        isLast={row.index === turns.length - 1}
                        elapsedSeconds={elapsedSeconds}
                        onRevise={reviseMessage}
                        onRetry={() => void handleRetryPrompt(turn)}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                {turns.map((turn, idx) => (
                  <TurnItem
                    key={turn.id}
                    wb={props}
                    task={activeTask}
                    turn={turn}
                    index={idx}
                    isLast={idx === turns.length - 1}
                    elapsedSeconds={elapsedSeconds}
                    onRevise={reviseMessage}
                    onRetry={() => void handleRetryPrompt(turn)}
                  />
                ))}
                {workspace && (() => {
                  const kids = workspace.tasks.filter(
                    (item) => item.parent_id === activeTask.id,
                  );
                  // 锚在某一轮上的子代理在那一轮里显示委派卡片，这里只放其余的
                  const turnIds = new Set(turns.map((t) => t.id));
                  const loose = kids.filter(
                    (child) =>
                      child.kind === "subagent" &&
                      !(child.parent_turn_id && turnIds.has(child.parent_turn_id)),
                  );
                  const sides = kids.filter((child) => child.kind === "side");
                  if (loose.length === 0 && sides.length === 0) return null;
                  return (
                    <>
                      {loose.length > 0 && (
                        <div className="wb-deleg-group">
                          {loose.map((child) => (
                            <DelegationCard key={child.id} wb={props} child={child} />
                          ))}
                        </div>
                      )}
                      {sides.length > 0 && (
                        <div className="rel-strip">
                          <div className="rel-head">
                            <Icon name="comment" />
                            <span>旁聊 · {sides.length} 个</span>
                          </div>
                          <div className="rel-list">
                            {sides.map((child) => (
                              <button
                                key={child.id}
                                type="button"
                                className="rel-item"
                                onClick={(event) =>
                                  event.ctrlKey || event.metaKey
                                    ? props.openTask(child.id, "work")
                                    : props.showInspector(threadTab(child.id))
                                }
                              >
                                <Loader
                                  kind={stepAnimKind(
                                    child.state,
                                    child.title,
                                    child.turns[child.turns.length - 1],
                                  )}
                                  size={14}
                                />
                                <span className="ckind sidetag">旁聊</span>
                                <b>{childTitle(child)}</b>
                                <span className="rel-meta">
                                  {child.model || "默认模型"}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
                <div className="wb-turn-spacer" />
              </>
            )}
          </div>

          <ThreadRail
            turns={turns}
            threadRef={threadRef}
            virtualizer={shouldVirtualize ? virtualizer : null}
            onJump={readHistory}
          />

          {showJump && !compCollapsed && (
            <div className="wb-jump-wrap">
              <button
                type="button"
                className="jump"
                data-composer-focus
                onClick={returnToLatest}
              >
                <Icon name="arrowdown" />
                <span>回到最新</span>
              </button>
            </div>
          )}
        </div>

        <div
          id="w-comp"
          className={compCollapsed ? "collapsed" : undefined}
        >
          <div data-composer-focus>
            <ChildApprovals wb={props} parent={activeTask} />
            <SubagentActivity wb={props} parent={activeTask} />
            {live(activeTask) && <RunStrip task={activeTask} />}
            {activeTask.kind === "subagent" ? (
              // 子代理由 Agent 驱动，主区完整视图同样只读（T3 ProviderSubagentBar）
              <SubagentReadOnlyBar wb={props} child={activeTask} />
            ) : (
              <Composer
                wb={props}
                task={activeTask}
                draft={draft}
                refs={refs}
                onDraftChange={handleDraftChange}
                onRefsChange={handleRefsChange}
                textareaRef={taRef}
                onSendPrompt={handleSendPrompt}
                onStop={live(activeTask) ? handleStopActive : undefined}
              />
            )}
            {props.composerMeta}
          </div>
          <div className="comp-mini" id="comp-mini">
            <button
              type="button"
              className="cm-txt"
              aria-label="展开输入框"
              onClick={expandComposer}
            >
              {draft || "继续提问…"}
            </button>
            <button
              type="button"
              className="cm-btn"
              onClick={returnToLatest}
            >
              回到最新 <Icon name="arrowdown" size={12} />
            </button>
          </div>
        </div>
      </div>

      <div className="rightcol" id="rc-code">
        {codePath !== null && (
          <CodeSplit
            wb={props}
            task={activeTask}
            path={codePath}
            line={props.codeLine}
            width={codeWidth}
            onWidthChange={setCodeWidth}
          />
        )}
      </div>

      {!codeOpen && workspace && (
        <div id="w-det">
          <DetailsCard
            wb={props}
            task={activeTask}
            workspace={workspace}
            visible={detailsMode}
            nowMs={nowMs}
            onClose={onCloseDetails}
          />
        </div>
      )}
    </section>
  );
}

import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { quote } from "../../ipc/excerpts";
import { BranchPicker } from "./BranchPicker";
import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Icon, Loader, stepAnimKind } from "../../components/visual";
import {
  desktop,
  type Commit,
  type FileChange,
  type GitBranchRef,
  type Task,
} from "../../ipc";
import { live, stateNames, type MenuEntry } from "../context";
import {
  PANEL_SURFACES,
  isThreadTab,
  surfaceMeta,
  threadIdOf,
  threadTab,
  type PanelSurface,
  type PanelTab,
} from "../../state/rightPanel";
import { childTitle, pendingApproval } from "./ChildCards";
import { SideThreadPane } from "./SideThreadPane";
import { SubagentPanelList } from "./SubagentViews";
import { TabList } from "../../components/ui/TabList";
import { PrPanel } from "./PrPanel";
import type { WorkbenchProps } from "./types";
import {
  asBoolOrVoid,
  basename,
  diffTotals,
  dirname,
  formatDisplayTime,
  generateCommitMessage,
  openRollbackMenu,
  parseDiffLines,
} from "./utils";
import { durationMs } from "../../styles/tokens";
import "./workbench.css";

/** 面板内的分组标题：正文字号加粗，不显示计数（Qoder 任务监控） */
function PanelSection(props: { title: string; children: ReactNode }) {
  return (
    <section className="psec">
      <h3 className="psec-h">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** 旁聊标签：关联会话列表（子代理列表见 SubagentPanelList）；点击在右栏以标签打开对话，Ctrl / 中键点击在主区打开 */
function ChildSessionList(props: {
  wb: WorkbenchProps;
  items: Task[];
  empty: string;
  onCreate?: () => void;
  createLabel?: string;
}) {
  const { wb, items, empty, onCreate, createLabel } = props;
  return (
    <div className="list">
      {items.length === 0 ? (
        <div className="blank">{empty}</div>
      ) : (
        items.map((child) => (
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            key={child.id}
            className="wb-li-btn"
            data-child-id={child.id}
            onClick={(event) =>
              event.ctrlKey || event.metaKey
                ? wb.openTask(child.id, "work")
                : wb.showInspector(threadTab(child.id))
            }
            onAuxClick={(event) => {
              if (event.button === 1) wb.openTask(child.id, "work");
            }}
          >
            <span className="vg">
              {live(child) ? (
                <Loader kind={stepAnimKind(child.state, child.title, child.turns[child.turns.length - 1])} size={14} />
              ) : (
                <Icon name={child.kind === "side" ? "comment" : "rel"} />
              )}
            </span>
            <div className="wb-li-body">
              <div className="t1">{childTitle(child)}</div>
              <div className="t2">
                {stateNames[child.state]} · {formatDisplayTime(child.updated_at)}
              </div>
            </div>
            {pendingApproval(child) && (
              <span className="ptab-badge" role="status" aria-label="待审批" data-tip="待审批" />
            )}
          </TButton>
        ))
      )}
      {onCreate && (
        <TButton type="button" variant="ghost" size="compact" className="psec-new" onClick={onCreate}>
          <Icon name="plus" />
          <span>{createLabel}</span>
        </TButton>
      )}
    </div>
  );
}

interface PeekState {
  file: FileChange;
  lines: string[];
  x: number;
  y: number;
}

export function Inspector(props: WorkbenchProps) {
  const { task, inspector } = props;
  const [commitMsg, setCommitMsg] = useState(task?.commit_draft ?? "");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => {
    const set = new Set<string>();
    for (const f of task?.files ?? []) {
      if (f.selected) set.add(f.path);
    }
    return set;
  });
  const [selectedCommit, setSelectedCommit] = useState<Commit | null>(null);
  const [peek, setPeek] = useState<PeekState | null>(null);
  const [committing, setCommitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [gitBusy, setGitBusy] = useState<"fetch" | "pull" | "push" | "branch" | "restore" | null>(null);
  const [branchRefs, setBranchRefs] = useState<GitBranchRef[]>([]);

  const peekTokenRef = useRef(0);
  const commitDraftTimerRef = useRef<number | null>(null);
  const pendingDraftRef = useRef<{ taskId: string; message: string } | null>(null);
  const editTaskRef = useRef(props.editTask);
  editTaskRef.current = props.editTask;

  const flushCommitDraft = useCallback(() => {
    if (commitDraftTimerRef.current !== null) {
      window.clearTimeout(commitDraftTimerRef.current);
      commitDraftTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    if (!pending) return;
    pendingDraftRef.current = null;
    void editTaskRef
      .current(pending.taskId, { kind: "commit_draft", message: pending.message })
      .catch(() => undefined);
  }, []);

  const cancelCommitDraft = useCallback(() => {
    if (commitDraftTimerRef.current !== null) {
      window.clearTimeout(commitDraftTimerRef.current);
      commitDraftTimerRef.current = null;
    }
    pendingDraftRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      flushCommitDraft();
      peekTokenRef.current += 1;
    };
  }, [flushCommitDraft]);

  // Sync local commit draft & selection when task changes (flush pending draft first)
  useEffect(() => {
    flushCommitDraft();
    setCommitMsg(task?.commit_draft ?? "");
    const set = new Set<string>();
    for (const f of task?.files ?? []) {
      if (f.selected) set.add(f.path);
    }
    setSelectedPaths(set);
    setSelectedCommit(null);
    setBranchRefs([]);
    peekTokenRef.current += 1;
    setPeek(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);

  const loadGitRefs = useCallback(async (taskId: string) => {
    if (!isTauri()) return [];
    try {
      const refs = await desktop.gitRefs(taskId);
      setBranchRefs(refs);
      return refs;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    if (!inspector || !task?.id || !isTauri()) return;
    void loadGitRefs(task.id);
  }, [inspector, task?.id, task?.branch, loadGitRefs]);

  // Keep selectedPaths synced with added/removed files
  useEffect(() => {
    if (!task) return;
    setSelectedPaths((prev) => {
      const valid = new Set(task.files.map((f) => f.path));
      const next = new Set<string>();
      for (const p of prev) {
        if (valid.has(p)) next.add(p);
      }
      if (next.size === 0 && task.files.length > 0 && prev.size === 0) {
        for (const f of task.files) {
          if (f.selected) next.add(f.path);
        }
      }
      return next;
    });
  }, [task?.files]);

  // 面板获得焦点时：启动器里按单键打开对应标签；Ctrl+W 关闭当前标签（T3 Code）。
  const panelRef = useRef<HTMLElement | null>(null);
  const focusPanel = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const target =
      panel.querySelector<HTMLButtonElement>(".ptab.act [role=tab]") ??
      panel.querySelector<HTMLButtonElement>(".plaunch-i:enabled");
    target?.focus({ preventScroll: true });
  }, []);
  // 用户主动打开（按钮 / Ctrl Alt B / 「+」）时把焦点移进面板；启动时恢复上次状态不抢输入框焦点
  const { panelFocusToken = 0 } = props;
  useEffect(() => {
    if (panelFocusToken > 0) focusPanel();
  }, [panelFocusToken, focusPanel]);
  // 焦点已在面板里时切换标签，焦点跟到新的标签上（Ctrl W / 单键可连续使用）
  useEffect(() => {
    if (panelRef.current?.contains(document.activeElement)) focusPanel();
  }, [inspector, focusPanel]);

  if (!inspector || !task) {
    return <aside className="insp" id="insp" />;
  }

  const activeTask: Task = task;
  const lastTurn = activeTask.turns[activeTask.turns.length - 1];
  const isRunning = live(activeTask);
  const files = activeTask.files;
  const totals = diffTotals(files);
  const allSelected = files.length > 0 && selectedPaths.size === files.length;

  const scheduleCommitDraft = (val: string) => {
    setCommitMsg(val);
    pendingDraftRef.current = { taskId: activeTask.id, message: val };
    if (commitDraftTimerRef.current !== null) {
      window.clearTimeout(commitDraftTimerRef.current);
    }
    commitDraftTimerRef.current = window.setTimeout(() => {
      commitDraftTimerRef.current = null;
      const pending = pendingDraftRef.current;
      if (!pending) return;
      pendingDraftRef.current = null;
      void editTaskRef
        .current(pending.taskId, {
          kind: "commit_draft",
          message: pending.message,
        })
        .catch(() => undefined);
    }, durationMs.draftSave);
  };

  const handleGenerateMessage = () => {
    const chosen = files.filter((f) => selectedPaths.has(f.path));
    const msg = generateCommitMessage(chosen.length > 0 ? chosen : files);
    if (!msg) {
      props.notify("没有可用于生成提交信息的文件");
      return;
    }
    scheduleCommitDraft(msg);
  };

  const handleCommit = async () => {
    if (committing || isRunning) return;
    const paths = files
      .filter((f) => selectedPaths.has(f.path))
      .map((f) => f.path);
    if (paths.length === 0) {
      props.notify("请先勾选要提交的文件");
      return;
    }
    const msg = commitMsg.trim();
    if (!msg) {
      props.notify("请先填写提交信息");
      return;
    }
    if (!props.onCommit) {
      props.notify("当前环境尚未接入提交命令");
      return;
    }
    setCommitting(true);
    try {
      const ok = asBoolOrVoid(await props.onCommit(activeTask.id, msg, paths));
      if (ok === true) {
        cancelCommitDraft();
        setCommitMsg("");
        void editTaskRef
          .current(activeTask.id, { kind: "commit_draft", message: "" })
          .catch(() => undefined);
        props.notify(`已提交 ${paths.length} 个文件`);
      }
    } catch (err) {
      props.reportError(err);
    } finally {
      setCommitting(false);
    }
  };

  const handleMerge = async () => {
    if (files.length > 0) {
      const ok = await props.confirm(
        "仍有未提交变更",
        "合并到 main 前请先提交全部文件。是否继续检查？",
        "去提交",
      );
      if (ok) props.showInspector("changes");
      return;
    }
    if (!props.onMerge) {
      props.notify("当前环境尚未接入合并命令");
      return;
    }
    try {
      // Single confirmation owner: App.handleMerge prepares preview and confirms once.
      const ok = asBoolOrVoid(await props.onMerge(activeTask.id));
      if (ok === true) {
        props.notify("已合并到 main");
      }
    } catch (err) {
      props.reportError(err);
    }
  };

  const handleDiscard = async () => {
    if (!props.onDiscard) {
      props.notify("当前环境尚未接入丢弃工作树命令");
      return;
    }
    try {
      const ok = asBoolOrVoid(await props.onDiscard(activeTask.id));
      if (ok === true) {
        props.notify(
          `已丢弃工作树 ${activeTask.branch}`,
          props.onUndoDiscard
            ? async () => {
                const undone = asBoolOrVoid(
                  await props.onUndoDiscard?.(activeTask.id),
                );
                if (undone !== false) {
                  await props.refreshTask(activeTask.id);
                }
              }
            : undefined,
        );
      }
    } catch (err) {
      props.reportError(err);
    }
  };

  const handleRefreshGit = async () => {
    if (!props.onRefreshGit || refreshing) return;
    setRefreshing(true);
    try {
      await props.onRefreshGit(activeTask.id);
      await loadGitRefs(activeTask.id);
    } catch (err) {
      props.reportError(err);
    } finally {
      setRefreshing(false);
    }
  };

  const currentRef = branchRefs.find((r) => r.current) ?? null;

  const handleGitFetch = async () => {
    if (!isTauri() || gitBusy) return;
    setGitBusy("fetch");
    try {
      const msg = await desktop.gitFetch(activeTask.id);
      await loadGitRefs(activeTask.id);
      props.notify(msg?.trim() ? `Fetch 完成：${msg.trim().slice(0, 60)}` : "已完成 Fetch");
    } catch (err) {
      props.reportError(err);
    } finally {
      setGitBusy(null);
    }
  };

  const handleGitPull = async () => {
    if (!isTauri() || gitBusy || isRunning) return;
    setGitBusy("pull");
    try {
      const msg = await desktop.gitPull(activeTask.id);
      await props.refreshTask(activeTask.id);
      await loadGitRefs(activeTask.id);
      props.notify(msg?.trim() ? `Pull 完成：${msg.trim().slice(0, 60)}` : "已完成 Pull");
    } catch (err) {
      props.reportError(err);
    } finally {
      setGitBusy(null);
    }
  };

  const handleGitPush = async () => {
    if (!isTauri() || gitBusy) return;
    const setUpstream = currentRef ? !currentRef.upstream : true;
    setGitBusy("push");
    try {
      const msg = await desktop.gitPush(activeTask.id, setUpstream);
      await loadGitRefs(activeTask.id);
      props.notify(msg?.trim() ? `Push 完成：${msg.trim().slice(0, 60)}` : "已推送到远端");
    } catch (err) {
      props.reportError(err);
    } finally {
      setGitBusy(null);
    }
  };

  const handleRestoreWorktree = async () => {
    if (!isTauri() || gitBusy || isRunning) return;
    const ok = await props.confirm(
      "恢复独立工作树",
      `将重新关联或恢复分支「${activeTask.branch || "当前会话"}」对应的工作树目录。是否继续？`,
      "恢复工作树",
    );
    if (!ok) return;
    setGitBusy("restore");
    try {
      const path = await desktop.gitRestoreWorktree(activeTask.id);
      await props.refreshTask(activeTask.id);
      await loadGitRefs(activeTask.id);
      props.notify(`已恢复工作树：${path}`);
    } catch (err) {
      props.reportError(err);
    } finally {
      setGitBusy(null);
    }
  };

  const openMoreMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "审阅全部变更",
        icon: <Icon name="review" />,
        disabled: files.length === 0,
        run: () => props.showReview(),
      },
      {
        label: "从转折点回滚",
        icon: <Icon name="volta" />,
        run: () => props.showInspector("checkpoints"),
      },
      {
        label: "查看提交历史",
        icon: <Icon name="commit" />,
        run: () => props.showInspector("history"),
      },
    ];
    if (props.onRefreshGit) {
      entries.push({
        label: "刷新 Git 状态",
        icon: <Icon name="retry" />,
        run: handleRefreshGit,
      });
    }
    if (activeTask.dir === "tree" && activeTask.state !== "closed") {
      entries.push(
        {
          label: "恢复工作树",
          icon: <Icon name="undo" />,
          disabled: isRunning || Boolean(gitBusy),
          run: () => handleRestoreWorktree(),
        },
        {
          label: "合并到 main",
          icon: <Icon name="branch" />,
          run: () => handleMerge(),
        },
        {
          label: "丢弃工作树",
          icon: <Icon name="trash" />,
          danger: true,
          run: () => handleDiscard(),
        },
      );
    }
    props.menu(anchor, entries);
  };

  const toggleAll = () => {
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(files.map((f) => f.path)));
    }
  };

  const toggleFile = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // 悬停 diff 预览（vibedesign 025「预览」档）：首次停留 900ms 才打开，避免指针划过文件列表时闪烁；
  // 预览开着或刚关（400ms 内）时移到相邻文件立即原地切换。
  const peekTimerRef = useRef<number | undefined>(undefined);
  const peekWarmUntilRef = useRef(0);
  const handleRowEnter = (e: MouseEvent<HTMLDivElement>, file: FileChange) => {
    const token = ++peekTokenRef.current;
    const target = e.currentTarget;
    window.clearTimeout(peekTimerRef.current);
    const warm = peek !== null || performance.now() < peekWarmUntilRef.current;
    peekTimerRef.current = window.setTimeout(
      () => void openPeek(token, target, file),
      warm ? 0 : durationMs.previewHover,
    );
  };

  const openPeek = async (token: number, target: HTMLElement, file: FileChange) => {
    if (token !== peekTokenRef.current || !target.isConnected) return;
    const rect = target.getBoundingClientRect();
    const x = Math.max(12, Math.min(window.innerWidth - 436, rect.left - 432));
    const y = Math.max(12, Math.min(window.innerHeight - 280, rect.top));
    let lines = file.hunks;
    if (lines.length === 0 && props.onDiff) {
      try {
        lines = await props.onDiff(activeTask.id, file.path);
      } catch {
        lines = [];
      }
    }
    if (token !== peekTokenRef.current) return;
    setPeek({ file, lines, x, y });
  };

  const handleRowLeave = () => {
    peekTokenRef.current += 1;
    window.clearTimeout(peekTimerRef.current);
    if (peek) peekWarmUntilRef.current = performance.now() + durationMs.previewGrace;
    setPeek(null);
  };

  const checkpoints = activeTask.turns
    .map((turn, index) => ({ turn, index }))
    .reverse();

  const commits = activeTask.log;

  // 最近一轮提出的计划（只读展示，执行入口仍在对话里）
  const latestPlan = (() => {
    for (let i = activeTask.turns.length - 1; i >= 0; i -= 1) {
      const plan = activeTask.turns[i].proposed_plan;
      if (plan && plan.trim()) return { index: i, text: plan.trim() };
    }
    return null;
  })();

  const peekParsed = peek ? parseDiffLines(peek.lines).slice(0, 12) : [];

  // 子代理 / 旁聊：同一个根会话下的子会话（当前会话本身除外）
  const rootId = activeTask.parent_id ?? activeTask.id;
  const relatedChildren = (props.workspace?.tasks ?? []).filter(
    (t) => t.parent_id === rootId && t.id !== activeTask.id,
  );
  const canCreateSide =
    Boolean(props.createChildTask) &&
    !activeTask.parent_id &&
    activeTask.turns.length > 0;
  // 子会话标签：只显示属于当前根会话、且不是主区正在看的那个
  const threadChild = (tab: PanelTab) => {
    const id = threadIdOf(tab);
    return id ? relatedChildren.find((t) => t.id === id) ?? null : null;
  };
  const visibleTabs = props.panelTabs.filter((tab) => !isThreadTab(tab) || threadChild(tab));
  // 启动器里没有内容的项置灰
  const available: Record<PanelSurface, boolean> = {
    changes: files.length > 0 || Boolean(activeTask.branch) || commits.length > 0,
    plan: Boolean(latestPlan) || activeTask.queue.length > 0,
    activity: activeTask.turns.length > 0 || commits.length > 0,
    terminal: Boolean(props.terminalSlot),
    subagents: relatedChildren.some((t) => t.kind === "subagent"),
    side: canCreateSide || relatedChildren.some((t) => t.kind === "side"),
  };

  const handlePanelKey = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true'], .term")) return;
    if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "w") {
      if (inspector && inspector !== "launcher") {
        e.preventDefault();
        props.closePanelTab(inspector);
      }
      return;
    }
    if (inspector !== "launcher" || e.ctrlKey || e.altKey || e.metaKey) return;
    const meta = PANEL_SURFACES.find((m) => m.key === e.key.toUpperCase());
    if (meta && available[meta.id]) {
      e.preventDefault();
      props.showInspector(meta.id);
    }
  };

  const surfaces: Record<PanelSurface, ReactNode> = {
    changes: (
      <>
              <>
                <div className="ibr">
                  <BranchPicker key={activeTask.id} task={activeTask} wb={props} disabled={Boolean(gitBusy)} />
                  <span className="sp" />
                  {isTauri() && (
                    <span className="wb-ibr-sync">
                      <TButton
                        type="button"
                        variant="ghost" size="icon-compact"
                        disabled={Boolean(gitBusy)}
                        aria-label="Fetch"
                        data-tip="Fetch 远端更新"
                        onClick={() => void handleGitFetch()}
                      >
                        {gitBusy === "fetch" ? <Loader kind="reading" size={12} /> : <Icon name="retry" size={13} />}
                      </TButton>
                      <TButton
                        type="button"
                        variant="ghost" size="icon-compact" className="wb-sync-btn"
                        disabled={Boolean(gitBusy) || isRunning}
                        aria-label="Pull"
                        data-tip={currentRef?.behind ? `Pull (${currentRef.behind} 个待拉取)` : "Pull 拉取"}
                        onClick={() => void handleGitPull()}
                      >
                        {gitBusy === "pull" ? <Loader kind="reading" size={12} /> : <Icon name="download" size={13} />}
                        {currentRef && currentRef.behind > 0 && (
                          <em className="wb-sync-cnt">{currentRef.behind}</em>
                        )}
                      </TButton>
                      <TButton
                        type="button"
                        variant="ghost" size="icon-compact" className="wb-sync-btn"
                        disabled={Boolean(gitBusy)}
                        aria-label="Push"
                        data-tip={currentRef?.ahead ? `Push (${currentRef.ahead} 个待推送)` : "Push 推送"}
                        onClick={() => void handleGitPush()}
                      >
                        {gitBusy === "push" ? <Loader kind="reading" size={12} /> : <Icon name="upload" size={13} />}
                        {currentRef && currentRef.ahead > 0 && (
                          <em className="wb-sync-cnt">{currentRef.ahead}</em>
                        )}
                      </TButton>
                    </span>
                  )}
                  <TButton
                    type="button"
                    variant="ghost" size="icon-compact"
                    aria-label="变更选项"
                    data-tip="变更选项"
                    onClick={(e) => openMoreMenu(e.currentTarget)}
                  >
                    <Icon name="more" />
                  </TButton>
                </div>

                {files.length === 0 ? (
                  <div className="blank">
                    <div>{isRunning ? "任务结束后可提交变更" : "没有未提交的变更"}</div>
                    {activeTask.dir === "tree" &&
                      !isRunning &&
                      activeTask.state !== "closed" && (
                        <div className="inline-acts wb-insp-empty-acts">
                          <TButton
                            type="button"
                            variant="secondary" size="compact"
                            onClick={() => void handleMerge()}
                          >
                            合并到 main
                          </TButton>
                          <TButton
                            type="button"
                            variant="destructive" size="compact"
                            onClick={() => void handleDiscard()}
                          >
                            丢弃工作树
                          </TButton>
                        </div>
                      )}
                  </div>
                ) : (
                  <>
                    {/* 只在运行中提示；构建 / 测试没有真实结果时不显示占位 */}
                    {isRunning && (
                      <div className="checks">
                        <Loader
                          kind={stepAnimKind(
                            activeTask.state,
                            activeTask.title,
                            lastTurn,
                          )}
                          size={15}
                        />
                        <span>任务运行中，结束后再提交</span>
                      </div>
                    )}

                    <div className="commit">
                      <div className="field">
                        <TInput
                          placeholder="提交信息"
                          aria-label="提交信息"
                          value={commitMsg}
                          onChange={(e) => scheduleCommitDraft(e.target.value)}
                          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                              e.preventDefault();
                              void handleCommit();
                            }
                          }}
                        />
                        <TButton
                          type="button"
                          variant="ghost" size="icon-compact"
                          aria-label="生成提交信息"
                          data-tip="生成提交信息"
                          onClick={handleGenerateMessage}
                        >
                          <Icon name="spark" />
                        </TButton>
                      </div>
                    </div>

                    <div className="crow2">
                      <TButton
                        type="button"
                        variant="ghost" size="compact"
                        onClick={(e) => {
                          const entries: MenuEntry[] = [
                            {
                              label: "生成提交信息",
                              icon: <Icon name="spark" />,
                              run: handleGenerateMessage,
                            },
                            {
                              label: "提交所选文件",
                              hint: "Ctrl Enter",
                              run: handleCommit,
                            },
                          ];
                          if (
                            activeTask.dir === "tree" &&
                            activeTask.state !== "closed"
                          ) {
                            entries.push(
                              {
                                label: "合并到 main",
                                icon: <Icon name="branch" />,
                                run: handleMerge,
                              },
                              {
                                label: "丢弃工作树",
                                icon: <Icon name="trash" />,
                                danger: true,
                                run: handleDiscard,
                              },
                            );
                          }
                          props.menu(e.currentTarget, entries);
                        }}
                      >
                        <span>更多</span>
                        <Icon name="down" className="wb-nopts-dd" />
                      </TButton>
                      <TButton
                        type="button"
                        variant="primary" size="compact"
                        disabled={isRunning || committing}
                        onClick={() => void handleCommit()}
                      >
                        {committing && <Loader kind="coding" size={13} />}
                        <span>
                          提交{" "}
                          {allSelected || selectedPaths.size === 0
                            ? ""
                            : `${selectedPaths.size} 个文件 `}
                        </span>
                        <kbd className="wb-key-hint">Ctrl Enter</kbd>
                      </TButton>
                    </div>

                    <div className="fhead">
                      <TButton variant="ghost" size="compact" data-layout="sonnet"
                        type="button"
                        className={`cb ${allSelected ? "on" : ""}`.trim()}
                        aria-label="全选文件"
                        onClick={toggleAll}
                      />
                      <span>
                        {files.length} 个文件 ·{" "}
                        <span className="wb-add">+{totals.plus}</span>{" "}
                        <span className="wb-del">−{totals.minus}</span>
                      </span>
                      <span className="sp" />
                      <TButton
                        type="button"
                        variant="ghost" size="icon-compact"
                        aria-label="审阅全部变更"
                        data-tip="审阅全部变更"
                        onClick={() => props.showReview()}
                      >
                        <Icon name="review" />
                      </TButton>
                    </div>

                    <div>
                      {files.map((file) => {
                        const checked = selectedPaths.has(file.path);
                        return (
                          <div
                            className="frow"
                            key={file.path}
                            onPointerEnter={(e) => {
                              if (e.pointerType === "mouse") handleRowEnter(e, file);
                            }}
                            onPointerLeave={handleRowLeave}
                          >
                            <TButton variant="ghost" size="compact" data-layout="sonnet"
                              type="button"
                              className={`cb ${checked ? "on" : ""}`.trim()}
                              aria-label={`选择 ${file.path}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFile(file.path);
                              }}
                            />
                            <TButton variant="ghost" size="compact" data-layout="sonnet"
                              type="button"
                              className="wb-frow-btn fn"
                              onClick={() => props.showReview(file.path)}
                            >
                              {basename(file.path)}
                            </TButton>
                            <small>{dirname(file.path)}</small>
                            <span className="dl wb-dl-always">
                              <span className="wb-add">+{file.plus}</span>{" "}
                              <span className="wb-del">−{file.minus}</span>
                            </span>
                            <TButton variant="ghost" size="icon-compact" aria-label="引用变更" onClick={async()=>{
                              try{
                                const diff=await props.onDiff?.(activeTask.id,file.path)??file.hunks;
                                await quote(props,activeTask,"Diff · "+file.path,diff.join("\n"));
                              }catch(error){props.reportError(error)}
                            }}><Icon name="clip"/></TButton>
                            <em className={file.kind}>{file.kind}</em>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
        <PanelSection title="Pull Request">
          <PrPanel wb={props} task={activeTask} />
        </PanelSection>
      </>
    ),
    plan: (
      <PanelSection title="计划与待办">
          <div className="list">
            {!latestPlan && activeTask.queue.length === 0 ? (
              <div className="blank">暂无计划或排队消息</div>
            ) : (
              <>
                {latestPlan && (
                  <div className="li wb-plan-li">
                    <span className="vg">
                      <Icon name="note" />
                    </span>
                    <div className="wb-li-body">
                      <div className="t1">计划 · 第 {latestPlan.index + 1} 轮</div>
                      <div className="t2 wb-li-sub wb-plan-text">{latestPlan.text}</div>
                    </div>
                  </div>
                )}
                {activeTask.queue.map((item, i) => (
                  <div className="li" key={item.id}>
                    <span className="vg wb-todo-dot" aria-hidden="true" />
                    <div className="wb-li-body">
                      <div className="t1 wb-li-sub">{item.prompt}</div>
                      <div className="t2">排队 #{i + 1}</div>
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
              </PanelSection>
    ),
    activity: (
      <>
        {checkpoints.length > 0 && (
          <PanelSection title="转折点">
              <div className="list">
                {checkpoints.length === 0 ? (
                  <div className="blank">发送任务后将自动创建转折点</div>
                ) : (
                  checkpoints.map(({ turn, index }) => (
                    <div className="li" key={turn.id}>
                      <span className="vg">
                        <Icon name="volta" />
                      </span>
                      <div className="wb-li-body">
                        <div className="t1">
                          第 {index + 1} 轮 · {formatDisplayTime(turn.time)}
                        </div>
                        <div className="t2 wb-li-sub">
                          {turn.prompt.slice(0, 60)}
                        </div>
                      </div>
                      <TButton
                        type="button"
                        variant="ghost" size="compact"
                        disabled={isRunning || activeTask.state === "closed"}
                        onClick={(event) => openRollbackMenu(props, event.currentTarget, activeTask, index)}
                      >
                        回滚
                      </TButton>
                    </div>
                  ))
                )}
              </div>
                  </PanelSection>
        )}
        <PanelSection title="提交">
              <>
                {selectedCommit ? (
                  <div className="wb-commit-detail">
                    <TButton
                      type="button"
                      variant="ghost" size="compact" className="wb-commit-back"
                      onClick={() => setSelectedCommit(null)}
                    >
                      <Icon name="undo" />
                      <span>返回提交历史</span>
                    </TButton>
                    <div className="wb-commit-msg">{selectedCommit.message}</div>
                    <div className="wb-commit-sha">
                      <span>{selectedCommit.sha.slice(0, 10)}</span>
                      <TButton
                        type="button"
                        variant="ghost" size="icon-compact"
                        aria-label="复制提交 SHA"
                        data-tip="复制提交 SHA"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(selectedCommit.sha);
                            props.notify("已复制提交 SHA");
                          } catch (err) {
                            props.reportError(err);
                          }
                        }}
                      >
                        <Icon name="copy" />
                      </TButton>
                    </div>
                    <div className="wb-commit-meta">
                      {formatDisplayTime(selectedCommit.time)}
                    </div>
                    <div className="wb-commit-files">
                      {selectedCommit.files.length === 0 ? (
                        <div className="wb-commit-meta">无文件明细</div>
                      ) : (
                        selectedCommit.files.map((f) => (
                          <TButton variant="ghost" size="compact" data-layout="sonnet"
                            type="button"
                            key={f.path}
                            className="frow wb-frow-row"
                            onClick={() => props.showReview(f.path)}
                          >
                            <span className="fn wb-t3-trunc">{basename(f.path)}</span>
                            <small>{dirname(f.path)}</small>
                            <span className="dl wb-dl-always">
                              <span className="wb-add">+{f.plus}</span>{" "}
                              <span className="wb-del">−{f.minus}</span>
                            </span>
                            <em className={f.kind}>{f.kind}</em>
                          </TButton>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="list">
                    {commits.length === 0 ? (
                      <div className="blank">暂无提交记录</div>
                    ) : (
                      commits.map((commit) => (
                        <TButton variant="ghost" size="compact" data-layout="sonnet"
                          type="button"
                          key={commit.sha}
                          className="wb-li-btn"
                          onClick={() => setSelectedCommit(commit)}
                        >
                          <span className="vg">
                            <Icon name="commit" />
                          </span>
                          <div className="wb-li-body">
                            <div className="t1">{commit.message}</div>
                            <div className="t2">
                              {commit.sha.slice(0, 7)} ·{" "}
                              {formatDisplayTime(commit.time)}
                            </div>
                          </div>
                        </TButton>
                      ))
                    )}
                  </div>
                )}
              </>
                </PanelSection>
      </>
    ),
    terminal: props.terminalSlot ?? <div className="blank">当前环境没有可用的终端</div>,
    subagents: (
      <SubagentPanelList
        wb={props}
        items={relatedChildren.filter((t) => t.kind === "subagent")}
        openIds={new Set(props.panelTabs.map(threadIdOf).filter((id): id is string => Boolean(id)))}
      />
    ),
    side: (
      <ChildSessionList
        wb={props}
        items={relatedChildren.filter((t) => t.kind === "side")}
        empty="还没有旁聊"
        onCreate={
          canCreateSide
            ? () => void props.createChildTask?.(rootId, "side")
            : undefined
        }
        createLabel="新建旁聊"
      />
    ),
  };

  const activeTab =
    inspector === "launcher" || !inspector || !visibleTabs.includes(inspector) ? null : inspector;
  const activeChild = activeTab ? threadChild(activeTab) : null;
  const activeSurface = activeTab && !isThreadTab(activeTab) ? activeTab : null;

  return (
    <aside
      className="insp"
      id="insp"
      aria-label="任务监控"
      ref={panelRef}
      onKeyDown={handlePanelKey}
    >
      <div className="ihead" data-tauri-drag-region>
        <h2 data-tauri-drag-region>任务监控</h2>
        <span className="sp" data-tauri-drag-region />
        {props.onToggleInspectorPin && (
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`ib ${props.inspectorPinned ? "on" : ""}`.trim()}
            aria-label={props.inspectorPinned ? "取消固定右侧面板" : "固定右侧面板"}
            aria-pressed={Boolean(props.inspectorPinned)}
            data-tip={props.inspectorPinned ? "取消固定" : "固定（切换会话时保持打开）"}
            onClick={props.onToggleInspectorPin}
          >
            <Icon name="pin" />
          </TButton>
        )}
        <TButton
          type="button"
          variant="ghost" size="icon-compact" className="on rp-toggle"
          aria-label="收起右侧面板"
          aria-expanded="true"
          aria-controls="insp"
          data-tip="收起右侧面板 · Ctrl Alt B"
          onClick={() => props.showInspector(null)}
        >
          <Icon name="insp" />
        </TButton>
      </div>
      {visibleTabs.length > 0 && (
        <div className="ptabs-row">
          <TabList label="已打开的面板" className="ptabs-list edge-fade">
            {visibleTabs.map((id) => {
              const child = threadChild(id);
              const meta = child
                ? {
                    label: childTitle(child),
                    icon: child.kind === "side" ? ("comment" as const) : ("rel" as const),
                  }
                : surfaceMeta(id as PanelSurface);
              const selected = id === activeTab;
              const waiting = child ? pendingApproval(child) !== null : false;
              return (
                <div
                  key={id}
                  className={`ptab ${selected ? "act" : ""} ${child ? "ptab-thread" : ""}`.trim()}
                >
                  <TButton variant="ghost" size="compact"
                    type="button"
                    role="tab"
                    id={`ptab-${id}`}
                    aria-selected={selected}
                    aria-controls="insp-body"
                    data-surface={id}
                    onClick={() => props.showInspector(id)}
                  >
                    <Icon name={meta.icon} size={14} />
                    <span className="ptab-l">{meta.label}</span>
                    {waiting && (
                      <span className="ptab-badge" role="status" aria-label="待审批" data-tip="待审批" />
                    )}
                  </TButton>
                  <TButton variant="ghost" size="compact" data-layout="sonnet"
                    type="button"
                    className="ptab-x"
                    aria-label={`关闭${meta.label}`}
                    data-tip={selected ? "关闭 · Ctrl W" : "关闭"}
                    onClick={() => props.closePanelTab(id)}
                  >
                    <Icon name="x" size={12} />
                  </TButton>
                </div>
              );
            })}
          </TabList>
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`ib ptab-add ${activeTab === null ? "on" : ""}`.trim()}
            aria-label="打开一个面板"
            data-tip="打开一个面板"
            onClick={() => props.showInspector("launcher")}
          >
            <Icon name="plus" />
          </TButton>
        </div>
      )}
      <div
        className={`ibody ${activeSurface === "terminal" ? "is-term" : ""} ${activeChild ? "is-thread" : ""}`.trim()}
        id="insp-body"
        role={activeTab ? "tabpanel" : undefined}
        aria-labelledby={activeTab ? `ptab-${activeTab}` : undefined}
      >
        {activeChild ? (
          <SideThreadPane key={activeChild.id} wb={props} child={activeChild} />
        ) : activeSurface ? (
          surfaces[activeSurface]
        ) : (
          <div className="plaunch" role="group" aria-labelledby="plaunch-t">
            <b className="plaunch-t" id="plaunch-t">
              打开一个面板
            </b>
            {PANEL_SURFACES.map((meta) => (
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                key={meta.id}
                type="button"
                className="plaunch-i"
                data-surface={meta.id}
                disabled={!available[meta.id]}
                aria-keyshortcuts={meta.key}
                onClick={() => props.showInspector(meta.id)}
              >
                <Icon name={meta.icon} />
                <span>{meta.label}</span>
                <kbd>{meta.key}</kbd>
              </TButton>
            ))}
          </div>
        )}
      </div>

      {/* Hover diff peek popover */}
      {peek && (
        <div
          className="peek show"
          style={{ left: `${peek.x}px`, top: `${peek.y}px` }}
          role="tooltip"
        >
          <div className="ph2">
            <b>{basename(peek.file.path)}</b>
            <span>
              <span className="wb-add">+{peek.file.plus}</span>{" "}
              <span className="wb-del">−{peek.file.minus}</span>
            </span>
          </div>
          <div className="wb-peek-lines">
            {peekParsed.length === 0 ? (
              <div className="dline wb-peek-line">
                <span>暂无 diff 预览</span>
              </div>
            ) : (
              peekParsed.map((line, i) => (
                <div
                  key={i}
                  className={`dline wb-peek-line ${
                    line.kind === "+"
                      ? "add"
                      : line.kind === "-"
                        ? "del"
                        : ""
                  }`.trim()}
                >
                  <i>{line.kind === "-" ? line.oldLine : line.newLine}</i>
                  <b>{line.kind === " " ? "" : line.kind}</b>
                  <span>{line.text || " "}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

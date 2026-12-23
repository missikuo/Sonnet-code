import { quote } from "../../ipc/excerpts";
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
import { live, type InspectorTab, type MenuEntry } from "../context";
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

type InspSectionId = "review" | "plan" | "activity" | "artifacts" | "prs";

/** 旧的四个标签各自落到哪个分区 */
const TAB_SECTIONS: Record<InspectorTab, InspSectionId[]> = {
  changes: ["artifacts"],
  checkpoints: ["review"],
  history: ["activity"],
  prs: ["artifacts", "prs"],
};

function InspSection(props: {
  id: InspSectionId;
  title: string;
  count?: number;
  open: boolean;
  sub?: boolean;
  onToggle: (id: InspSectionId) => void;
  children: ReactNode;
}) {
  const { id, title, count, open, sub, onToggle, children } = props;
  return (
    <section className={`isec${sub ? " sub" : ""}${open ? " open" : ""}`}>
      <button
        type="button"
        className="isec-h"
        aria-expanded={open}
        onClick={() => onToggle(id)}
      >
        <span className="isec-t">{title}</span>
        {count != null && count > 0 && <span className="isec-n">{count}</span>}
        <span className="sp" />
        <Icon name="down" className="isec-chev" />
      </button>
      {open && <div className="isec-b">{children}</div>}
    </section>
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
  const tab: InspectorTab = inspector ?? "changes";
  // 任务监控分区的展开状态；从快捷键 / 变更按钮打开某个旧「标签」时，展开对应分区。
  const [openSecs, setOpenSecs] = useState<Set<InspSectionId>>(
    () => new Set<InspSectionId>(["plan", "artifacts", ...TAB_SECTIONS[tab]]),
  );
  useEffect(() => {
    if (!inspector) return;
    setOpenSecs((prev) => {
      const need = TAB_SECTIONS[inspector];
      if (need.every((id) => prev.has(id))) return prev;
      return new Set([...prev, ...need]);
    });
  }, [inspector]);
  const toggleSec = useCallback((id: InspSectionId) => {
    setOpenSecs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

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
  }, [inspector, task?.id, loadGitRefs]);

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

  const openBranchMenu = async (anchor: HTMLElement) => {
    if (!isTauri()) {
      props.notify("浏览器预览不支持切换分支");
      return;
    }
    const refs = branchRefs.length > 0 ? branchRefs : await loadGitRefs(activeTask.id);
    const localRefs = refs.filter((r) => !r.remote);
    const remoteRefs = refs.filter((r) => r.remote);
    const entries: MenuEntry[] = [
      {
        label: "新建分支并切换…",
        icon: <Icon name="plus" />,
        disabled: isRunning || Boolean(gitBusy),
        run: async () => {
          const name = await props.prompt("新建分支名称", "", "创建并切换");
          const trimmed = name?.trim();
          if (!trimmed) return;
          setGitBusy("branch");
          try {
            const branch = await desktop.gitSwitchBranch(
              activeTask.id,
              trimmed,
              true,
              currentRef?.name,
            );
            await props.refreshTask(activeTask.id);
            await loadGitRefs(activeTask.id);
            props.notify(`已创建并切换到分支 ${branch}`);
          } catch (err) {
            props.reportError(err);
          } finally {
            setGitBusy(null);
          }
        },
      },
    ];
    if (localRefs.length > 0) {
      entries.push({ heading: true, label: "本地分支" });
      for (const r of localRefs.slice(0, 20)) {
        const sync =
          r.ahead || r.behind
            ? `↑${r.ahead} ↓${r.behind}`
            : r.last_commit.slice(0, 7);
        entries.push({
          label: r.name,
          hint: sync,
          checked: r.current,
          disabled: isRunning || r.current || Boolean(gitBusy),
          run: async () => {
            setGitBusy("branch");
            try {
              const branch = await desktop.gitSwitchBranch(
                activeTask.id,
                r.name,
                false,
              );
              await props.refreshTask(activeTask.id);
              await loadGitRefs(activeTask.id);
              props.notify(`已切换到分支 ${branch}`);
            } catch (err) {
              props.reportError(err);
            } finally {
              setGitBusy(null);
            }
          },
        });
      }
    }
    if (remoteRefs.length > 0) {
      entries.push({ heading: true, label: "远端分支" });
      for (const r of remoteRefs.slice(0, 12)) {
        entries.push({
          label: r.name,
          hint: r.last_commit.slice(0, 7),
          disabled: isRunning || Boolean(gitBusy),
          run: async () => {
            const localName = r.name.replace(/^[^/]+\//, "");
            setGitBusy("branch");
            try {
              const branch = await desktop.gitSwitchBranch(
                activeTask.id,
                localName,
                true,
                r.name,
              );
              await props.refreshTask(activeTask.id);
              await loadGitRefs(activeTask.id);
              props.notify(`已检出分支 ${branch}`);
            } catch (err) {
              props.reportError(err);
            } finally {
              setGitBusy(null);
            }
          },
        });
      }
    }
    props.menu(anchor, entries);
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

  const handleRowEnter = async (
    e: MouseEvent<HTMLDivElement>,
    file: FileChange,
  ) => {
    const token = ++peekTokenRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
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

  return (
    <aside className="insp" id="insp">
      <div className="ihead" data-tauri-drag-region>
        <h2 data-tauri-drag-region>任务监控</h2>
        <span className="sp" data-tauri-drag-region />
        {props.onRefreshGit && (
          <button
            type="button"
            className="ib"
            disabled={refreshing}
            aria-label="刷新 Git 状态"
            data-tip="刷新 Git 状态"
            onClick={() => void handleRefreshGit()}
          >
            {refreshing ? <Loader kind="reading" size={13} /> : <Icon name="retry" />}
          </button>
        )}
        {props.onToggleInspectorPin && (
          <button
            type="button"
            className={`ib ${props.inspectorPinned ? "on" : ""}`.trim()}
            aria-label={props.inspectorPinned ? "取消固定任务监控" : "固定任务监控"}
            aria-pressed={Boolean(props.inspectorPinned)}
            data-tip={props.inspectorPinned ? "取消固定" : "固定（切换会话时保持打开）"}
            onClick={props.onToggleInspectorPin}
          >
            <Icon name="pin" />
          </button>
        )}
        <button
          type="button"
          className="ib"
          aria-label="收起任务监控"
          data-tip="收起 · Ctrl Shift B"
          onClick={() => props.showInspector(null)}
        >
          <Icon name="side" />
        </button>
        {props.windowControls}
      </div>
      <div className="ibody">
        {/* 回顾：每一轮的转折点，可回滚 */}
        <InspSection
          id="review"
          title="回顾"
          count={checkpoints.length}
          open={openSecs.has("review")}
          onToggle={toggleSec}
        >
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
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={isRunning || activeTask.state === "closed"}
                        onClick={(event) => openRollbackMenu(props, event.currentTarget, activeTask, index)}
                      >
                        回滚
                      </button>
                    </div>
                  ))
                )}
              </div>
        </InspSection>

        {/* 计划与待办：最近一轮提出的计划 + 排队中的消息 */}
        <InspSection
          id="plan"
          title="计划与待办"
          count={activeTask.queue.length + (latestPlan ? 1 : 0)}
          open={openSecs.has("plan")}
          onToggle={toggleSec}
        >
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
        </InspSection>

        {/* 活动：提交历史 */}
        <InspSection
          id="activity"
          title="活动"
          count={commits.length}
          open={openSecs.has("activity")}
          onToggle={toggleSec}
        >
              <>
                {selectedCommit ? (
                  <div className="wb-commit-detail">
                    <button
                      type="button"
                      className="btn ghost wb-commit-back"
                      onClick={() => setSelectedCommit(null)}
                    >
                      <Icon name="undo" />
                      <span>返回提交历史</span>
                    </button>
                    <div className="wb-commit-msg">{selectedCommit.message}</div>
                    <div className="wb-commit-sha">
                      <span>{selectedCommit.sha.slice(0, 10)}</span>
                      <button
                        type="button"
                        className="ib"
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
                      </button>
                    </div>
                    <div className="wb-commit-meta">
                      {formatDisplayTime(selectedCommit.time)}
                    </div>
                    <div className="wb-commit-files">
                      {selectedCommit.files.length === 0 ? (
                        <div className="wb-commit-meta">无文件明细</div>
                      ) : (
                        selectedCommit.files.map((f) => (
                          <button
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
                          </button>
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
                        <button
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
                        </button>
                      ))
                    )}
                  </div>
                )}
              </>
        </InspSection>

        {/* 产物与来源：变更文件、分支 / 提交，以及 Pull Request */}
        <InspSection
          id="artifacts"
          title="产物与来源"
          count={files.length}
          open={openSecs.has("artifacts")}
          onToggle={toggleSec}
        >
              <>
                <div className="ibr">
                  <button
                    type="button"
                    className="wb-ibr-branch"
                    data-tip="切换或新建分支"
                    onClick={(e) => void openBranchMenu(e.currentTarget)}
                  >
                    <Icon name="branch" />
                    <span className="wb-t3-trunc">
                      {currentRef?.name ||
                        activeTask.branch ||
                        (activeTask.dir === "tree" ? "未创建分支" : "当前目录")}
                    </span>
                    <Icon name="down" className="wb-t3-dd" />
                  </button>
                  <span className="sp" style={{ flex: 1 }} />
                  {isTauri() && (
                    <span className="wb-ibr-sync">
                      <button
                        type="button"
                        className="ib"
                        disabled={Boolean(gitBusy)}
                        aria-label="Fetch"
                        data-tip="Fetch 远端更新"
                        onClick={() => void handleGitFetch()}
                      >
                        {gitBusy === "fetch" ? <Loader kind="reading" size={12} /> : <Icon name="retry" size={13} />}
                      </button>
                      <button
                        type="button"
                        className="ib wb-sync-btn"
                        disabled={Boolean(gitBusy) || isRunning}
                        aria-label="Pull"
                        data-tip={currentRef?.behind ? `Pull (${currentRef.behind} 个待拉取)` : "Pull 拉取"}
                        onClick={() => void handleGitPull()}
                      >
                        {gitBusy === "pull" ? <Loader kind="reading" size={12} /> : <Icon name="download" size={13} />}
                        {currentRef && currentRef.behind > 0 && (
                          <em className="wb-sync-cnt">{currentRef.behind}</em>
                        )}
                      </button>
                      <button
                        type="button"
                        className="ib wb-sync-btn"
                        disabled={Boolean(gitBusy)}
                        aria-label="Push"
                        data-tip={currentRef?.ahead ? `Push (${currentRef.ahead} 个待推送)` : "Push 推送"}
                        onClick={() => void handleGitPush()}
                      >
                        {gitBusy === "push" ? <Loader kind="reading" size={12} /> : <Icon name="upload" size={13} />}
                        {currentRef && currentRef.ahead > 0 && (
                          <em className="wb-sync-cnt">{currentRef.ahead}</em>
                        )}
                      </button>
                    </span>
                  )}
                  <button
                    type="button"
                    className="ib"
                    aria-label="变更选项"
                    data-tip="变更选项"
                    onClick={(e) => openMoreMenu(e.currentTarget)}
                  >
                    <Icon name="more" />
                  </button>
                </div>

                {files.length === 0 ? (
                  <div className="blank">
                    <div>{isRunning ? "任务结束后可提交变更" : "没有未提交的变更"}</div>
                    {activeTask.dir === "tree" &&
                      !isRunning &&
                      activeTask.state !== "closed" && (
                        <div className="inline-acts wb-insp-empty-acts">
                          <button
                            type="button"
                            className="btn sec"
                            onClick={() => void handleMerge()}
                          >
                            合并到 main
                          </button>
                          <button
                            type="button"
                            className="btn ghost danger"
                            onClick={() => void handleDiscard()}
                          >
                            丢弃工作树
                          </button>
                        </div>
                      )}
                  </div>
                ) : (
                  <>
                    <div className="checks">
                      {isRunning ? (
                        <>
                          <Loader
                            kind={stepAnimKind(
                              activeTask.state,
                              activeTask.title,
                              lastTurn,
                            )}
                            size={15}
                          />
                          <span>任务运行中，结束后再提交</span>
                        </>
                      ) : (
                        <>
                          <span>构建 未运行</span>
                          <span>测试 未运行</span>
                        </>
                      )}
                    </div>

                    <div className="commit">
                      <div className="field">
                        <input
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
                        <button
                          type="button"
                          className="ib"
                          aria-label="生成提交信息"
                          data-tip="生成提交信息"
                          onClick={handleGenerateMessage}
                        >
                          <Icon name="spark" />
                        </button>
                      </div>
                    </div>

                    <div className="crow2">
                      <button
                        type="button"
                        className="btn ghost"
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
                      </button>
                      <button
                        type="button"
                        className="btn pri"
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
                      </button>
                    </div>

                    <div className="fhead">
                      <button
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
                      <button
                        type="button"
                        className="ib"
                        aria-label="审阅全部变更"
                        data-tip="审阅全部变更"
                        onClick={() => props.showReview()}
                      >
                        <Icon name="review" />
                      </button>
                    </div>

                    <div>
                      {files.map((file) => {
                        const checked = selectedPaths.has(file.path);
                        return (
                          <div
                            className="frow"
                            key={file.path}
                            onMouseEnter={(e) => void handleRowEnter(e, file)}
                            onMouseLeave={handleRowLeave}
                          >
                            <button
                              type="button"
                              className={`cb ${checked ? "on" : ""}`.trim()}
                              aria-label={`选择 ${file.path}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFile(file.path);
                              }}
                            />
                            <button
                              type="button"
                              className="wb-frow-btn fn"
                              onClick={() => props.showReview(file.path)}
                            >
                              {basename(file.path)}
                            </button>
                            <small>{dirname(file.path)}</small>
                            <span className="dl wb-dl-always">
                              <span className="wb-add">+{file.plus}</span>{" "}
                              <span className="wb-del">−{file.minus}</span>
                            </span>
                            <button className="ib" aria-label="引用变更" onClick={async()=>{
                              try{
                                const diff=await props.onDiff?.(activeTask.id,file.path)??file.hunks;
                                await quote(props,activeTask,"Diff · "+file.path,diff.join("\n"));
                              }catch(error){props.reportError(error)}
                            }}><Icon name="clip"/></button>
                            <em className={file.kind}>{file.kind}</em>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
          <InspSection
            id="prs"
            title="Pull Request"
            sub
            open={openSecs.has("prs")}
            onToggle={toggleSec}
          >
            <PrPanel wb={props} task={activeTask} />
          </InspSection>
        </InspSection>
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

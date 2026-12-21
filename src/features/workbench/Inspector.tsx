import { useEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Icon, Meter } from "../../components/visual";
import type { Commit, FileChange, Task } from "../../ipc";
import { live, type InspectorTab, type MenuEntry } from "../context";
import type { WorkbenchProps } from "./types";
import {
  basename,
  diffTotals,
  dirname,
  estimateRollbackStats,
  generateCommitMessage,
  invokeRollback,
  parseDiffLines,
} from "./utils";
import "./workbench.css";

interface PeekState {
  file: FileChange;
  lines: string[];
  x: number;
  y: number;
}

export function Inspector(props: WorkbenchProps) {
  const { task, inspector } = props;
  const tab: InspectorTab = inspector ?? "changes";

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

  // Sync local commit draft & selection when task changes
  useEffect(() => {
    setCommitMsg(task?.commit_draft ?? "");
    const set = new Set<string>();
    for (const f of task?.files ?? []) {
      if (f.selected) set.add(f.path);
    }
    setSelectedPaths(set);
    setSelectedCommit(null);
    setPeek(null);
  }, [task?.id]);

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
  const isRunning = live(activeTask);
  const files = activeTask.files;
  const totals = diffTotals(files);
  const allSelected = files.length > 0 && selectedPaths.size === files.length;

  const handleCommitMsgChange = (val: string) => {
    setCommitMsg(val);
    void props
      .editTask(activeTask.id, { kind: "commit_draft", message: val })
      .catch(() => undefined);
  };

  const handleGenerateMessage = () => {
    const chosen = files.filter((f) => selectedPaths.has(f.path));
    const msg = generateCommitMessage(
      chosen.length > 0 ? chosen : files,
    );
    if (!msg) {
      props.notify("没有可用于生成提交信息的文件");
      return;
    }
    handleCommitMsgChange(msg);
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
      await props.onCommit(activeTask.id, msg, paths);
      handleCommitMsgChange("");
      await props.refreshTask(activeTask.id);
      props.notify(`已提交 ${paths.length} 个文件`);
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
    const ok = await props.confirm(
      "合并到 main？",
      `将把分支 ${activeTask.branch} 合并到 main，合并后此会话将归档。`,
      "合并",
    );
    if (!ok) return;
    if (!props.onMerge) {
      props.notify("当前环境尚未接入合并命令");
      return;
    }
    try {
      await props.onMerge(activeTask.id);
      await props.refreshTask(activeTask.id);
      props.notify("已合并到 main");
    } catch (err) {
      props.reportError(err);
    }
  };

  const handleDiscard = async () => {
    // No confirm dialog per SPEC §4.7 — execute directly with 6s undo toast
    if (!props.onDiscard) {
      props.notify("当前环境尚未接入丢弃工作树命令");
      return;
    }
    try {
      await props.onDiscard(activeTask.id);
      props.notify(
        `已丢弃工作树 ${activeTask.branch}`,
        props.onUndoDiscard
          ? async () => {
              await props.onUndoDiscard?.(activeTask.id);
              await props.refreshTask(activeTask.id);
            }
          : undefined,
      );
    } catch (err) {
      props.reportError(err);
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
    if (activeTask.dir === "tree" && activeTask.state !== "closed") {
      entries.push(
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
    setPeek({ file, lines, x, y });
  };

  const handleRollbackCheckpoint = async (turnId: string, index: number) => {
    const turn = activeTask.turns[index];
    if (!turn) return;
    const { removedTurns, removedCommits } = estimateRollbackStats(
      activeTask,
      index,
    );
    const ok = await props.confirm(
      "回滚到转折点？",
      `将恢复 ${activeTask.branch} 的工作区快照，移除最近 ${removedTurns} 轮对话和 ${removedCommits} 条提交。`,
      "回滚",
      true,
    );
    if (!ok) return;
    try {
      await invokeRollback(props, activeTask.id, turnId);
      props.notify("已回滚到转折点");
    } catch (err) {
      props.reportError(err);
    }
  };

  const checkpoints = activeTask.turns
    .map((turn, index) => ({ turn, index }))
    .filter(({ turn }) => Boolean(turn.snapshot_ref))
    .reverse();

  const commits = activeTask.log;

  const tabs: ReadonlyArray<{ key: InspectorTab; label: string }> = [
    { key: "changes", label: `变更 ${files.length}` },
    { key: "checkpoints", label: "转折点" },
    { key: "history", label: "提交历史" },
  ];

  const peekParsed = peek ? parseDiffLines(peek.lines).slice(0, 12) : [];

  return (
    <aside className="insp" id="insp">
      <div className="ipane show">
        <div className="itabs">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`tab ${tab === t.key ? "act" : ""}`.trim()}
              onClick={() => props.showInspector(t.key)}
            >
              {t.label}
            </button>
          ))}
          <span className="sp" />
          <button
            type="button"
            className="ib"
            aria-label="关闭变更栏"
            data-tip="关闭变更栏 · Ctrl Shift B"
            onClick={() => props.showInspector(null)}
          >
            <Icon name="x" />
          </button>
        </div>

        {/* Changes tab */}
        {tab === "changes" && (
          <>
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
                    </div>
                  )}
              </div>
            ) : (
              <>
                <div className="checks">
                  {isRunning ? (
                    <>
                      <Meter active />
                      <span>任务运行中，结束后再提交</span>
                    </>
                  ) : (
                    <>
                      <span>构建 未运行</span>
                      <span>测试 未运行</span>
                    </>
                  )}
                </div>

                <div className="ibr">
                  <Icon name="branch" />
                  <span>{activeTask.branch}</span>
                  <span className="sp" style={{ flex: 1 }} />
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

                <div className="commit">
                  <div className="field">
                    <input
                      placeholder="提交信息"
                      value={commitMsg}
                      onChange={(e) => handleCommitMsgChange(e.target.value)}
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
                        entries.push({
                          label: "合并到 main",
                          icon: <Icon name="branch" />,
                          run: handleMerge,
                        });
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
                        onMouseLeave={() => setPeek(null)}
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
                        <span className="dl">
                          <span className="wb-add">+{file.plus}</span>{" "}
                          <span className="wb-del">−{file.minus}</span>
                        </span>
                        <em className={file.kind}>{file.kind}</em>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}

        {/* Checkpoints tab */}
        {tab === "checkpoints" && (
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
                      第 {index + 1} 轮 · {turn.time}
                    </div>
                    <div className="t2 wb-li-sub">
                      {turn.prompt.slice(0, 60)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={isRunning || activeTask.state === "closed"}
                    onClick={() =>
                      void handleRollbackCheckpoint(turn.id, index)
                    }
                  >
                    回滚
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* History tab */}
        {tab === "history" && (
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
                <div className="wb-commit-meta">{selectedCommit.time}</div>
                <div className="wb-commit-files">
                  {selectedCommit.files.length === 0 ? (
                    <div className="wb-commit-meta">无文件明细</div>
                  ) : (
                    selectedCommit.files.map((f) => (
                      <div
                        key={f.path}
                        className="frow"
                        onClick={() => props.showReview(f.path)}
                      >
                        <span className="fn">{basename(f.path)}</span>
                        <small>{dirname(f.path)}</small>
                        <span className="dl">
                          <span className="wb-add">+{f.plus}</span>{" "}
                          <span className="wb-del">−{f.minus}</span>
                        </span>
                        <em className={f.kind}>{f.kind}</em>
                      </div>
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
                          {commit.sha.slice(0, 7)} · {commit.time}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </>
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

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon } from "../../components/visual";
import type { Comment, FileChange } from "../../ipc";
import type { ViewProps } from "../context";
import {
  commentMatchesLine,
  formatCommentTime,
  formatReviewPrompt,
  pairSideBySide,
  parseUnifiedDiff,
  splitPath,
  tokenizeLine,
  type DiffCodeLine,
} from "./diff";
import "./review.css";

export interface ReviewExtras {
  onLoadDiff?: (taskId: string, path: string) => Promise<string>;
}

type DiffMode = "uni" | "sbs";

interface ComposerState {
  anchorKey: string;
  line: DiffCodeLine;
  sideLabel: string;
  text: string;
}

function HighlightedCode({ text }: { text: string }): JSX.Element {
  const tokens = useMemo(() => tokenizeLine(text), [text]);
  if (tokens.length === 0) {
    return <span className="rv-code"> </span>;
  }
  return (
    <span className="rv-code">
      {tokens.map((tok, idx) => {
        if (tok.kind === "plain") return tok.text;
        const cls =
          tok.kind === "keyword"
            ? "tk-k"
            : tok.kind === "string"
              ? "tk-s"
              : tok.kind === "type"
                ? "tk-t"
                : tok.kind === "comment"
                  ? "tk-c"
                  : "tk-n";
        return (
          <span key={idx} className={cls}>
            {tok.text}
          </span>
        );
      })}
    </span>
  );
}

interface CommentCardProps {
  comment: Comment;
  lineBadge?: string;
  onDelete: () => void;
}

function CommentCard({
  comment,
  lineBadge,
  onDelete,
}: CommentCardProps): JSX.Element {
  return (
    <div className="cmt">
      <div className="ch">
        <b>你</b>
        {lineBadge ? <span>{lineBadge}</span> : null}
        <span>{comment.time}</span>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost rv-del-btn"
          onClick={onDelete}
        >
          删除
        </button>
      </div>
      <p>{comment.text}</p>
    </div>
  );
}

interface CommentComposerProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

function CommentComposer({
  label,
  value,
  onChange,
  onSave,
  onCancel,
}: CommentComposerProps): JSX.Element {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      onSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  return (
    <div className="cmt">
      <div className="ch">
        <b>你</b>
        <span>{label}</span>
      </div>
      <textarea
        ref={ref}
        rows={2}
        value={value}
        placeholder="写下评论…  Ctrl Enter 添加"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="ca">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn pri"
          disabled={!value.trim()}
          onClick={onSave}
        >
          添加评论
        </button>
      </div>
    </div>
  );
}

function lineLabel(line: DiffCodeLine): string {
  if (line.kind === "del" && line.oldLine !== null) {
    return `旧文件第 ${line.oldLine} 行`;
  }
  if (line.kind === "add" && line.newLine !== null) {
    return `新文件第 ${line.newLine} 行`;
  }
  const num = line.newLine ?? line.oldLine ?? line.lineIndex + 1;
  return `第 ${num} 行`;
}

export function ReviewView(props: ViewProps & ReviewExtras): JSX.Element {
  const {
    task,
    snapshot,
    reviewPath,
    showReview,
    showInspector,
    navigate,
    editTask,
    send,
    notify,
    reportError,
    onLoadDiff,
  } = props;

  const files = task?.files ?? [];
  const [mode, setMode] = useState<DiffMode>("uni");
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [sending, setSending] = useState(false);
  const [loadedDiffs, setLoadedDiffs] = useState<Record<string, string>>({});
  const [loadingDiffKey, setLoadingDiffKey] = useState<string | null>(null);
  const attemptedDiffsRef = useRef<Set<string>>(new Set());

  const activeIndex = useMemo(() => {
    if (files.length === 0) return -1;
    if (reviewPath) {
      const idx = files.findIndex((f) => f.path === reviewPath);
      if (idx !== -1) return idx;
    }
    return 0;
  }, [files, reviewPath]);

  const activeFile: FileChange | null =
    activeIndex >= 0 ? (files[activeIndex] ?? null) : null;

  // Reset inline composer when switching task or file
  useEffect(() => {
    setComposer(null);
  }, [task?.id, activeFile?.path]);

  // Fetch diff via optional callback when active file has empty hunks
  useEffect(() => {
    if (!task || !activeFile || !onLoadDiff) return;
    if (activeFile.hunks.length > 0) return;
    const key = `${task.id}::${activeFile.path}`;
    if (attemptedDiffsRef.current.has(key)) return;
    attemptedDiffsRef.current.add(key);

    let cancelled = false;
    setLoadingDiffKey(key);
    void onLoadDiff(task.id, activeFile.path)
      .then((diff) => {
        if (cancelled) return;
        setLoadedDiffs((prev) => ({ ...prev, [key]: diff }));
      })
      .catch(() => {
        // Silent fallback to empty diff notice when backend diff lookup fails
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDiffKey((prev) => (prev === key ? null : prev));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [task, activeFile, onLoadDiff]);

  const effectiveHunks = useMemo(() => {
    if (!task || !activeFile) return [];
    if (activeFile.hunks.length > 0) return activeFile.hunks;
    const fetched = loadedDiffs[`${task.id}::${activeFile.path}`];
    return fetched ? [fetched] : [];
  }, [task, activeFile, loadedDiffs]);

  const entries = useMemo(
    () => parseUnifiedDiff(effectiveHunks),
    [effectiveHunks],
  );
  const sbsRows = useMemo(() => pairSideBySide(entries), [entries]);

  const codeLines = useMemo(
    () => entries.filter((e): e is DiffCodeLine => e.kind !== "hunk"),
    [entries],
  );

  // Track which comments match visible lines so none are ever silently dropped
  const { commentsByLineKey, unmatchedComments } = useMemo(() => {
    const map = new Map<string, Array<{ comment: Comment; index: number }>>();
    const unmatched: Array<{ comment: Comment; index: number }> = [];
    if (!activeFile) return { commentsByLineKey: map, unmatchedComments: unmatched };

    activeFile.comments.forEach((comment, index) => {
      const target = codeLines.find((line) => commentMatchesLine(comment, line));
      if (target) {
        const list = map.get(target.key);
        if (list) list.push({ comment, index });
        else map.set(target.key, [{ comment, index }]);
      } else {
        unmatched.push({ comment, index });
      }
    });

    return { commentsByLineKey: map, unmatchedComments: unmatched };
  }, [activeFile, codeLines]);

  const totalPlus = useMemo(
    () => files.reduce((sum, f) => sum + f.plus, 0),
    [files],
  );
  const totalMinus = useMemo(
    () => files.reduce((sum, f) => sum + f.minus, 0),
    [files],
  );
  const reviewedCount = useMemo(
    () => files.filter((f) => f.reviewed).length,
    [files],
  );
  const totalComments = useMemo(
    () => files.reduce((sum, f) => sum + f.comments.length, 0),
    [files],
  );

  const finishReview = useCallback(() => {
    notify("本组文件已全部审阅");
    navigate("work");
    showInspector("changes");
  }, [navigate, notify, showInspector]);

  const selectFile = useCallback(
    (index: number) => {
      const target = files[index];
      if (!target) return;
      showReview(target.path);
    },
    [files, showReview],
  );

  const setFileReviewed = useCallback(
    (file: FileChange, reviewed: boolean, advanceAfter = false) => {
      if (!task) return;
      const prevRemaining = files.filter((f) => !f.reviewed).length;
      const nextRemaining = files.reduce((count, f) => {
        const nextVal = f.path === file.path ? reviewed : f.reviewed;
        return nextVal ? count : count + 1;
      }, 0);

      void editTask(task.id, {
        kind: "review",
        path: file.path,
        reviewed,
        comments: file.comments,
      }).catch(reportError);

      if (nextRemaining === 0 && (prevRemaining > 0 || advanceAfter)) {
        finishReview();
        return;
      }

      if (advanceAfter && files.length > 1) {
        const currentIdx = files.findIndex((f) => f.path === file.path);
        for (let offset = 1; offset <= files.length; offset++) {
          const idx = (currentIdx + offset) % files.length;
          const candidate = files[idx];
          if (candidate && candidate.path !== file.path && !candidate.reviewed) {
            showReview(candidate.path);
            return;
          }
        }
        const fallbackIdx = (currentIdx + 1) % files.length;
        selectFile(fallbackIdx);
      }
    },
    [editTask, files, finishReview, reportError, selectFile, showReview, task],
  );

  const openComposer = useCallback(
    (anchorKey: string, line: DiffCodeLine) => {
      setComposer({
        anchorKey,
        line,
        sideLabel: lineLabel(line),
        text: "",
      });
    },
    [],
  );

  const saveComment = useCallback(() => {
    if (!task || !activeFile || !composer) return;
    const text = composer.text.trim();
    if (!text) return;

    const { line } = composer;
    const newComment: Comment = {
      line: line.newLine ?? line.oldLine ?? line.lineIndex + 1,
      old_line: line.oldLine,
      new_line: line.newLine,
      context: line.text.slice(0, 160),
      revision: task.log[0]?.sha ?? task.branch ?? "HEAD",
      text,
      time: formatCommentTime(),
    };

    const nextComments = [...activeFile.comments, newComment];
    void editTask(task.id, {
      kind: "review",
      path: activeFile.path,
      reviewed: activeFile.reviewed,
      comments: nextComments,
    }).catch(reportError);
    setComposer(null);
  }, [activeFile, composer, editTask, reportError, task]);

  const deleteComment = useCallback(
    (commentIndex: number) => {
      if (!task || !activeFile) return;
      const nextComments = activeFile.comments.filter(
        (_, idx) => idx !== commentIndex,
      );
      void editTask(task.id, {
        kind: "review",
        path: activeFile.path,
        reviewed: activeFile.reviewed,
        comments: nextComments,
      }).catch(reportError);
    },
    [activeFile, editTask, reportError, task],
  );

  const handleSendBack = useCallback(() => {
    if (!task || totalComments === 0 || sending) return;
    const profile =
      snapshot.profiles.find((p) => p.id === task.profile_id) ??
      snapshot.profiles[0];
    if (!profile) {
      notify("请先连接一个账号再发回修改");
      return;
    }
    const model = task.model ?? profile.models[0];
    if (!model) {
      notify("当前账号没有可用模型");
      return;
    }

    const prompt = formatReviewPrompt(files);
    setSending(true);
    void send({
      task_id: task.id,
      prompt,
      refs: [],
      profile_id: profile.id,
      model,
      mode: task.mode,
      dir: task.dir,
      conflict: null,
    })
      .then(() => {
        notify(`已将 ${totalComments} 条评论发回给 Agent 修改`);
        navigate("work");
      })
      .catch(reportError)
      .finally(() => {
        setSending(false);
      });
  }, [
    files,
    navigate,
    notify,
    reportError,
    send,
    sending,
    snapshot.profiles,
    task,
    totalComments,
  ]);

  // Scoped keyboard shortcuts: J (mark & next), K (prev), Space (toggle reviewed)
  useEffect(() => {
    if (!task || !activeFile || files.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        setFileReviewed(activeFile, true, true);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        const prevIdx = (activeIndex - 1 + files.length) % files.length;
        selectFile(prevIdx);
      } else if (e.key === " ") {
        e.preventDefault();
        setFileReviewed(activeFile, !activeFile.reviewed, false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFile, activeIndex, files.length, selectFile, setFileReviewed, task]);

  if (!task || files.length === 0 || !activeFile) {
    return (
      <section className="view show" id="v-review">
        <div className="vhead">
          <h1>代码审阅</h1>
          {task ? <p>{task.title}</p> : null}
          <span className="sp" />
          <div className="acts">
            <button
              type="button"
              className="btn ghost"
              onClick={() => navigate("work")}
            >
              返回对话 <kbd>Esc</kbd>
            </button>
          </div>
        </div>
        <div className="emptyblock" style={{ display: "flex" }}>
          <div>
            <Icon name="review" />
            <b>{task ? "没有待审阅的变更" : "未选择会话"}</b>
            <p>
              {task
                ? "这个会话的改动都已提交。"
                : "从左侧选择一个包含文件改动的会话开始审阅。"}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const diffKey = `${task.id}::${activeFile.path}`;
  const isLoadingDiff = loadingDiffKey === diffKey;
  const remaining = files.length - reviewedCount;
  const primaryLabel =
    remaining === 0 || (remaining === 1 && !activeFile.reviewed)
      ? "完成审阅"
      : "审阅并继续";

  return (
    <section className="view show" id="v-review">
      <div className="vhead">
        <h1>代码审阅</h1>
        <p>
          {task.title} · {files.length} 个文件 ·{" "}
          <span className="rv-ok">+{totalPlus}</span>{" "}
          <span className="rv-bad">−{totalMinus}</span>
        </p>
        <span className="sp" />
        <div className="acts">
          <button
            type="button"
            className="btn ghost"
            onClick={() => navigate("work")}
          >
            返回对话 <kbd>Esc</kbd>
          </button>
        </div>
      </div>

      <div className="list rv-list" role="listbox" aria-label="变更文件">
        <div className="fhead">
          <span>文件</span>
          <span className="sp" />
          <span>
            已审阅 {reviewedCount}/{files.length}
          </span>
        </div>
        {files.map((file, idx) => {
          const { name, dir } = splitPath(file.path);
          const isActive = idx === activeIndex;
          return (
            <div
              key={file.path}
              role="option"
              aria-selected={isActive}
              className={`frow ${isActive ? "act" : ""}`}
              onClick={() => selectFile(idx)}
            >
              <button
                type="button"
                aria-label={file.reviewed ? "取消已审阅" : "标记已审阅"}
                className={`cb ${file.reviewed ? "on" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setFileReviewed(file, !file.reviewed, false);
                }}
              />
              <span className="fn" title={file.path}>
                {name}
              </span>
              <small title={dir}>{dir}</small>
              {file.comments.length > 0 ? (
                <span className="cc" title={`${file.comments.length} 条评论`}>
                  <Icon name="comment" />
                  {file.comments.length}
                </span>
              ) : null}
              <span className="rv-stats">
                <span className="rv-ok">+{file.plus}</span>
                <span className="rv-bad">−{file.minus}</span>
              </span>
              <em className={file.kind}>{file.kind}</em>
            </div>
          );
        })}
      </div>

      <div
        className={`dpane rv-dpane ${mode === "sbs" ? "sbsmode" : ""}`}
        id="dpane"
      >
        <div className="dtitle">
          <b>{activeFile.path}</b>
          <span className="rv-title-stats">
            <span className="rv-ok">+{activeFile.plus}</span>
            <span className="rv-bad">−{activeFile.minus}</span>
          </span>
          {isLoadingDiff ? <span className="mut">读取中…</span> : null}
          <span className="sp" />
          <div className="seg2" role="group" aria-label="视图切换">
            <button
              type="button"
              className={mode === "uni" ? "on" : ""}
              onClick={() => setMode("uni")}
            >
              统一
            </button>
            <button
              type="button"
              className={mode === "sbs" ? "on" : ""}
              onClick={() => setMode("sbs")}
            >
              并排
            </button>
          </div>
          <button
            type="button"
            className="ib"
            title="上一个文件 · K"
            aria-label="上一个文件"
            style={{ transform: "rotate(180deg)" }}
            onClick={() =>
              selectFile((activeIndex - 1 + files.length) % files.length)
            }
          >
            <Icon name="chev" />
          </button>
          <button
            type="button"
            className="ib"
            title="下一个文件 · J"
            aria-label="下一个文件"
            onClick={() => selectFile((activeIndex + 1) % files.length)}
          >
            <Icon name="chev" />
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="rv-empty-diff">
            {isLoadingDiff ? "正在加载 diff…" : "暂无 diff 内容"}
          </div>
        ) : mode === "uni" ? (
          <div className="uni">
            {entries.map((entry) => {
              if (entry.kind === "hunk") {
                return (
                  <div key={entry.key} className="hunk">
                    {entry.text}
                  </div>
                );
              }
              const lineComments = commentsByLineKey.get(entry.key) ?? [];
              const showComposer = composer?.anchorKey === entry.key;
              const sign =
                entry.kind === "add" ? "+" : entry.kind === "del" ? "-" : "";

              return (
                <div key={entry.key}>
                  <div
                    className={`dline ${entry.kind === "add" ? "add" : entry.kind === "del" ? "del" : ""}`}
                  >
                    <i
                      title="点击添加行内评论"
                      onClick={() => openComposer(entry.key, entry)}
                    >
                      {entry.oldLine ?? ""}
                    </i>
                    <i
                      title="点击添加行内评论"
                      onClick={() => openComposer(entry.key, entry)}
                    >
                      {entry.newLine ?? ""}
                    </i>
                    <b>{sign}</b>
                    <HighlightedCode text={entry.text} />
                  </div>
                  {lineComments.map(({ comment, index }) => (
                    <CommentCard
                      key={`${entry.key}-c-${index}`}
                      comment={comment}
                      onDelete={() => deleteComment(index)}
                    />
                  ))}
                  {showComposer && composer ? (
                    <CommentComposer
                      label={composer.sideLabel}
                      value={composer.text}
                      onChange={(text) =>
                        setComposer((prev) =>
                          prev ? { ...prev, text } : null,
                        )
                      }
                      onSave={saveComment}
                      onCancel={() => setComposer(null)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="sbs">
            {sbsRows.map((row) => {
              if (row.kind === "hunk") {
                return (
                  <div key={row.key} className="hunk">
                    {row.text}
                  </div>
                );
              }
              const left = row.left;
              const right = row.right;
              const leftComments = left
                ? (commentsByLineKey.get(left.key) ?? [])
                : [];
              const rightComments =
                right && right.key !== left?.key
                  ? (commentsByLineKey.get(right.key) ?? [])
                  : [];
              const rowComments = [
                ...leftComments.map((item) => ({
                  ...item,
                  badge:
                    left && right && left.key !== right.key
                      ? `旧 L${left.oldLine ?? ""}`
                      : undefined,
                })),
                ...rightComments.map((item) => ({
                  ...item,
                  badge:
                    left && right && left.key !== right.key
                      ? `新 L${right.newLine ?? ""}`
                      : undefined,
                })),
              ];
              const showComposer = composer?.anchorKey === row.key;

              return (
                <div key={row.key}>
                  <div className="sr">
                    {left ? (
                      <div
                        className={`sc ${left.kind === "del" ? "del" : left.kind === "add" ? "add" : ""}`}
                      >
                        <i
                          title="点击添加行内评论"
                          onClick={() => openComposer(row.key, left)}
                        >
                          {left.oldLine ?? ""}
                        </i>
                        <HighlightedCode text={left.text} />
                      </div>
                    ) : (
                      <div className="sc empty">
                        <i />
                        <span className="rv-code" />
                      </div>
                    )}
                    {right ? (
                      <div
                        className={`sc ${right.kind === "add" ? "add" : right.kind === "del" ? "del" : ""}`}
                      >
                        <i
                          title="点击添加行内评论"
                          onClick={() => openComposer(row.key, right)}
                        >
                          {right.newLine ?? ""}
                        </i>
                        <HighlightedCode text={right.text} />
                      </div>
                    ) : (
                      <div className="sc empty">
                        <i />
                        <span className="rv-code" />
                      </div>
                    )}
                  </div>
                  {rowComments.map(({ comment, index, badge }) => (
                    <CommentCard
                      key={`${row.key}-c-${index}`}
                      comment={comment}
                      lineBadge={badge}
                      onDelete={() => deleteComment(index)}
                    />
                  ))}
                  {showComposer && composer ? (
                    <CommentComposer
                      label={composer.sideLabel}
                      value={composer.text}
                      onChange={(text) =>
                        setComposer((prev) =>
                          prev ? { ...prev, text } : null,
                        )
                      }
                      onSave={saveComment}
                      onCancel={() => setComposer(null)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {unmatchedComments.length > 0 ? (
          <div className="rv-unmatched">
            <div className="rv-unmatched-head">其他行内评论（未匹配当前 diff）</div>
            {unmatchedComments.map(({ comment, index }) => (
              <CommentCard
                key={`unmatched-${index}`}
                comment={comment}
                lineBadge={`第 ${comment.new_line ?? comment.old_line ?? comment.line} 行`}
                onDelete={() => deleteComment(index)}
              />
            ))}
          </div>
        ) : null}
      </div>

      <div className="rfoot">
        <span>
          {remaining > 0 ? `还有 ${remaining} 个文件未审阅` : "本组文件已全部审阅"}{" "}
          · {totalComments} 条评论
        </span>
        <span className="sp" />
        {totalComments > 0 ? (
          <button
            type="button"
            className="btn sec"
            disabled={sending}
            onClick={handleSendBack}
          >
            {sending ? "发送中…" : "发回给 Agent 修改"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn ghost"
          onClick={() => setFileReviewed(activeFile, !activeFile.reviewed, false)}
        >
          {activeFile.reviewed ? "取消已审阅" : "标记已审阅"} <kbd>Space</kbd>
        </button>
        <button
          type="button"
          className="btn pri"
          onClick={() => setFileReviewed(activeFile, true, true)}
        >
          {primaryLabel}{" "}
          <kbd style={{ color: "inherit", opacity: 0.7 }}>J</kbd>
        </button>
      </div>
    </section>
  );
}

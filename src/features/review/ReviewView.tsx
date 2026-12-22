import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon, Loader } from "../../components/visual";
import type { Comment, FileChange, SendInput } from "../../ipc";
import { live, type ViewProps } from "../context";
import {
  commentMatchesLine,
  displayCommentTime,
  formatCommentTime,
  formatReviewPrompt,
  pairSideBySide,
  parseDiffMeta,
  parseUnifiedDiff,
  splitPath,
  tokenizeLine,
  type DiffCodeLine,
} from "./diff";
import "./review.css";

export interface ReviewExtras {
  onLoadDiff?: (taskId: string, path: string) => Promise<string>;
  onToggleSelect?: (taskId: string, path: string, selected: boolean) => void;
}

type DiffMode = "uni" | "sbs";
type FileFilter = "all" | "unreviewed" | "commented";

interface ComposerState {
  anchorKey: string;
  line: DiffCodeLine;
  sideLabel: string;
  text: string;
  editingIndex: number | null;
  error: string | null;
}

const hasOpenOverlay = (): boolean =>
  Boolean(
    document.querySelector(
      '.scrim.show, [role="dialog"], [role="menu"], .pal.show',
    ),
  );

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

function HighlightedCode({
  text,
  filePath,
}: {
  text: string;
  filePath?: string;
}): JSX.Element {
  const tokens = useMemo(() => tokenizeLine(text, filePath), [text, filePath]);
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
  onEdit: () => void;
  onDelete: () => void;
}

function CommentCard({
  comment,
  lineBadge,
  onEdit,
  onDelete,
}: CommentCardProps): JSX.Element {
  return (
    <div className="cmt">
      <div className="ch">
        <b>你</b>
        {lineBadge ? <span>{lineBadge}</span> : null}
        <span>{displayCommentTime(comment.time)}</span>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost rv-cmt-act"
          onClick={onEdit}
        >
          编辑
        </button>
        <button
          type="button"
          className="btn ghost rv-cmt-act"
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
  saving: boolean;
  error: string | null;
  submitLabel: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

function CommentComposer({
  label,
  value,
  saving,
  error,
  submitLabel,
  onChange,
  onSave,
  onCancel,
}: CommentComposerProps): JSX.Element {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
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
        disabled={saving}
        aria-label={`行内评论：${label}`}
        placeholder="写下评论…  Ctrl Enter 添加"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      {error ? <div className="rv-cmt-err">{error}</div> : null}
      <div className="ca">
        <button
          type="button"
          className="btn ghost"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="button"
          className="btn pri"
          disabled={!value.trim() || saving}
          onClick={onSave}
        >
          {saving && <Loader kind="coding" size={13} />}
          {saving ? "保存中…" : submitLabel}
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
    confirm,
    notify,
    reportError,
    onLoadDiff,
    onToggleSelect,
  } = props;

  const files = task?.files ?? [];
  const [mode, setMode] = useState<DiffMode>("uni");
  const [fileFilter, setFileFilter] = useState<FileFilter>("all");
  const [fileQuery, setFileQuery] = useState("");
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [savingComment, setSavingComment] = useState(false);
  const [sending, setSending] = useState(false);
  const [busyReview, setBusyReview] = useState(false);
  const [loadedDiffs, setLoadedDiffs] = useState<Record<string, string>>({});
  const [diffErrors, setDiffErrors] = useState<Record<string, string>>({});
  const [loadingDiffKey, setLoadingDiffKey] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [selectedOverrides, setSelectedOverrides] = useState<
    Record<string, boolean>
  >({});
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const inflightKeysRef = useRef<Set<string>>(new Set());
  const fileRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const filteredFiles = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return files.filter((f) => {
      if (fileFilter === "unreviewed" && f.reviewed) return false;
      if (fileFilter === "commented" && f.comments.length === 0) return false;
      if (q && !f.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [files, fileFilter, fileQuery]);

  const activeIndex = useMemo(() => {
    if (files.length === 0) return -1;
    if (reviewPath) {
      const idx = files.findIndex((f) => f.path === reviewPath);
      if (idx !== -1) return idx;
    }
    if (filteredFiles.length > 0) {
      const firstFiltered = files.findIndex(
        (f) => f.path === filteredFiles[0].path,
      );
      if (firstFiltered !== -1) return firstFiltered;
    }
    return 0;
  }, [files, filteredFiles, reviewPath]);

  const activeFile: FileChange | null =
    activeIndex >= 0 ? (files[activeIndex] ?? null) : null;

  const activeFilteredIdx = useMemo(() => {
    if (!activeFile) return -1;
    return filteredFiles.findIndex((f) => f.path === activeFile.path);
  }, [activeFile, filteredFiles]);

  // Reset inline composer when switching task or file
  useEffect(() => {
    setComposer(null);
  }, [task?.id, activeFile?.path]);

  // Reset filter query when switching task
  useEffect(() => {
    setFileQuery("");
    setFileFilter("all");
  }, [task?.id]);

  // Keep active file visible in the filtered list
  useEffect(() => {
    if (!activeFile) return;
    const el = fileRowRefs.current.get(activeFile.path);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeFile?.path]);

  // Fetch diff via optional callback when active file has empty hunks (retryable on error)
  useEffect(() => {
    if (!task || !activeFile || !onLoadDiff) return;
    if (activeFile.hunks.length > 0) return;
    const key = `${task.id}::${activeFile.path}`;
    if (loadedKeysRef.current.has(key)) return;
    if (inflightKeysRef.current.has(key)) return;
    if (diffErrors[key]) return;

    let cancelled = false;
    inflightKeysRef.current.add(key);
    setLoadingDiffKey(key);
    void onLoadDiff(task.id, activeFile.path)
      .then((diff) => {
        if (cancelled) return;
        loadedKeysRef.current.add(key);
        setLoadedDiffs((prev) => ({ ...prev, [key]: diff }));
        setDiffErrors((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setDiffErrors((prev) => ({ ...prev, [key]: msg || "读取 diff 失败" }));
      })
      .finally(() => {
        inflightKeysRef.current.delete(key);
        if (!cancelled) {
          setLoadingDiffKey((prev) => (prev === key ? null : prev));
        }
      });

    return () => {
      cancelled = true;
      inflightKeysRef.current.delete(key);
    };
  }, [task, activeFile, onLoadDiff, diffErrors, retryToken]);

  const retryLoadDiff = useCallback((key: string) => {
    loadedKeysRef.current.delete(key);
    inflightKeysRef.current.delete(key);
    setDiffErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setRetryToken((n) => n + 1);
  }, []);

  const effectiveHunks = useMemo(() => {
    if (!task || !activeFile) return [];
    if (activeFile.hunks.length > 0) return activeFile.hunks;
    const fetched = loadedDiffs[`${task.id}::${activeFile.path}`];
    return fetched ? [fetched] : [];
  }, [task, activeFile, loadedDiffs]);

  const diffMeta = useMemo(
    () => parseDiffMeta(effectiveHunks),
    [effectiveHunks],
  );
  const entries = useMemo(
    () => parseUnifiedDiff(effectiveHunks),
    [effectiveHunks],
  );
  const sbsRows = useMemo(() => pairSideBySide(entries), [entries]);

  const codeLines = useMemo(
    () => entries.filter((e): e is DiffCodeLine => e.kind === "add" || e.kind === "del" || e.kind === "ctx"),
    [entries],
  );

  // Track which comments match visible lines so none are ever silently dropped
  const { commentsByLineKey, unmatchedComments } = useMemo(() => {
    const map = new Map<string, Array<{ comment: Comment; index: number }>>();
    const unmatched: Array<{ comment: Comment; index: number }> = [];
    if (!activeFile) {
      return { commentsByLineKey: map, unmatchedComments: unmatched };
    }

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

  const isFileSelected = useCallback(
    (file: FileChange): boolean => {
      if (!task) return file.selected;
      const key = `${task.id}::${file.path}`;
      return key in selectedOverrides ? selectedOverrides[key] : file.selected;
    },
    [selectedOverrides, task],
  );

  const toggleFileSelected = useCallback(
    (file: FileChange) => {
      if (!task) return;
      const key = `${task.id}::${file.path}`;
      const next = !isFileSelected(file);
      setSelectedOverrides((prev) => ({ ...prev, [key]: next }));
      onToggleSelect?.(task.id, file.path, next);
      notify(next ? `已纳入提交：${splitPath(file.path).name}` : `已排除提交：${splitPath(file.path).name}`);
    },
    [isFileSelected, notify, onToggleSelect, task],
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

  const selectByDelta = useCallback(
    (delta: number) => {
      const pool = filteredFiles.length > 0 ? filteredFiles : files;
      if (pool.length === 0) return;
      const curIdx = activeFile
        ? pool.findIndex((f) => f.path === activeFile.path)
        : 0;
      const base = curIdx === -1 ? 0 : curIdx;
      const nextIdx = (base + delta + pool.length) % pool.length;
      const target = pool[nextIdx];
      if (target) showReview(target.path);
    },
    [activeFile, files, filteredFiles, showReview],
  );

  const setFileReviewed = useCallback(
    async (file: FileChange, reviewed: boolean, advanceAfter = false) => {
      if (!task || busyReview) return;
      const prevRemaining = files.filter((f) => !f.reviewed).length;
      const nextRemaining = files.reduce((count, f) => {
        const nextVal = f.path === file.path ? reviewed : f.reviewed;
        return nextVal ? count : count + 1;
      }, 0);

      setBusyReview(true);
      try {
        await editTask(task.id, {
          kind: "review",
          path: file.path,
          reviewed,
          comments: file.comments,
        });
      } catch (err) {
        reportError(err);
        return;
      } finally {
        setBusyReview(false);
      }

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
    [busyReview, editTask, files, finishReview, reportError, selectFile, showReview, task],
  );

  const openComposer = useCallback(
    (anchorKey: string, line: DiffCodeLine) => {
      setComposer({
        anchorKey,
        line,
        sideLabel: lineLabel(line),
        text: "",
        editingIndex: null,
        error: null,
      });
    },
    [],
  );

  const openEditComposer = useCallback(
    (anchorKey: string, line: DiffCodeLine, index: number, comment: Comment) => {
      setComposer({
        anchorKey,
        line,
        sideLabel: `编辑 · ${lineLabel(line)}`,
        text: comment.text,
        editingIndex: index,
        error: null,
      });
    },
    [],
  );

  const saveComment = useCallback(async () => {
    if (!task || !activeFile || !composer || savingComment) return;
    const text = composer.text.trim();
    if (!text) return;

    const { line, editingIndex } = composer;
    let nextComments: Comment[];
    if (editingIndex !== null && activeFile.comments[editingIndex]) {
      const existing = activeFile.comments[editingIndex];
      nextComments = activeFile.comments.map((c, idx) =>
        idx === editingIndex
          ? { ...existing, text, time: formatCommentTime() }
          : c,
      );
    } else {
      const newComment: Comment = {
        line: line.newLine ?? line.oldLine ?? line.lineIndex + 1,
        old_line: line.oldLine,
        new_line: line.newLine,
        context: line.text.slice(0, 160),
        revision: task.log[0]?.sha ?? task.branch ?? "HEAD",
        text,
        time: formatCommentTime(),
      };
      nextComments = [...activeFile.comments, newComment];
    }

    setSavingComment(true);
    setComposer((prev) => (prev ? { ...prev, error: null } : null));
    try {
      await editTask(task.id, {
        kind: "review",
        path: activeFile.path,
        reviewed: activeFile.reviewed,
        comments: nextComments,
      });
      setComposer(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Preserve composer and typed text on IPC failure so work is never lost
      setComposer((prev) => (prev ? { ...prev, error: msg || "保存评论失败" } : null));
      reportError(err);
    } finally {
      setSavingComment(false);
    }
  }, [activeFile, composer, editTask, reportError, savingComment, task]);

  const deleteComment = useCallback(
    async (commentIndex: number) => {
      if (!task || !activeFile) return;
      const targetTaskId = task.id;
      const targetPath = activeFile.path;
      const targetReviewed = activeFile.reviewed;
      const prevComments = [...activeFile.comments];
      const removed = prevComments[commentIndex];
      if (!removed) return;

      const nextComments = prevComments.filter((_, idx) => idx !== commentIndex);
      try {
        await editTask(targetTaskId, {
          kind: "review",
          path: targetPath,
          reviewed: targetReviewed,
          comments: nextComments,
        });
        notify("已删除评论", async () => {
          await editTask(targetTaskId, {
            kind: "review",
            path: targetPath,
            reviewed: targetReviewed,
            comments: prevComments,
          });
        });
      } catch (err) {
        reportError(err);
      }
    },
    [activeFile, editTask, notify, reportError, task],
  );

  const handleSendBack = useCallback(async () => {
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

    if (task.state === "closed") {
      const ok = await confirm(
        "会话已归档",
        "该会话已归档，无法直接继续原会话。是否仍要发送审阅评论？",
        "继续发送",
      );
      if (!ok) return;
    } else if (live(task)) {
      const ok = await confirm(
        "会话正在运行或排队",
        `当前有 ${totalComments} 条审阅评论，发送后将加入该会话的排队队列，结束后自动执行。`,
        "加入排队",
      );
      if (!ok) return;
    }

    const prompt = formatReviewPrompt(files);
    const snapshotByFile = files
      .filter((f) => f.comments.length > 0)
      .map((f) => ({
        path: f.path,
        reviewed: f.reviewed,
        comments: [...f.comments],
      }));
    const targetTaskId = task.id;
    const wasLive = live(task);

    setSending(true);
    try {
      const sendFn = send as (input: SendInput) => Promise<boolean | void>;
      const result = await sendFn({
        task_id: targetTaskId,
        prompt,
        refs: [],
        profile_id: profile.id,
        model,
        effort: task.effort,
        mode: task.mode,
        dir: task.dir,
        conflict: null,
      });

      if (result === false) {
        return;
      }

      // Clear sent comments to prevent duplicate sends; offer Undo to restore them
      let clearFailed = false;
      for (const entry of snapshotByFile) {
        try {
          await editTask(targetTaskId, {
            kind: "review",
            path: entry.path,
            reviewed: entry.reviewed,
            comments: [],
          });
        } catch {
          clearFailed = true;
        }
      }

      const restoreComments = async () => {
        for (const entry of snapshotByFile) {
          await editTask(targetTaskId, {
            kind: "review",
            path: entry.path,
            reviewed: entry.reviewed,
            comments: entry.comments,
          });
        }
      };

      if (clearFailed) {
        notify(`已将 ${totalComments} 条评论发回，部分已发送评论未能自动清空`);
      } else {
        notify(
          wasLive
            ? `已将 ${totalComments} 条评论加入排队`
            : `已将 ${totalComments} 条评论发回给 Agent 修改`,
          restoreComments,
        );
      }
      navigate("work");
    } catch (err) {
      reportError(err);
    } finally {
      setSending(false);
    }
  }, [
    confirm,
    editTask,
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
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (hasOpenOverlay()) return;
      if (isInteractiveKeyTarget(e.target)) return;

      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        void setFileReviewed(activeFile, true, true);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        selectByDelta(-1);
      } else if (e.key === " ") {
        e.preventDefault();
        void setFileReviewed(activeFile, !activeFile.reviewed, false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFile, files.length, selectByDelta, setFileReviewed, task]);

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
            <Loader kind="done" size={52} />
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
  const diffError = diffErrors[diffKey] ?? null;
  const remaining = files.length - reviewedCount;
  const primaryLabel =
    remaining === 0 || (remaining === 1 && !activeFile.reviewed)
      ? "完成审阅"
      : "审阅并继续";
  const activeSelected = isFileSelected(activeFile);

  const handleFileKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    idxInFiltered: number,
  ) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const nextIdx =
        (idxInFiltered + delta + filteredFiles.length) % filteredFiles.length;
      const nextFile = filteredFiles[nextIdx];
      if (!nextFile) return;
      showReview(nextFile.path);
      const nextRow = fileRowRefs.current.get(nextFile.path);
      const btn = nextRow?.querySelector<HTMLButtonElement>(".rv-file-btn");
      btn?.focus();
    }
  };

  const renderCommentBlock = (
    comment: Comment,
    index: number,
    anchorLine: DiffCodeLine,
    badge?: string,
  ) => {
    if (
      composer?.editingIndex === index &&
      composer.line.key === anchorLine.key
    ) {
      return (
        <CommentComposer
          key={`edit-${anchorLine.key}-${index}`}
          label={composer.sideLabel}
          value={composer.text}
          saving={savingComment}
          error={composer.error}
          submitLabel="保存修改"
          onChange={(text) =>
            setComposer((prev) => (prev ? { ...prev, text } : null))
          }
          onSave={() => void saveComment()}
          onCancel={() => setComposer(null)}
        />
      );
    }
    return (
      <CommentCard
        key={`${anchorLine.key}-c-${index}`}
        comment={comment}
        lineBadge={badge}
        onEdit={() =>
          openEditComposer(anchorLine.key, anchorLine, index, comment)
        }
        onDelete={() => void deleteComment(index)}
      />
    );
  };

  const hasRename = Boolean(
    diffMeta.renamedFrom &&
      diffMeta.renamedTo &&
      diffMeta.renamedFrom !== diffMeta.renamedTo,
  );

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

      <div className="list rv-list" aria-label="变更文件">
        <div className="fhead">
          <span>文件</span>
          <span className="sp" />
          <span>
            已审阅 {reviewedCount}/{files.length}
          </span>
        </div>

        <div className="rv-list-controls">
          <input
            type="search"
            className="tinput rv-search"
            aria-label="筛选变更文件"
            placeholder="搜索文件路径…"
            value={fileQuery}
            onChange={(e) => setFileQuery(e.target.value)}
          />
          <div className="seg2 rv-filter-bar" role="tablist" aria-label="文件筛选">
            <button
              type="button"
              role="tab"
              aria-selected={fileFilter === "all"}
              className={fileFilter === "all" ? "on" : ""}
              onClick={() => setFileFilter("all")}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={fileFilter === "unreviewed"}
              className={fileFilter === "unreviewed" ? "on" : ""}
              onClick={() => setFileFilter("unreviewed")}
            >
              未审
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={fileFilter === "commented"}
              className={fileFilter === "commented" ? "on" : ""}
              onClick={() => setFileFilter("commented")}
            >
              有批注
            </button>
          </div>
        </div>

        <div className="rv-list-scroll" role="list">
          {filteredFiles.length === 0 ? (
            <div className="rv-list-empty">
              <span>没有匹配筛选条件的文件</span>
              <button
                type="button"
                className="btn sec"
                onClick={() => {
                  setFileFilter("all");
                  setFileQuery("");
                }}
              >
                清除筛选
              </button>
            </div>
          ) : (
            filteredFiles.map((file, idx) => {
              const { name, dir } = splitPath(file.path);
              const isActive = file.path === activeFile.path;
              return (
                <div
                  key={file.path}
                  ref={(el) => {
                    if (el) fileRowRefs.current.set(file.path, el);
                    else fileRowRefs.current.delete(file.path);
                  }}
                  role="listitem"
                  className={`frow ${isActive ? "act" : ""}`}
                >
                  <button
                    type="button"
                    aria-label={file.reviewed ? `取消已审阅 ${name}` : `标记已审阅 ${name}`}
                    aria-pressed={file.reviewed}
                    className={`cb ${file.reviewed ? "on" : ""}`}
                    onClick={() => void setFileReviewed(file, !file.reviewed, false)}
                  />
                  <button
                    type="button"
                    className="rv-file-btn"
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => showReview(file.path)}
                    onKeyDown={(e) => handleFileKeyDown(e, idx)}
                  >
                    <span className="fn" title={file.path}>
                      {name}
                    </span>
                    {dir ? <small title={dir}>{dir}</small> : null}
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
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      <div
        className={`dpane rv-dpane ${mode === "sbs" ? "sbsmode" : ""}`}
        id="dpane"
      >
        <div className="dtitle">
          <b title={activeFile.path}>{activeFile.path}</b>
          <span className="rv-title-stats">
            <span className="rv-ok">+{activeFile.plus}</span>
            <span className="rv-bad">−{activeFile.minus}</span>
          </span>
          {diffMeta.binary ? <span className="rv-meta-badge">二进制</span> : null}
          {hasRename ? (
            <span
              className="rv-meta-badge"
              title={`${diffMeta.renamedFrom} → ${diffMeta.renamedTo}`}
            >
              重命名自 {splitPath(diffMeta.renamedFrom!).name}
            </span>
          ) : null}
          {diffMeta.newFile || activeFile.kind === "A" ? (
            <span className="rv-meta-badge">新文件</span>
          ) : null}
          {diffMeta.deletedFile || activeFile.kind === "D" ? (
            <span className="rv-meta-badge">已删除</span>
          ) : null}
          {diffMeta.modeChange && entries.length === 0 ? (
            <span className="rv-meta-badge">仅权限变更</span>
          ) : null}
          {isLoadingDiff ? (
            <span className="mut rv-diff-loading">
              <Loader kind="reading" size={13} />
              读取中…
            </span>
          ) : null}
          <span className="sp" />
          <button
            type="button"
            className={`rv-stage-btn ${activeSelected ? "on" : ""}`}
            aria-pressed={activeSelected}
            title="标记是否在下次提交时包含该文件"
            onClick={() => toggleFileSelected(activeFile)}
          >
            <span className={`cb ${activeSelected ? "on" : ""}`} aria-hidden="true" />
            <span>纳入提交</span>
          </button>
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
            disabled={activeFilteredIdx === -1 && files.length <= 1}
            onClick={() => selectByDelta(-1)}
          >
            <Icon name="chev" />
          </button>
          <button
            type="button"
            className="ib"
            title="下一个文件 · J"
            aria-label="下一个文件"
            disabled={activeFilteredIdx === -1 && files.length <= 1}
            onClick={() => selectByDelta(1)}
          >
            <Icon name="chev" />
          </button>
        </div>

        {diffError ? (
          <div className="rv-error-notice">
            <b>无法加载 diff</b>
            <span>{diffError}</span>
            <button
              type="button"
              className="btn sec"
              onClick={() => retryLoadDiff(diffKey)}
            >
              <Icon name="retry" size={13} />
              重试
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div className="rv-empty-diff">
            {isLoadingDiff ? (
              <>
                <Loader kind="reading" size={20} />
                <span>正在加载 diff…</span>
              </>
            ) : diffMeta.binary
                ? "二进制文件变更（不支持文本 diff 预览）"
                : diffMeta.modeChange
                  ? "仅文件权限发生变化，无文本差异"
                  : "暂无 diff 内容"}
          </div>
        ) : mode === "uni" ? (
          <div className="uni">
            <div className="rv-uni-inner">
              {entries.map((entry) => {
                if (entry.kind === "hunk") {
                  return (
                    <div key={entry.key} className="hunk">
                      {entry.text}
                    </div>
                  );
                }
                if (entry.kind === "binary") {
                  return (
                    <div key={entry.key} className="rv-binary-notice">
                      <Icon name="file" size={18} />
                      <span>{entry.text}</span>
                    </div>
                  );
                }
                const lineComments = commentsByLineKey.get(entry.key) ?? [];
                const showComposer =
                  composer?.editingIndex === null &&
                  composer.anchorKey === entry.key;
                const sign =
                  entry.kind === "add" ? "+" : entry.kind === "del" ? "-" : "";

                return (
                  <div key={entry.key}>
                    <div
                      className={`dline ${entry.kind === "add" ? "add" : entry.kind === "del" ? "del" : ""}`}
                    >
                      <button
                        type="button"
                        className="rv-ln"
                        title="点击添加行内评论"
                        aria-label={`在 ${lineLabel(entry)} 添加评论`}
                        onClick={() => openComposer(entry.key, entry)}
                      >
                        {entry.oldLine ?? ""}
                      </button>
                      <button
                        type="button"
                        className="rv-ln"
                        title="点击添加行内评论"
                        aria-label={`在 ${lineLabel(entry)} 添加评论`}
                        onClick={() => openComposer(entry.key, entry)}
                      >
                        {entry.newLine ?? ""}
                      </button>
                      <b>{sign}</b>
                      <HighlightedCode
                        text={entry.text}
                        filePath={activeFile.path}
                      />
                    </div>
                    {lineComments.map(({ comment, index }) =>
                      renderCommentBlock(comment, index, entry),
                    )}
                    {showComposer && composer ? (
                      <CommentComposer
                        label={composer.sideLabel}
                        value={composer.text}
                        saving={savingComment}
                        error={composer.error}
                        submitLabel="添加评论"
                        onChange={(text) =>
                          setComposer((prev) =>
                            prev ? { ...prev, text } : null,
                          )
                        }
                        onSave={() => void saveComment()}
                        onCancel={() => setComposer(null)}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="sbs">
            <div className="rv-sbs-inner">
              {sbsRows.map((row) => {
                if (row.kind === "hunk") {
                  return (
                    <div key={row.key} className="hunk">
                      {row.text}
                    </div>
                  );
                }
                if (row.kind === "binary") {
                  return (
                    <div key={row.key} className="rv-binary-notice">
                      <Icon name="file" size={18} />
                      <span>{row.text}</span>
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
                    anchorLine: left!,
                    badge:
                      left && right && left.key !== right.key
                        ? `旧 L${left.oldLine ?? ""}`
                        : undefined,
                  })),
                  ...rightComments.map((item) => ({
                    ...item,
                    anchorLine: right!,
                    badge:
                      left && right && left.key !== right.key
                        ? `新 L${right.newLine ?? ""}`
                        : undefined,
                  })),
                ];
                const showComposer =
                  composer?.editingIndex === null &&
                  composer.anchorKey === row.key;

                return (
                  <div key={row.key}>
                    <div className="sr">
                      {left ? (
                        <div
                          className={`sc ${left.kind === "del" ? "del" : left.kind === "add" ? "add" : ""}`}
                        >
                          <button
                            type="button"
                            className="rv-ln"
                            title="点击添加行内评论"
                            aria-label={`在 ${lineLabel(left)} 添加评论`}
                            onClick={() => openComposer(row.key, left)}
                          >
                            {left.oldLine ?? ""}
                          </button>
                          <HighlightedCode
                            text={left.text}
                            filePath={activeFile.path}
                          />
                        </div>
                      ) : (
                        <div className="sc empty">
                          <span className="rv-ln-empty" />
                          <span className="rv-code" />
                        </div>
                      )}
                      {right ? (
                        <div
                          className={`sc ${right.kind === "add" ? "add" : right.kind === "del" ? "del" : ""}`}
                        >
                          <button
                            type="button"
                            className="rv-ln"
                            title="点击添加行内评论"
                            aria-label={`在 ${lineLabel(right)} 添加评论`}
                            onClick={() => openComposer(row.key, right)}
                          >
                            {right.newLine ?? ""}
                          </button>
                          <HighlightedCode
                            text={right.text}
                            filePath={activeFile.path}
                          />
                        </div>
                      ) : (
                        <div className="sc empty">
                          <span className="rv-ln-empty" />
                          <span className="rv-code" />
                        </div>
                      )}
                    </div>
                    {rowComments.map(({ comment, index, anchorLine, badge }) =>
                      renderCommentBlock(comment, index, anchorLine, badge),
                    )}
                    {showComposer && composer ? (
                      <CommentComposer
                        label={composer.sideLabel}
                        value={composer.text}
                        saving={savingComment}
                        error={composer.error}
                        submitLabel="添加评论"
                        onChange={(text) =>
                          setComposer((prev) =>
                            prev ? { ...prev, text } : null,
                          )
                        }
                        onSave={() => void saveComment()}
                        onCancel={() => setComposer(null)}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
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
                onEdit={() =>
                  openEditComposer(
                    `unmatched-${index}`,
                    {
                      kind: "ctx",
                      oldLine: comment.old_line,
                      newLine: comment.new_line,
                      text: comment.context,
                      lineIndex: Math.max(0, comment.line - 1),
                      key: `unmatched-${index}`,
                    },
                    index,
                    comment,
                  )
                }
                onDelete={() => void deleteComment(index)}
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
            onClick={() => void handleSendBack()}
          >
            {sending && <Loader kind="sonnet" size={13} />}
            {sending ? "发送中…" : "发回给 Agent 修改"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn ghost"
          disabled={busyReview}
          onClick={() =>
            void setFileReviewed(activeFile, !activeFile.reviewed, false)
          }
        >
          {activeFile.reviewed ? "取消已审阅" : "标记已审阅"} <kbd>Space</kbd>
        </button>
        <button
          type="button"
          className="btn pri"
          disabled={busyReview}
          onClick={() => void setFileReviewed(activeFile, true, true)}
        >
          {primaryLabel}{" "}
          <kbd style={{ color: "inherit", opacity: 0.7 }}>J</kbd>
        </button>
      </div>
    </section>
  );
}

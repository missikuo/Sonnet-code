import { TSelect } from "../../components/tahoeui/sonnet/TSelect";
import { TButton, TInput, TTextarea } from "../../components/tahoeui/sonnet/controls";
import {durationMs} from "../../styles/tokens";
import { MiddleEllipsis, Segmented, hasOpenOverlay } from "../../components/ui";
import { profileModels } from "../../ipc/accounts";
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
import { EmptyArt } from "../../components/illustrations/Illustrations";
import { desktop, type Comment, type FileChange, type GitCommit, type GitFileAction, type GitReviewScope, type SendInput } from "../../ipc";
import { quote } from "../../ipc/excerpts";
import { isTauri } from "@tauri-apps/api/core";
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
import "../../styles/pages.css";
import "./review.css";

export interface ReviewExtras {
  onLoadDiff?: (taskId: string, path: string, turnId?: string) => Promise<string>;
  onRefreshGit?: (taskId: string) => Promise<void>;
  onToggleSelect?: (taskId: string, path: string, selected: boolean) => void;
}

type DiffMode = "uni" | "sbs";
type FileFilter = "all" | "unreviewed" | "commented";
const ROWS_PER_PAGE = 400;

interface ComposerState {
  anchorKey: string;
  line: DiffCodeLine;
  sideLabel: string;
  text: string;
  editingIndex: number | null;
  error: string | null;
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

function stemTailLength(stem: string): number {
  let hasWide = false;
  for (let i = 0; i < stem.length; i += 1) {
    if (stem.charCodeAt(i) > 0xff) {
      hasWide = true;
      break;
    }
  }
  const budget = hasWide ? 9 : 12;
  let units = 0;
  let count = 0;
  for (let i = stem.length - 1; i >= 0; i -= 1) {
    const width = stem.charCodeAt(i) > 0xff ? 2 : 1;
    if (count > 0 && units + width > budget) break;
    units += width;
    count += 1;
  }
  return count;
}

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
        {comment.sent_at && <span>已发回</span>}
        <span className="sp" />
        <TButton
          type="button"
          variant="ghost" size="compact" className="rv-cmt-act"
          onClick={onEdit}
        >
          编辑
        </TButton>
        <TButton
          type="button"
          variant="ghost" size="compact" className="rv-cmt-act"
          onClick={onDelete}
        >
          删除
        </TButton>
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
      <TTextarea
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
        <TButton
          type="button"
          variant="ghost" size="compact"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </TButton>
        <TButton
          type="button"
          variant="primary" size="compact"
          disabled={!value.trim() || saving}
          onClick={onSave}
        >
          {saving && <Loader kind="coding" size={13} />}
          {saving ? "保存中…" : submitLabel}
        </TButton>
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
    reviewTurnId,
    showInspector,
    navigate,
    editTask,
    send,
    confirm,
    notify,
    reportError,
    onLoadDiff,
    onRefreshGit,
    onToggleSelect,
  } = props;

  const historicalIndex = task?.turns.findIndex((turn) => turn.id === reviewTurnId) ?? -1;
  const historicalTurn = historicalIndex >= 0 ? task?.turns[historicalIndex] : undefined;
  const [rangeKind, setRangeKind] = useState<"default" | "turn" | "session" | "commit" | "checkpoints">("default");
  const [commit, setCommit] = useState("");
  const [fromTurn, setFromTurn] = useState("");
  const [toTurn, setToTurn] = useState("");
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [rangeResult, setRangeResult] = useState<{ key: string; files: FileChange[]; error?: string }>();
  const comparison = useMemo<GitReviewScope | null>(() => {
    if (rangeKind === "turn" && fromTurn) return { kind: "turn", turn_id: fromTurn };
    if (rangeKind === "session") return { kind: "session" };
    if (rangeKind === "commit" && commit) return { kind: "commit", commit };
    if (rangeKind === "checkpoints" && fromTurn && toTurn) return { kind: "checkpoints", from_turn: fromTurn, to_turn: toTurn };
    return null;
  }, [rangeKind, commit, fromTurn, toTurn]);
  const historical = Boolean(reviewTurnId) || rangeKind !== "default";
  const rangeKey = comparison ? JSON.stringify([task?.id, comparison]) : "";
  const currentRange = rangeResult?.key === rangeKey ? rangeResult : undefined;
  const files = rangeKind !== "default"
    ? (currentRange?.files ?? [])
    : (reviewTurnId ? historicalTurn?.changed_files : task?.files) ?? [];
  const showReview = useCallback(
    (path?: string) => props.showReview(path, reviewTurnId ?? undefined),
    [props.showReview, reviewTurnId],
  );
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
  const [page, setPage] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [acting, setActing] = useState(false);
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
  const preview = activeFile?.hunks.join("\n") ?? "";
  const revisionHeader = preview.match(/^index [0-9a-f]+\.\.[0-9a-f]+.*$/m)?.[0];
  const revision = `git:${revisionHeader ?? preview.slice(0, 240)}`;
  const diffKey = `${task?.id}::${rangeKey || historicalTurn?.id || "current"}::${activeFile?.path}::${revision}::${ignoreWhitespace}`;
  const needsPatch = ignoreWhitespace || !preview || preview.includes("(diff 已截断，超过 128 KB)");
  const editGit = Boolean(task && isTauri() && !historical && !live(task) && task.state !== "closed");

  const applyGitAction = async (action: GitFileAction) => {
    if (!task || !activeFile || !editGit || acting) return;
    setActing(true);
    try {
      if ((action.kind === "restore" || action.kind === "restore_hunk") && !(await confirm(
        action.kind === "restore" ? "恢复文件" : "恢复差异块",
        `将清除 ${activeFile.path} 中所选范围的未暂存修改。`,
        "恢复",
      ))) return;
      await desktop.gitFileAction(task.id, activeFile.path, preview, action);
      await props.refreshTask(task.id);
    } catch (error) {
      reportError(error);
    } finally {
      setActing(false);
    }
  };

  const renderHunkActions = (header: string) => editGit && !ignoreWhitespace && header.startsWith("@@ ") && (
    <span className="rv-hunk-actions">
      <TButton type="button" variant="ghost" size="compact" disabled={acting} onClick={() => void applyGitAction({ kind: "stage_hunk", header })}>暂存此块</TButton>
      <TButton type="button" variant="ghost" size="compact" disabled={acting} onClick={() => void applyGitAction({ kind: "restore_hunk", header })}>恢复此块</TButton>
    </span>
  );

  useEffect(() => {
    setRangeKind("default");
    setCommit("");
    setFromTurn("");
    setToTurn("");
    setCommits([]);
  }, [task?.id, reviewTurnId]);

  useEffect(() => {
    if (!task || !comparison || !isTauri()) return;
    let active = true;
    void desktop.gitReviewFiles(task.id, comparison).then(
      (files) => { if (active) setRangeResult({ key: rangeKey, files }); },
      (error: unknown) => { if (active) setRangeResult({ key: rangeKey, files: [], error: String(error) }); },
    );
    return () => { active = false; };
  }, [task?.id, comparison, rangeKey]);

  useEffect(() => {
    if (!task || rangeKind !== "commit" || !isTauri()) return;
    let active = true;
    void desktop.gitHistory(task.id).then(
      (items) => { if (active) setCommits(items); },
      (error: unknown) => { if (active) reportError(error); },
    );
    return () => { active = false; };
  }, [task?.id, rangeKind, reportError]);

  useEffect(() => {
    if (!task || historical || !onRefreshGit || !isTauri()) return;
    const id = task.id;
    let pending = false;
    const refresh = () => {
      if (pending || document.hidden) return;
      pending = true;
      void onRefreshGit(id).catch(() => undefined).finally(() => { pending = false; });
    };
    refresh();
    const interval = window.setInterval(refresh, durationMs.reviewRefresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [task?.id, historical, onRefreshGit]);

  const refreshGit = async () => {
    if (!task || !onRefreshGit || refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshGit(task.id);
      loadedKeysRef.current.clear();
      setLoadedDiffs({});
      setDiffErrors({});
      setRetryToken((token) => token + 1);
    } catch (error) {
      reportError(error);
    } finally {
      setRefreshing(false);
    }
  };

  const activeFilteredIdx = useMemo(() => {
    if (!activeFile) return -1;
    return filteredFiles.findIndex((f) => f.path === activeFile.path);
  }, [activeFile, filteredFiles]);

  // Reset inline composer when switching task or file
  useEffect(() => {
    setComposer(null);
    setPage(0);
  }, [diffKey]);

  // Reset filter query when switching task
  useEffect(() => {
    setFileQuery("");
    setFileFilter("all");
  }, [task?.id, historicalTurn?.id, rangeKey]);

  // Keep active file visible in the filtered list
  useEffect(() => {
    if (!activeFile) return;
    const el = fileRowRefs.current.get(activeFile.path);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeFile?.path]);

  // Fetch diff via optional callback when active file has empty hunks (retryable on error)
  useEffect(() => {
    if (!task || !activeFile || !onLoadDiff) return;
    if (!needsPatch) return;
    const key = diffKey;
    if (loadedKeysRef.current.has(key)) return;
    if (inflightKeysRef.current.has(key)) return;
    if (diffErrors[key]) return;

    let cancelled = false;
    inflightKeysRef.current.add(key);
    setLoadingDiffKey(key);
    const scope: GitReviewScope = comparison ?? (historicalTurn
      ? { kind: "turn", turn_id: historicalTurn.id }
      : { kind: "working" });
    const load = isTauri() && (ignoreWhitespace || comparison)
      ? desktop.gitReviewDiff(task.id, activeFile.path, scope, ignoreWhitespace)
      : onLoadDiff(task.id, activeFile.path, historicalTurn?.id);
    void load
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
  }, [task?.id, activeFile?.path, onLoadDiff, diffKey, diffErrors, retryToken, needsPatch, historicalTurn?.id, comparison, ignoreWhitespace]);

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
    const fetched = loadedDiffs[diffKey];
    return fetched !== undefined ? [fetched] : ignoreWhitespace ? [] : activeFile.hunks;
  }, [task, activeFile, diffKey, loadedDiffs, ignoreWhitespace]);

  const diffMeta = useMemo(
    () => parseDiffMeta(effectiveHunks),
    [effectiveHunks],
  );
  const entries = useMemo(
    () => parseUnifiedDiff(effectiveHunks),
    [effectiveHunks],
  );
  const sbsRows = useMemo(() => pairSideBySide(entries), [entries]);
  const pageCount = Math.max(1, Math.ceil((mode === "sbs" ? sbsRows.length : entries.length) / ROWS_PER_PAGE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * ROWS_PER_PAGE;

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
      const validRevision = !comment.revision.startsWith("git:") || comment.revision === revision;
      const recovered = validRevision ? [] : codeLines.filter((line) =>
        comment.context.length > 0 && line.text.slice(0, 160) === comment.context
        && (comment.old_line !== null) === (line.oldLine !== null)
        && (comment.new_line !== null) === (line.newLine !== null));
      const target = validRevision
        ? codeLines.find((line) => commentMatchesLine(comment, line))
        : recovered.length === 1 ? recovered[0] : undefined;
      if (target) {
        const list = map.get(target.key);
        if (list) list.push({ comment, index });
        else map.set(target.key, [{ comment, index }]);
      } else {
        unmatched.push({ comment, index });
      }
    });

    return { commentsByLineKey: map, unmatchedComments: unmatched };
  }, [activeFile, codeLines, revision]);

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
  const pendingComments = useMemo(() => files.flatMap((file) => file.comments
    .filter((comment) => !comment.sent_at && comment.text.trim())
    .map(({ time, text, revision }) => ({ path: file.path, time, text, revision }))), [files]);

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
      if (!task || busyReview || historical) return;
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
    [busyReview, editTask, files, finishReview, historical, reportError, selectFile, showReview, task],
  );

  const openComposer = useCallback(
    (anchorKey: string, line: DiffCodeLine) => {
      if (historical) return;
      setComposer({
        anchorKey,
        line,
        sideLabel: lineLabel(line),
        text: "",
        editingIndex: null,
        error: null,
      });
    },
    [historical],
  );

  const handleQuoteLine = useCallback(
    async (entry: DiffCodeLine) => {
      if (!task || !activeFile) return;
      const lineNo = entry.newLine ?? entry.oldLine ?? 0;
      const sideText =
        entry.kind === "add"
          ? "新增行"
          : entry.kind === "del"
            ? "删除前"
            : "上下文";
      const scopeLabel =
        historicalIndex >= 0
          ? `第 ${historicalIndex + 1} 轮`
          : comparison?.kind === "commit"
            ? `提交 ${comparison.commit.slice(0, 7)}`
            : comparison?.kind === "turn"
              ? "指定轮次"
              : "历史差异";
      const refRev =
        historicalTurn?.end_snapshot_ref?.slice(0, 7) ??
        historicalTurn?.snapshot_ref?.slice(0, 7) ??
        (comparison?.kind === "commit" ? comparison.commit.slice(0, 7) : "");
      const name = `${scopeLabel} · ${activeFile.path}:${lineNo}`;
      const header = refRev
        ? `${scopeLabel}（${refRev}） · ${activeFile.path}:${lineNo}（${sideText}）`
        : `${scopeLabel} · ${activeFile.path}:${lineNo}（${sideText}）`;
      try {
        await quote(props, task, name, `${header}\n${entry.text}`, task);
      } catch (err) {
        reportError(err);
      }
    },
    [activeFile, comparison, historicalIndex, historicalTurn, props, reportError, task],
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
          ? { ...existing, text, time: formatCommentTime(), sent_at: undefined }
          : c,
      );
    } else {
      const newComment: Comment = {
        line: line.newLine ?? line.oldLine ?? line.lineIndex + 1,
        old_line: line.oldLine,
        new_line: line.newLine,
        context: line.text.slice(0, 160),
        revision,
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
  }, [activeFile, composer, editTask, reportError, revision, savingComment, task]);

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
    if (!task || pendingComments.length === 0 || sending) return;
    const profile = snapshot.profiles.find((p) => p.id === task.profile_id);
    if (!profile) {
      notify("请先连接一个账号再发回修改");
      return;
    }
    const model = task.model ?? profileModels(profile)[0]?.id;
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
        `当前有 ${pendingComments.length} 条审阅评论，发送后将加入该会话的排队队列，结束后自动执行。`,
        "加入排队",
      );
      if (!ok) return;
    }

    const prompt = formatReviewPrompt(files);
    const targetTaskId = task.id;
    const wasLive = live(task);

    setSending(true);
    try {
      const sendFn = send as (input: SendInput, mode: "queue") => Promise<boolean | void>;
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
      }, "queue");

      if (result === false) {
        return;
      }

      try {
        await editTask(targetTaskId, { kind: "review_sent", comments: pendingComments });
        notify(
          wasLive
            ? `已将 ${pendingComments.length} 条评论加入排队`
            : `已将 ${pendingComments.length} 条评论发回给 Agent 修改`,
        );
      } catch {
        notify(`已发送 ${pendingComments.length} 条评论，写入发回状态失败`);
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
    pendingComments,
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

  const checkpoints = task?.turns.filter((turn) => turn.snapshot_ref) ?? [];
  // 「最后一轮」= 最近一个有文件改动的轮次，直接复用按轮次审阅（turn.changed_files / turn 范围 diff），不另造数据
  const lastChangedTurn = task
    ? [...task.turns].reverse().find((turn) => turn.changed_files.length > 0)
    : undefined;
  const lastChangedIndex = lastChangedTurn && task ? task.turns.indexOf(lastChangedTurn) : -1;
  type SourceKey = "default" | "last" | "session" | "other";
  const source: SourceKey =
    rangeKind === "session"
      ? "session"
      : rangeKind !== "default"
        ? "other"
        : reviewTurnId
          ? reviewTurnId === lastChangedTurn?.id
            ? "last"
            : "other"
          : "default";
  const pickSource = (next: SourceKey) => {
    if (!task) return;
    if (next === "default") {
      setRangeKind("default");
      if (reviewTurnId) props.showReview();
    } else if (next === "last") {
      if (!lastChangedTurn) return;
      setRangeKind("default");
      props.showReview(undefined, lastChangedTurn.id);
    } else if (next === "session") {
      if (reviewTurnId) props.showReview();
      setRangeKind("session");
    }
  };
  const sourceOptions: Array<{ key: SourceKey; label: string; title: string; disabled?: boolean }> = [
    { key: "default", label: "未提交", title: "工作区相对 HEAD 的未提交改动" },
    {
      key: "last",
      label: "最后一轮",
      title: lastChangedTurn
        ? `第 ${lastChangedIndex + 1} 轮 · ${lastChangedTurn.changed_files.length} 个文件`
        : "还没有产生文件改动的轮次",
      disabled: !lastChangedTurn,
    },
  ];
  if (isTauri()) {
    sourceOptions.push({ key: "session", label: "全会话", title: "本会话开始以来的全部改动" });
  }
  const scopeControls = task ? (
    <div className="rv-scope-controls">
      <Segmented label="变更来源">
        {sourceOptions.map((option) => (
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            key={option.key}
            type="button"
            role="radio"
            aria-checked={source === option.key}
            className={source === option.key ? "on" : ""}
            disabled={option.disabled}
            data-tip={option.title}
            onClick={() => pickSource(option.key)}
          >
            {option.label}
          </TButton>
        ))}
      </Segmented>
      {isTauri() && (
        <TSelect
          aria-label="其他差异范围"
          className={source === "other" ? "on" : ""}
          value={source === "other" ? (rangeKind === "default" ? "turn" : rangeKind) : ""}
          onChange={(event) => {
            const next = event.target.value as typeof rangeKind;
            setRangeKind(next);
            if (next === "checkpoints") {
              setFromTurn(checkpoints[0]?.id ?? "");
              setToTurn(checkpoints.at(-1)?.id ?? "");
            } else if (next === "turn") {
              setFromTurn(reviewTurnId ?? task.turns.at(-1)?.id ?? "");
            }
          }}
        >
          <option value="" disabled>
            更多范围…
          </option>
          <option value="turn">指定轮次</option>
          <option value="commit">指定提交</option>
          <option value="checkpoints">两个转折点</option>
        </TSelect>
      )}
      {source === "other" && (rangeKind === "turn" || (rangeKind === "default" && reviewTurnId)) && (
        <TSelect aria-label="对话轮次" value={rangeKind === "turn" ? fromTurn : reviewTurnId ?? ""} onChange={(event) => {
          if (isTauri()) {
            setRangeKind("turn");
            setFromTurn(event.target.value);
          } else {
            props.showReview(undefined, event.target.value);
          }
        }}>
          <option value="" disabled>选择轮次</option>
          {task.turns.map((turn, index) => <option value={turn.id} key={turn.id}>第 {index + 1} 轮 · {turn.prompt.slice(0, 28)}</option>)}
        </TSelect>
      )}
      {isTauri() && rangeKind === "commit" && <TSelect aria-label="提交" value={commit} onChange={(event) => setCommit(event.target.value)}>
        <option value="">选择提交</option>
        {commits.map((item) => <option value={item.id} key={item.id}>{item.id.slice(0, 7)} · {item.subject}</option>)}
      </TSelect>}
      {isTauri() && rangeKind === "checkpoints" && [
        { label: "起始转折点", value: fromTurn, set: setFromTurn },
        { label: "结束转折点", value: toTurn, set: setToTurn },
      ].map(({ label, value, set }) => (
        <TSelect key={label} aria-label={label} value={value} onChange={(event) => set(event.target.value)}>
          <option value="" disabled>{label}</option>
          {checkpoints.map((turn) => <option value={turn.id} key={turn.id}>{turn.prompt.slice(0, 36)}</option>)}
        </TSelect>
      ))}
    </div>
  ) : null;

  if (!task || files.length === 0 || !activeFile) {
    return (
      <section className="view show" id="v-review">
        <div className="vhead">
          <h1>代码审阅</h1>
          {task ? <p>{task.title}</p> : null}
          {scopeControls}
          <span className="sp" />
          <div className="acts">
            {task && onRefreshGit && !historical ? (
              <TButton type="button" variant="ghost" size="compact" disabled={refreshing} onClick={() => void refreshGit()}>
                刷新 Git 状态
              </TButton>
            ) : null}
            <TButton
              type="button"
              variant="ghost" size="compact"
              onClick={() => navigate("work")}
            >
              返回对话 <kbd>Esc</kbd>
            </TButton>
          </div>
        </div>
        <div className="emptyblock on">
          <div>
            <EmptyArt slot="review" fallback={<Loader kind="done" size={52} />} />
            <b>{currentRange?.error ? "无法读取差异" : comparison && !currentRange ? "正在读取差异" : task ? "没有待审阅的变更" : "未选择会话"}</b>
            <p>
              {currentRange?.error ?? (reviewTurnId && !historicalTurn && rangeKind === "default"
                ? "该轮次已不可用。"
                : !task ? "从左侧选择一个包含文件改动的会话开始审阅。" : "")}
            </p>
          </div>
        </div>
      </section>
    );
  }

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
        <h1>{rangeKind === "default" && historicalTurn ? `第 ${historicalIndex + 1} 轮变更` : "代码审阅"}</h1>
        <p>
          {task.title}
          <span className="meta-sep" aria-hidden="true">·</span>
          {files.length} 个文件
          <span className="meta-sep" aria-hidden="true">·</span>
          <span className="rv-ok">+{totalPlus}</span>{" "}
          <span className="rv-bad">−{totalMinus}</span>
        </p>
        {scopeControls}
        <span className="sp" />
        <div className="acts">
          {!historical && onRefreshGit ? (
            <TButton type="button" variant="ghost" size="compact" disabled={refreshing} onClick={() => void refreshGit()}>
              刷新 Git 状态
            </TButton>
          ) : null}
          <TButton
            type="button"
            variant="ghost" size="compact"
            onClick={() => navigate("work")}
          >
            返回对话 <kbd>Esc</kbd>
          </TButton>
        </div>
      </div>

      <div className="list rv-list" aria-label="变更文件">
        <div className="fhead">
          <span>文件</span>
          <span className="sp" />
          {isTauri() && <TButton type="button" variant="ghost" size="compact" aria-pressed={ignoreWhitespace}
            onClick={() => setIgnoreWhitespace(!ignoreWhitespace)}>忽略空白</TButton>}
          {!historical && <span>已审阅 {reviewedCount}/{files.length}</span>}
        </div>

        <div className="rv-list-controls">
          {editGit && <div className="rv-file-actions" role="group" aria-label="文件 Git 操作">
            <TButton type="button" variant="ghost" size="compact" disabled={acting} onClick={() => void applyGitAction({ kind: "stage" })}>暂存文件</TButton>
            <TButton type="button" variant="ghost" size="compact" disabled={acting} onClick={() => void applyGitAction({ kind: "unstage" })}>取消暂存</TButton>
            <TButton type="button" variant="ghost" size="compact" disabled={acting} onClick={() => void applyGitAction({ kind: "restore" })}>恢复文件</TButton>
          </div>}

          <TInput
            type="search"
            className="rv-search"
            aria-label="筛选变更文件"
            placeholder="搜索文件路径…"
            value={fileQuery}
            onChange={(e) => setFileQuery(e.target.value)}
          />
          {!historical && <Segmented label="文件筛选" className="rv-filter-bar">
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              role="radio"
              aria-checked={fileFilter === "all"}
              className={fileFilter === "all" ? "on" : ""}
              onClick={() => setFileFilter("all")}
            >
              全部
            </TButton>
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              role="radio"
              aria-checked={fileFilter === "unreviewed"}
              className={fileFilter === "unreviewed" ? "on" : ""}
              onClick={() => setFileFilter("unreviewed")}
            >
              未审
            </TButton>
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              role="radio"
              aria-checked={fileFilter === "commented"}
              className={fileFilter === "commented" ? "on" : ""}
              onClick={() => setFileFilter("commented")}
            >
              有批注
            </TButton>
          </Segmented>}
        </div>

        <div className="rv-list-scroll" role="list">
          {filteredFiles.length === 0 ? (
            <div className="rv-list-empty">
              <span>没有匹配筛选条件的文件</span>
              <TButton
                type="button"
                variant="secondary" size="compact"
                onClick={() => {
                  setFileFilter("all");
                  setFileQuery("");
                }}
              >
                清除筛选
              </TButton>
            </div>
          ) : (
            filteredFiles.map((file, idx) => {
              const { name, dir } = splitPath(file.path);
              const extensionAt = name.indexOf(".", 1);
              const stem = extensionAt < 0 ? name : name.slice(0, extensionAt);
              const extension = extensionAt < 0 ? "" : name.slice(extensionAt);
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
                  {!historical && <TButton variant="ghost" size="compact" data-layout="sonnet"
                    type="button"
                    aria-label={file.reviewed ? `取消已审阅 ${name}` : `标记已审阅 ${name}`}
                    aria-pressed={file.reviewed}
                    className={`cb ${file.reviewed ? "on" : ""}`}
                    onClick={() => void setFileReviewed(file, !file.reviewed, false)}
                  />}
                  <TButton variant="ghost" size="compact" data-layout="sonnet"
                    type="button"
                    className="rv-file-btn"
                    aria-label={`${file.path} ${file.kind} +${file.plus} −${file.minus}${file.comments.length > 0 ? ` ${file.comments.length} 条评论` : ""}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => showReview(file.path)}
                    onKeyDown={(e) => handleFileKeyDown(e, idx)}
                  >
                    <span className="fn" data-tip={file.path}>
                      <MiddleEllipsis className="rv-file-stem" text={stem} tailLength={stemTailLength(stem)} />
                      {extension && <MiddleEllipsis className="rv-file-extension" text={extension} tailLength={6} />}
                    </span>
                    {dir ? <small data-tip={file.path}><MiddleEllipsis text={dir} /></small> : null}
                    {file.comments.length > 0 ? (
                      <span className="cc" data-tip={`${file.comments.length} 条评论`}>
                        <Icon name="comment" />
                        {file.comments.length}
                      </span>
                    ) : null}
                    <span className="rv-stats">
                      <span className="rv-ok">+{file.plus}</span>
                      <span className="rv-bad">−{file.minus}</span>
                    </span>
                    <em className={file.kind}>{file.kind}</em>
                  </TButton>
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
        <div className="rv-diff-card">
        <div className="dtitle">
          <b><MiddleEllipsis text={activeFile.path} /></b>
          <span className="rv-title-stats">
            <span className="rv-ok">+{activeFile.plus}</span>
            <span className="rv-bad">−{activeFile.minus}</span>
          </span>
          {diffMeta.binary ? <span className="rv-meta-badge">二进制</span> : null}
          {hasRename ? (
            <span
              className="rv-meta-badge"
              data-tip={`${diffMeta.renamedFrom} → ${diffMeta.renamedTo}`}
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
          {!historical && <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`rv-stage-btn ${activeSelected ? "on" : ""}`}
            aria-pressed={activeSelected}
            data-tip="标记是否在下次提交时包含该文件"
            onClick={() => toggleFileSelected(activeFile)}
          >
            <span className={`cb ${activeSelected ? "on" : ""}`} aria-hidden="true" />
            <span>纳入提交</span>
          </TButton>}
          <Segmented label="视图切换">
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              role="radio"
              aria-checked={mode === "uni"}
              className={mode === "uni" ? "on" : ""}
              onClick={() => setMode("uni")}
            >
              统一
            </TButton>
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              role="radio"
              aria-checked={mode === "sbs"}
              className={mode === "sbs" ? "on" : ""}
              onClick={() => setMode("sbs")}
            >
              并排
            </TButton>
          </Segmented>
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            data-tip="上一个文件 · K"
            aria-label="上一个文件"
            data-flip=""
            disabled={activeFilteredIdx === -1 && files.length <= 1}
            onClick={() => selectByDelta(-1)}
          >
            <Icon name="chev" />
          </TButton>
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            data-tip="下一个文件 · J"
            aria-label="下一个文件"
            disabled={activeFilteredIdx === -1 && files.length <= 1}
            onClick={() => selectByDelta(1)}
          >
            <Icon name="chev" />
          </TButton>
        </div>

        {diffError ? (
          <div className="rv-error-notice">
            <b>无法加载 diff</b>
            <span>{diffError}</span>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => retryLoadDiff(diffKey)}
            >
              <Icon name="retry" size={13} />
              重试
            </TButton>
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
              {entries.slice(pageStart, pageStart + ROWS_PER_PAGE).map((entry) => {
                if (entry.kind === "hunk") {
                  return (
                    <div key={entry.key} className="hunk">
                      {entry.text}
                      {renderHunkActions(entry.text)}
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
                      <TButton variant="ghost" size="compact" data-layout="sonnet"
                        type="button"
                        className="rv-ln"
                        data-tip="点击添加行内评论"
                        disabled={historical}
                        aria-label={`在 ${lineLabel(entry)} 添加评论`}
                        onClick={() => openComposer(entry.key, entry)}
                      >
                        {entry.oldLine ?? ""}
                      </TButton>
                      <TButton variant="ghost" size="compact" data-layout="sonnet"
                        type="button"
                        className="rv-ln"
                        data-tip="点击添加行内评论"
                        disabled={historical}
                        aria-label={`在 ${lineLabel(entry)} 添加评论`}
                        onClick={() => openComposer(entry.key, entry)}
                      >
                        {entry.newLine ?? ""}
                      </TButton>
                      <b>{sign}</b>
                      <HighlightedCode
                        text={entry.text}
                        filePath={activeFile.path}
                      />
                      {historical && (
                        <TButton variant="ghost" size="compact" data-layout="sonnet"
                          type="button"
                          className="rv-quote-btn"
                          aria-label={`引用 ${lineLabel(entry)} 到草稿`}
                          onClick={() => void handleQuoteLine(entry)}
                        >
                          引用到草稿
                        </TButton>
                      )}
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
              {sbsRows.slice(pageStart, pageStart + ROWS_PER_PAGE).map((row) => {
                if (row.kind === "hunk") {
                  return (
                    <div key={row.key} className="hunk">
                      {row.text}
                      {renderHunkActions(row.text)}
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
                          <TButton variant="ghost" size="compact" data-layout="sonnet"
                            type="button"
                            className="rv-ln"
                            data-tip="点击添加行内评论"
                            aria-label={`在 ${lineLabel(left)} 添加评论`}
                            disabled={historical}
                            onClick={() => openComposer(row.key, left)}
                          >
                            {left.oldLine ?? ""}
                          </TButton>
                          <HighlightedCode
                            text={left.text}
                            filePath={activeFile.path}
                          />
                          {historical && (
                            <TButton variant="ghost" size="compact" data-layout="sonnet"
                              type="button"
                              className="rv-quote-btn"
                              aria-label={`引用 ${lineLabel(left)} 到草稿`}
                              onClick={() => void handleQuoteLine(left)}
                            >
                              引用
                            </TButton>
                          )}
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
                          <TButton variant="ghost" size="compact" data-layout="sonnet"
                            type="button"
                            className="rv-ln"
                            data-tip="点击添加行内评论"
                            aria-label={`在 ${lineLabel(right)} 添加评论`}
                            disabled={historical}
                            onClick={() => openComposer(row.key, right)}
                          >
                            {right.newLine ?? ""}
                          </TButton>
                          <HighlightedCode
                            text={right.text}
                            filePath={activeFile.path}
                          />
                          {historical && (
                            <TButton variant="ghost" size="compact" data-layout="sonnet"
                              type="button"
                              className="rv-quote-btn"
                              aria-label={`引用 ${lineLabel(right)} 到草稿`}
                              onClick={() => void handleQuoteLine(right)}
                            >
                              引用
                            </TButton>
                          )}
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
        </div>

        {unmatchedComments.length > 0 ? (
          <div className="rv-unmatched">
            <div className="rv-unmatched-head">以下评论的位置已失效</div>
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
        {pageCount > 1 ? (
          <>
            <TButton type="button" variant="ghost" size="compact" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一段</TButton>
            <span>第 {currentPage + 1} / {pageCount} 段</span>
            <TButton type="button" variant="ghost" size="compact" disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)}>下一段</TButton>
          </>
        ) : null}
        {!historical && <>
        <span>
          {remaining > 0 ? `还有 ${remaining} 个文件未审阅` : "本组文件已全部审阅"}{" "}
          · {totalComments} 条评论
        </span>
        <span className="sp" />
        {pendingComments.length > 0 ? (
          <TButton
            type="button"
            variant="secondary" size="compact"
            disabled={sending}
            onClick={() => void handleSendBack()}
          >
            {sending && <Loader kind="sonnet" size={13} />}
            {sending ? "发送中…" : "发回给 Agent 修改"}
          </TButton>
        ) : null}
        <TButton
          type="button"
          variant="ghost" size="compact"
          disabled={busyReview}
          onClick={() =>
            void setFileReviewed(activeFile, !activeFile.reviewed, false)
          }
        >
          {activeFile.reviewed ? "取消已审阅" : "标记已审阅"} <kbd>Space</kbd>
        </TButton>
        <TButton
          type="button"
          variant="primary" size="compact"
          disabled={busyReview}
          onClick={() => void setFileReviewed(activeFile, true, true)}
        >
          {primaryLabel}{" "}
          <kbd className="kbd-hint">J</kbd>
        </TButton>
        </>}
      </div>
    </section>
  );
}

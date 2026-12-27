import { TButton } from "../../components/tahoeui/sonnet/controls";
import {quote} from "../../ipc/excerpts";
import { isTauri } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { hasOpenOverlay } from "../../state/appDefaults";
import { Icon, Loader } from "../../components/visual";
import type { Task } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { FilesDrawer } from "./FilesDrawer";
import type { WorkbenchProps } from "./types";
import {
  basename,
  guessLangFromPath,
  invokeOpenExternal,
  reconstructFileFromHunks,
} from "./utils";

interface CodeSplitProps {
  wb: WorkbenchProps;
  task: Task;
  path: string;
  line?: number | null;
  width: number;
  onWidthChange: (width: number) => void;
}

interface HighlightToken {
  content: string;
  color?: string;
}

type ShikiHighlighter = Awaited<
  ReturnType<typeof import("shiki/core").createHighlighterCore>
>;

type LangLoader = () => Promise<{ default: unknown }>;

const LANG_LOADERS: Record<string, LangLoader> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  go: () => import("shiki/langs/go.mjs"),
};

let highlighterPromise: Promise<ShikiHighlighter> | null = null;
const loadedLangs = new Set<string>();

function getHighlighter(): Promise<ShikiHighlighter> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, dark, light] =
        await Promise.all([
          import("shiki/core"),
          import("shiki/engine/javascript"),
          import("shiki/themes/github-dark.mjs"),
          import("shiki/themes/github-light.mjs"),
        ]);
      return createHighlighterCore({
        themes: [dark.default, light.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })().catch((err) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

const VIRTUALIZE_LINE_THRESHOLD = 300;
const RANGE_PAGE_SIZE = 500;
const MIN_WIDTH = 320;
const MAX_WIDTH = 760;

export function CodeSplit({ wb, task, path, line, width, onWidthChange }: CodeSplitProps) {
  const [wrap, setWrap] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(() => !path);
  const [content, setContent] = useState<string>("");
  const [startLine, setStartLine] = useState(1);
  const [totalLines, setTotalLines] = useState(0);
  const [isBinary, setIsBinary] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [tokens, setTokens] = useState<HighlightToken[][] | null>(null);
  const [limit, setLimit] = useState(MAX_WIDTH);
  const panelWidth = Math.min(width, limit);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!path) setDrawerOpen(true);
  }, [path]);

  useLayoutEffect(() => {
    const work = panelRef.current?.closest<HTMLElement>('#v-work');
    if (!work) return;
    const measure = () => {
      const style = getComputedStyle(work);
      const available = work.clientWidth - parseFloat(style.columnGap) - parseFloat(style.getPropertyValue('--chat-min'));
      setLimit(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(available))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(work);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!drawerOpen || !path) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || hasOpenOverlay()) return;
      event.preventDefault();
      setDrawerOpen(false);
      panelRef.current?.querySelector<HTMLButtonElement>('.ctabs .ib')?.focus();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [drawerOpen, path]);

  // Only recompute preview hunk string when the specific active path changes
  const matchedFile = task.files.find((f) => f.path === path);
  const previewHunkText = useMemo(
    () => (matchedFile ? matchedFile.hunks.join("\n") : ""),
    [matchedFile],
  );
  const previewHunkRef = useRef(previewHunkText);
  previewHunkRef.current = previewHunkText;

  const canReadDirect = Boolean(wb.onReadFile) || isTauri();

  useEffect(() => {
    if (!path) {
      setContent("");
      setStartLine(1);
      setTotalLines(0);
      setIsBinary(false);
      setStatus("ready");
      setErrorMsg("");
      setTokens(null);
      return;
    }

    let cancelled = false;
    setStatus("loading");
    setErrorMsg("");
    setTokens(null);
    setIsBinary(false);

    const initialStart = line && line > RANGE_PAGE_SIZE ? Math.max(1, line - 40) : 1;

    const load = async () => {
      try {
        if (isTauri()) {
          const range = await desktop.readFileRange(
            task.id,
            path,
            initialStart,
            RANGE_PAGE_SIZE,
          );
          if (!cancelled) {
            setStartLine(range.start_line);
            setTotalLines(range.total_lines);
            setIsBinary(range.is_binary);
            setContent(range.text.replace(/\r\n/g, "\n"));
            setStatus("ready");
          }
          return;
        }
        if (wb.onReadFile) {
          const text = await wb.onReadFile(task.id, path);
          if (!cancelled) {
            const normalized = text.replace(/\r\n/g, "\n");
            setStartLine(1);
            setTotalLines(normalized ? normalized.split("\n").length : 0);
            setContent(normalized);
            setStatus("ready");
          }
          return;
        }
        if (previewHunkRef.current) {
          if (!cancelled) {
            const normalized = reconstructFileFromHunks({
              path,
              kind: "M",
              plus: 0,
              minus: 0,
              hunks: [previewHunkRef.current],
              selected: false,
              reviewed: false,
              comments: [],
            }).replace(/\r\n/g, "\n");
            setStartLine(1);
            setTotalLines(normalized ? normalized.split("\n").length : 0);
            setContent(normalized);
            setStatus("ready");
          }
          return;
        }
        if (!cancelled) {
          setContent("");
          setStatus("error");
          setErrorMsg("当前环境无法读取完整文件内容。");
        }
      } catch (err) {
        if (!cancelled) {
          setContent("");
          setStatus("error");
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [canReadDirect, line, path, task.id, wb.onReadFile, canReadDirect ? "" : previewHunkText]);

  useEffect(() => {
    if (status !== "ready" || !content) {
      setTokens(null);
      return;
    }
    let cancelled = false;
    const lang = guessLangFromPath(path);
    const loader = LANG_LOADERS[lang];

    if (!loader) {
      setTokens(null);
      return;
    }

    const highlight = async () => {
      try {
        const hl = await getHighlighter();
        if (!loadedLangs.has(lang)) {
          const mod = await loader();
          await hl.loadLanguage(mod.default as Parameters<typeof hl.loadLanguage>[0]);
          loadedLangs.add(lang);
        }
        const result = hl.codeToTokens(content, {
          lang,
          themes: { light: "github-light", dark: "github-dark" },
          defaultColor: "light-dark()",
        });
        if (!cancelled) {
          setTokens(
            result.tokens.map((line) =>
              line.map((t) => ({ content: t.content, color: t.htmlStyle?.color })),
            ),
          );
        }
      } catch {
        if (!cancelled) {
          setTokens(null);
        }
      }
    };

    void highlight();
    return () => {
      cancelled = true;
    };
  }, [content, path, status]);

  useEffect(() => {
    const endDrag = () => {
      if (!dragStartRef.current) return;
      dragStartRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    const onMove = (e: MouseEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      const delta = start.x - e.clientX;
      const clamped = Math.max(MIN_WIDTH, Math.min(limit, start.width + delta));
      onWidthChange(clamped);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);
    return () => {
      endDrag();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("blur", endDrag);
    };
  }, [limit, onWidthChange]);

  const lines = useMemo(
    () => (content ? content.split("\n") : []),
    [content],
  );
  const loadedEndLine = startLine + lines.length - 1;
  const hasMoreLines = isTauri() && !isBinary && totalLines > loadedEndLine;
  const shouldVirtualize = !wrap && lines.length > VIRTUALIZE_LINE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? lines.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 23,
    overscan: 24,
  });

  useEffect(() => {
    if (status !== "ready" || !line || lines.length === 0) return;
    const relIdx = line - startLine;
    if (relIdx < 0 || relIdx >= lines.length) return;
    requestAnimationFrame(() => {
      if (shouldVirtualize) {
        virtualizer.scrollToIndex(relIdx, { align: "center" });
      } else {
        const el = scrollRef.current?.querySelector<HTMLElement>(
          `[data-ln="${line}"]`,
        );
        el?.scrollIntoView({ block: "center" });
      }
    });
  }, [line, lines.length, shouldVirtualize, startLine, status, virtualizer]);

  const handleLoadMoreLines = async () => {
    if (!isTauri() || loadingMore || !hasMoreLines) return;
    setLoadingMore(true);
    try {
      const next = await desktop.readFileRange(
        task.id,
        path,
        loadedEndLine + 1,
        RANGE_PAGE_SIZE,
      );
      setTotalLines(next.total_lines);
      if (next.text) {
        setContent((prev) => `${prev}\n${next.text.replace(/\r\n/g, "\n")}`);
      }
    } catch (err) {
      wb.reportError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleDragKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next = panelWidth;
    if (e.key === "ArrowLeft") next = Math.min(limit, panelWidth + 24);
    else if (e.key === "ArrowRight") next = Math.max(MIN_WIDTH, panelWidth - 24);
    else if (e.key === "Home") next = MIN_WIDTH;
    else if (e.key === "End") next = limit;
    else if (e.key === "Enter") next = 420;
    else return;
    e.preventDefault();
    onWidthChange(next);
  };

  const handleCopyPath = () => {
    void navigator.clipboard
      .writeText(path)
      .then(() => wb.notify("已复制文件路径"))
      .catch(wb.reportError);
  };

  const renderLine = (idx: number) => {
    const lineNo = startLine + idx;
    const lineText = lines[idx] ?? "";
    const tokenLine = tokens?.[idx];
    return (
      <>
        <i>{lineNo}</i>
        <span className="wb-ln-text">
          {tokenLine && tokenLine.length > 0
            ? tokenLine.map((tok, ti) => (
                <span
                  key={ti}
                  style={tok.color ? { color: tok.color } : undefined}
                >
                  {tok.content}
                </span>
              ))
            : lineText || " "}
        </span>
      </>
    );
  };

  return (
    <div className="codecol" id="codecol" ref={panelRef}>
      <div
        className="drag"
        id="drag"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整代码分栏宽度"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={limit}
        aria-valuenow={Math.round(panelWidth)}
        onKeyDown={handleDragKeyDown}
        onDoubleClick={() => onWidthChange(420)}
        data-tip="拖动调整代码分栏，双击恢复默认宽度"
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const current =
            panelRef.current?.getBoundingClientRect().width ?? panelWidth;
          dragStartRef.current = { x: e.clientX, width: current };
          document.body.style.userSelect = "none";
          document.body.style.cursor = "col-resize";
        }}
      />
      <div className="ctabs">
        <TButton variant="ghost" size="compact" data-layout="sonnet"
          type="button"
          className={`ib ${drawerOpen ? "on" : ""}`.trim()}
          aria-label="文件浏览与内容搜索"
          aria-expanded={drawerOpen}
          data-tip="文件浏览与内容搜索"
          onClick={() => setDrawerOpen((v) => !v)}
        >
          <Icon name="folder" />
        </TButton>
        <span className="tab act" data-tip={path || undefined}>
          <span>{path ? basename(path) : "浏览文件"}</span>
        </span>
        <span className="sp" />
        {path && (
          <>
            <TButton type="button" variant="ghost" size="compact" onMouseDown={event=>event.preventDefault()} onClick={()=>{
              const sel=window.getSelection();
              if(!sel?.rangeCount||sel.isCollapsed)return wb.notify("请在文件中选中代码");
              const range=sel.getRangeAt(0);
              const rows=Array.from(panelRef.current?.querySelectorAll(".wb-ln-text")??[]).filter(node=>range.intersectsNode(node));
              if(!rows.length)return wb.notify("请在文件中选中代码");
              const start=rows[0].previousElementSibling?.textContent;
              const end=rows.at(-1)?.previousElementSibling?.textContent;
              const text=rows.map(row=>{
                const slice=document.createRange();
                slice.selectNodeContents(row);
                if(row.contains(range.startContainer))slice.setStart(range.startContainer,range.startOffset);
                if(row.contains(range.endContainer))slice.setEnd(range.endContainer,range.endOffset);
                return slice.toString();
              }).join("\n");
              void quote(wb,task,path+" L"+start+"–"+end,text).catch(wb.reportError);
            }}>引用选区</TButton>
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="复制文件路径"
              data-tip="复制文件路径"
              onClick={handleCopyPath}
            >
              <Icon name="copy" />
            </TButton>
            <TButton
              type="button"
              variant="ghost" size="icon-compact"
              aria-label="在外部编辑器中打开"
              data-tip="在外部编辑器中打开"
              onClick={() => void invokeOpenExternal(wb, task.id, "editor", path, line ?? undefined)}
            >
              <Icon name="edit" />
            </TButton>
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              type="button"
              className={`ib ${wrap ? "on" : ""}`.trim()}
              aria-pressed={wrap}
              aria-label={wrap ? "不换行" : "自动换行"}
              data-tip={wrap ? "不换行" : "自动换行"}
              onClick={() => setWrap((w) => !w)}
            >
              <Icon name="wrap" />
            </TButton>
          </>
        )}
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          aria-label="关闭代码分栏"
          data-tip="关闭代码分栏 · Esc"
          onClick={() => wb.showCode(null)}
        >
          <Icon name="x" />
        </TButton>
      </div>
      <div className="cpane show">
        {drawerOpen && (
          <FilesDrawer
            task={task}
            workspace={wb.workspace}
            activePath={path}
            onSelectFile={(nextPath, nextLine) => {
              wb.showCode(nextPath, nextLine ?? null);
            }}
          />
        )}
        {!path ? (
          <div className="wb-code-note">从上方目录或内容搜索中选择文件打开</div>
        ) : (
          <>
            <div className="cpath">
              {path} · 只读
              {status === "ready" && !isBinary
                ? ` · ${totalLines > 0 ? `共 ${totalLines} 行` : `${lines.length} 行`}${startLine > 1 ? `（从第 ${startLine} 行起）` : ""}`
                : ""}
            </div>
            {status === "loading" && (
              <div className="wb-code-note">
                <Loader kind="reading" size={14} />
                <span>正在读取文件…</span>
              </div>
            )}
            {status === "error" && (
              <div className="wb-code-note">{errorMsg || "读取失败"}</div>
            )}
            {status === "ready" && isBinary && (
              <div className="wb-code-note">二进制文件，无法在文本视图中预览。</div>
            )}
            {status === "ready" && !isBinary && (
              <div
                ref={scrollRef}
                className={`src ${wrap ? "wrap" : ""}`.trim()}
              >
                {lines.length === 0 ? (
                  <div className="wb-code-note">文件为空</div>
                ) : shouldVirtualize ? (
                  <div
                    className="wb-code-vlist"
                    style={{ height: `${virtualizer.getTotalSize()}px` }}
                  >
                    {virtualizer.getVirtualItems().map((row) => {
                      const lineNo = startLine + row.index;
                      return (
                        <div
                          key={row.index}
                          data-ln={lineNo}
                          className={`ln wb-code-vitem ${line === lineNo ? "wb-ln-hl" : ""}`.trim()}
                          style={{ transform: `translateY(${row.start}px)` }}
                        >
                          {renderLine(row.index)}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  lines.map((_, idx) => {
                    const lineNo = startLine + idx;
                    return (
                      <div
                        className={`ln ${line === lineNo ? "wb-ln-hl" : ""}`.trim()}
                        data-ln={lineNo}
                        key={idx}
                      >
                        {renderLine(idx)}
                      </div>
                    );
                  })
                )}
                {hasMoreLines && (
                  <div className="wb-code-more">
                    <TButton
                      type="button"
                      variant="secondary" size="compact"
                      disabled={loadingMore}
                      onClick={() => void handleLoadMoreLines()}
                    >
                      {loadingMore && <Loader kind="reading" size={12} />}
                      <span>
                        加载更多（已显示 {loadedEndLine} / {totalLines} 行）
                      </span>
                    </TButton>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

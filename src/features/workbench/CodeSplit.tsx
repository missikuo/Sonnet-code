import {quote} from "../../ipc/excerpts";
import { isTauri } from "@tauri-apps/api/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon, Loader } from "../../components/visual";
import type { Task } from "../../ipc";
import { desktop } from "../../ipc/desktop";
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
const MIN_WIDTH = 320;
const MAX_WIDTH = 760;

export function CodeSplit({ wb, task, path, onWidthChange }: CodeSplitProps) {
  const [wrap, setWrap] = useState(false);
  const [content, setContent] = useState<string>("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [tokens, setTokens] = useState<HighlightToken[][] | null>(null);
  const [panelWidth, setPanelWidth] = useState(420);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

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
    let cancelled = false;
    setStatus("loading");
    setErrorMsg("");
    setTokens(null);

    const load = async () => {
      try {
        if (wb.onReadFile) {
          const text = await wb.onReadFile(task.id, path);
          if (!cancelled) {
            setContent(text.replace(/\r\n/g, "\n"));
            setStatus("ready");
          }
          return;
        }
        if (isTauri()) {
          const text = await desktop.readFile(task.id, path);
          if (!cancelled) {
            setContent(text.replace(/\r\n/g, "\n"));
            setStatus("ready");
          }
          return;
        }
        if (previewHunkRef.current) {
          if (!cancelled) {
            setContent(
              reconstructFileFromHunks({
                path,
                kind: "M",
                plus: 0,
                minus: 0,
                hunks: [previewHunkRef.current],
                selected: false,
                reviewed: false,
                comments: [],
              }).replace(/\r\n/g, "\n"),
            );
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
  }, [canReadDirect, path, task.id, wb.onReadFile, canReadDirect ? "" : previewHunkText]);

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
      const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, start.width + delta));
      setPanelWidth(clamped);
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
  }, [onWidthChange]);

  const lines = useMemo(
    () => (content ? content.split("\n") : []),
    [content],
  );
  const shouldVirtualize = !wrap && lines.length > VIRTUALIZE_LINE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? lines.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 23,
    overscan: 24,
  });

  const handleDragKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next = panelWidth;
    if (e.key === "ArrowLeft") next = Math.min(MAX_WIDTH, panelWidth + 24);
    else if (e.key === "ArrowRight") next = Math.max(MIN_WIDTH, panelWidth - 24);
    else if (e.key === "Home") next = MIN_WIDTH;
    else if (e.key === "End") next = MAX_WIDTH;
    else return;
    e.preventDefault();
    setPanelWidth(next);
    onWidthChange(next);
  };

  const handleCopyPath = () => {
    void navigator.clipboard
      .writeText(path)
      .then(() => wb.notify("已复制文件路径"))
      .catch(wb.reportError);
  };

  const renderLine = (idx: number) => {
    const line = lines[idx] ?? "";
    const tokenLine = tokens?.[idx];
    return (
      <>
        <i>{idx + 1}</i>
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
            : line || " "}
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
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={Math.round(panelWidth)}
        onKeyDown={handleDragKeyDown}
        onMouseDown={(e) => {
          e.preventDefault();
          const current =
            panelRef.current?.getBoundingClientRect().width ?? panelWidth;
          dragStartRef.current = { x: e.clientX, width: current };
          document.body.style.userSelect = "none";
          document.body.style.cursor = "col-resize";
        }}
      />
      <div className="ctabs">
        <button type="button" className="tab act">
          <span>{basename(path)}</span>
        </button>
        <span className="sp" />
        <button type="button" className="btn ghost" onMouseDown={event=>event.preventDefault()} onClick={()=>{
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
        }}>引用选区</button>
        <button
          type="button"
          className="ib"
          aria-label="复制文件路径"
          data-tip="复制文件路径"
          onClick={handleCopyPath}
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="ib"
          aria-label="在外部编辑器中打开"
          data-tip="在外部编辑器中打开"
          onClick={() => void invokeOpenExternal(wb, task.id, "editor")}
        >
          <Icon name="edit" />
        </button>
        <button
          type="button"
          className={`ib ${wrap ? "on" : ""}`.trim()}
          aria-label={wrap ? "不换行" : "自动换行"}
          data-tip={wrap ? "不换行" : "自动换行"}
          onClick={() => setWrap((w) => !w)}
        >
          <Icon name="wrap" />
        </button>
        <button
          type="button"
          className="ib"
          aria-label="关闭代码分栏"
          data-tip="关闭代码分栏"
          onClick={() => wb.showCode(null)}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="cpane show">
        <div className="cpath">
          {path} · 只读{status === "ready" ? ` · ${lines.length} 行` : ""}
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
        {status === "ready" && (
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
                {virtualizer.getVirtualItems().map((row) => (
                  <div
                    key={row.index}
                    className="ln wb-code-vitem"
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    {renderLine(row.index)}
                  </div>
                ))}
              </div>
            ) : (
              lines.map((_, idx) => (
                <div className="ln" key={idx}>
                  {renderLine(idx)}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

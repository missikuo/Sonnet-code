import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../../components/visual";
import type { Task } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import type { WorkbenchProps } from "./types";
import {
  basename,
  guessLangFromPath,
  reconstructFileFromHunks,
  resolveThemeMode,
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

export function CodeSplit({ wb, task, path, onWidthChange }: CodeSplitProps) {
  const [wrap, setWrap] = useState(false);
  const [content, setContent] = useState<string>("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [tokens, setTokens] = useState<HighlightToken[][] | null>(null);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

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
            setContent(text);
            setStatus("ready");
          }
          return;
        }
        if (isTauri()) {
          const text = await desktop.readFile(task.id, path);
          if (!cancelled) {
            setContent(text);
            setStatus("ready");
          }
          return;
        }
        const matched = task.files.find((f) => f.path === path);
        if (matched && matched.hunks.length > 0) {
          if (!cancelled) {
            setContent(reconstructFileFromHunks(matched));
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
  }, [path, task.files, task.id, wb.onReadFile]);

  useEffect(() => {
    if (status !== "ready" || !content) {
      setTokens(null);
      return;
    }
    let cancelled = false;
    const lang = guessLangFromPath(path);
    const theme = resolveThemeMode() === "light" ? "github-light" : "github-dark";

    const highlight = async () => {
      try {
        const shiki = await import("shiki");
        const isBundled = Object.prototype.hasOwnProperty.call(
          shiki.bundledLanguages,
          lang,
        );
        const result = await shiki.codeToTokens(content, {
          lang: isBundled ? (lang as keyof typeof shiki.bundledLanguages) : "text",
          theme,
        });
        if (!cancelled) {
          setTokens(
            result.tokens.map((line) =>
              line.map((t) => ({ content: t.content, color: t.color })),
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
  }, [content, path, status, wb.snapshot.preferences.theme]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      const delta = start.x - e.clientX;
      const clamped = Math.max(320, Math.min(760, start.width + delta));
      onWidthChange(clamped);
    };
    const onUp = () => {
      dragStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [onWidthChange]);

  const lines = content ? content.split("\n") : [];

  return (
    <div className="codecol" id="codecol" ref={panelRef}>
      <div
        className="drag"
        id="drag"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整代码分栏宽度"
        onMouseDown={(e) => {
          e.preventDefault();
          const current = panelRef.current?.getBoundingClientRect().width ?? 420;
          dragStartRef.current = { x: e.clientX, width: current };
        }}
      />
      <div className="ctabs">
        <button type="button" className="tab act">
          <span>{basename(path)}</span>
        </button>
        <span className="sp" />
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
          <div className="wb-code-note">正在读取文件…</div>
        )}
        {status === "error" && (
          <div className="wb-code-note">{errorMsg || "读取失败"}</div>
        )}
        {status === "ready" && (
          <div className={`src ${wrap ? "wrap" : ""}`.trim()}>
            {lines.length === 0 ? (
              <div className="wb-code-note">文件为空</div>
            ) : (
              lines.map((line, idx) => {
                const tokenLine = tokens?.[idx];
                return (
                  <div className="ln" key={idx}>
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
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}

import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { isTauri } from "@tauri-apps/api/core";
import { MiddleEllipsis, Segmented } from "../../components/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, Loader } from "../../components/visual";
import {
  desktop,
  type ContentMatch,
  type FileEntry,
  type Task,
  type Workspace,
} from "../../ipc";
import { collectKnownFiles } from "./utils";

interface FilesDrawerProps {
  task: Task;
  workspace: Workspace | null;
  activePath: string;
  onSelectFile: (path: string, line?: number) => void;
}

type DrawerMode = "tree" | "search";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesDrawer({
  task,
  workspace,
  activePath,
  onSelectFile,
}: FilesDrawerProps) {
  const tauri = isTauri();
  const [mode, setMode] = useState<DrawerMode>("tree");
  const [dirs, setDirs] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [dirError, setDirError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<ContentMatch[]>([]);
  const [searching, setSearching] = useState(false);
  const searchSeqRef = useRef(0);

  const loadDir = useCallback(
    async (relDir: string) => {
      if (!tauri) return;
      setLoadingDirs((prev) => {
        const next = new Set(prev);
        next.add(relDir);
        return next;
      });
      setDirError(null);
      try {
        const entries = await desktop.listDirEntries(task.id, relDir);
        setDirs((prev) => ({ ...prev, [relDir]: entries }));
      } catch (err) {
        setDirError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(relDir);
          return next;
        });
      }
    },
    [task.id, tauri],
  );

  useEffect(() => {
    setDirs({});
    setExpanded(new Set());
    setMatches([]);
    if (tauri) {
      void loadDir("");
    }
  }, [loadDir, task.id, tauri]);

  useEffect(() => {
    if (mode !== "search" || !tauri) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setMatches([]);
      setSearching(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void desktop
        .searchFileContents(task.id, trimmed, 80)
        .then((res) => {
          if (searchSeqRef.current === seq) {
            setMatches(res);
            setSearching(false);
          }
        })
        .catch(() => {
          if (searchSeqRef.current === seq) {
            setMatches([]);
            setSearching(false);
          }
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [mode, query, task.id, tauri]);

  const toggleDir = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
        if (!dirs[path]) void loadDir(path);
      }
      return next;
    });
  };

  const renderDir = (relDir: string, depth: number) => {
    const entries = dirs[relDir] ?? [];
    if (loadingDirs.has(relDir) && entries.length === 0) {
      return (
        <div
          className="wb-ft-note"
          style={{ paddingLeft: `calc(var(--space-3) + ${depth} * var(--space-4))` }}
        >
          <Loader kind="reading" size={12} />
          <span>加载中…</span>
        </div>
      );
    }
    return entries.map((entry) => {
      const isOpen = expanded.has(entry.path);
      const isActive = !entry.is_dir && entry.path === activePath;
      return (
        <div key={entry.path}>
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`wb-ft-row ${isActive ? "act" : ""}`.trim()}
            style={{ paddingLeft: `calc(var(--space-3) + ${depth} * var(--space-4))` }}
            data-tip={entry.is_dir ? entry.path : `${entry.path} (${formatSize(entry.size)})`}
            onClick={() =>
              entry.is_dir ? toggleDir(entry.path) : onSelectFile(entry.path)
            }
          >
            {entry.is_dir ? (
              <Icon
                name="chev"
                size={11}
                className={`wb-ft-chev ${isOpen ? "open" : ""}`.trim()}
              />
            ) : (
              <Icon name="file" size={12} className="wb-ft-ic" />
            )}
            <span className="wb-t3-trunc">{entry.name}</span>
          </TButton>
          {entry.is_dir && isOpen && renderDir(entry.path, depth + 1)}
        </div>
      );
    });
  };

  const previewFiles = !tauri ? collectKnownFiles(task, workspace) : [];

  return (
    <div className="wb-ft-drawer" role="region" aria-label="文件浏览与内容搜索">
      <div className="wb-ft-head">
        <Segmented label="文件面板模式">
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="radio"
            aria-checked={mode === "tree"}
            className={mode === "tree" ? "on" : ""}
            onClick={() => setMode("tree")}
          >
            目录
          </TButton>
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="radio"
            aria-checked={mode === "search"}
            className={mode === "search" ? "on" : ""}
            onClick={() => setMode("search")}
          >
            搜索
          </TButton>
        </Segmented>
        {mode === "tree" && tauri && (
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            aria-label="刷新目录"
            data-tip="刷新目录"
            onClick={() => void loadDir("")}
          >
            <Icon name="retry" size={13} />
          </TButton>
        )}
      </div>

      {mode === "tree" ? (
        <div className="wb-ft-list">
          {!tauri ? (
            previewFiles.length === 0 ? (
              <div className="wb-ft-note">浏览器预览暂无可列出的文件</div>
            ) : (
              previewFiles.map((path) => (
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  key={path}
                  type="button"
                  className={`wb-ft-row ${path === activePath ? "act" : ""}`.trim()}
                  onClick={() => onSelectFile(path)}
                >
                  <Icon name="file" size={12} className="wb-ft-ic" />
                  <MiddleEllipsis className="wb-t3-trunc" text={path} />
                </TButton>
              ))
            )
          ) : dirError ? (
            <div className="wb-ft-note">{dirError}</div>
          ) : (
            renderDir("", 0)
          )}
        </div>
      ) : (
        <div className="wb-ft-search-pane">
          <div className="field wb-ft-search-box">
            {searching ? (
              <Loader kind="searching" size={12} />
            ) : (
              <Icon name="search" size={12} />
            )}
            <TInput
              placeholder="搜索文件内容（≥2 字）"
              aria-label="搜索文件内容"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="wb-ft-list">
            {!tauri ? (
              <div className="wb-ft-note">内容搜索需要在桌面端运行</div>
            ) : query.trim().length < 2 ? (
              <div className="wb-ft-note">输入至少 2 个字符开始检索</div>
            ) : searching && matches.length === 0 ? (
              <div className="wb-ft-note">正在检索…</div>
            ) : matches.length === 0 ? (
              <div className="wb-ft-note">没有匹配的内容</div>
            ) : (
              matches.map((m, idx) => (
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  key={`${m.path}:${m.line}:${idx}`}
                  type="button"
                  className="wb-ft-match"
                  onClick={() => onSelectFile(m.path, m.line)}
                >
                  <div className="wb-ft-match-path">
                    <MiddleEllipsis className="wb-t3-trunc" text={m.path} />
                    <em className="mono">:{m.line}</em>
                  </div>
                  <div className="wb-ft-match-text">{m.text}</div>
                </TButton>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

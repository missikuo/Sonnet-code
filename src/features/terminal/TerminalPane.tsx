import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import {quote} from "../../ipc/excerpts";
import { isTauri } from "@tauri-apps/api/core";
import {
  desktop,
  type DevServerInfo,
  type ProjectScriptInfo,
  type Task,
} from "../../ipc";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Icon } from "../../components/visual";
import type { ProjectScript, ViewProps } from "../context";
import "./terminal.css";

export interface TerminalExtras {
  onOpen?: (
    taskId: string,
    cwd: string,
    size: { cols: number; rows: number },
    onData: (chunk: string) => void,
    shell?: string,
  ) => Promise<(() => void) | void> | (() => void) | void;
  onWrite?: (taskId: string, data: string) => Promise<void> | void;
  onResize?: (taskId: string, cols: number, rows: number) => Promise<void> | void;
  onClose?: (taskId: string) => Promise<void> | void;
  shellName?: string;
  /** drawer = 主区底部抽屉（默认）；panel = 右侧面板的「终端」标签 */
  placement?: "drawer" | "panel";
}

const SCRIPT_COMMANDS: Record<ProjectScript, string> = {
  dev: "pnpm dev",
  test: "pnpm test",
  build: "pnpm build",
};

function readTerminalTheme(): ITheme {
  // 令牌三层化后旧别名（--bg / --fg / --ok …）已删除，这里改读语义层令牌；
  // 并用探针元素把 var() / color-mix() 解析成 xterm 认得的 rgb()。
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.append(probe);
  const token = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const bg = token("--content");
  const fg = token("--text");
  const fg2 = token("--text-2");
  const muted = token("--text-3");
  const faint = token("--text-4");
  const accent = token("--primary");
  const ok = token("--success");
  const warn = token("--warning-text");
  const bad = token("--error");
  const selection = token("--primary-border");
  probe.remove();

  return {
    background: bg,
    foreground: fg2,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: selection,
    black: bg,
    red: bad,
    green: ok,
    yellow: warn,
    blue: accent,
    magenta: muted,
    cyan: accent,
    white: fg,
    brightBlack: faint,
    brightRed: bad,
    brightGreen: ok,
    brightYellow: warn,
    brightBlue: accent,
    brightMagenta: muted,
    brightCyan: accent,
    brightWhite: fg,
  };
}

/** Approximate terminal column width for CJK/fullwidth characters so backspace cleans both cells. */
function charCellWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x20000
  ) {
    return 2;
  }
  return 1;
}

function eraseLastChar(term: Terminal, ch: string) {
  const w = charCellWidth(ch);
  term.write(w === 2 ? "\b\b  \b\b" : "\b \b");
}

function eraseBuffer(term: Terminal, text: string) {
  for (const ch of Array.from(text).reverse()) {
    eraseLastChar(term, ch);
  }
}

function runPreviewCommand(
  raw: string,
  task: Task | null,
  cwd: string,
): string | null {
  const cmd = raw.trim().toLowerCase();
  if (!cmd) return null;
  if (cmd === "help") {
    return "git status   git diff --stat   git log   ls   pwd   pnpm dev   pnpm test   pnpm build   clear   exit";
  }
  if (cmd === "pwd") {
    return cwd;
  }
  if (cmd === "ls" || cmd === "dir") {
    return "index.html\r\npackage.json\r\nsrc/\r\ntests/\r\nvite.config.ts";
  }
  if (cmd === "git status") {
    if (!task) return "not attached to a task";
    const header = `On branch ${task.branch || "HEAD"}`;
    if (task.files.length === 0) {
      return `${header}\r\nnothing to commit, working tree clean`;
    }
    const items = task.files.map((f) => `  ${f.kind}  ${f.path}`).join("\r\n");
    return `${header}\r\n${items}`;
  }
  if (cmd === "git diff --stat") {
    if (!task || task.files.length === 0) return "No changes";
    return task.files
      .map((f) => `${f.path}  +${f.plus} -${f.minus}`)
      .join("\r\n");
  }
  if (cmd === "git log") {
    if (!task || task.log.length === 0) return "No commits yet";
    return task.log.map((c) => `${c.sha} ${c.message}`).join("\r\n");
  }
  if (cmd === "pnpm test") {
    return "预览终端：未连接真实 PTY。请接入 ade-core ConPTY 以运行测试。";
  }
  if (cmd === "pnpm dev") {
    return "预览终端：未连接真实 PTY。请接入 ade-core ConPTY 以启动开发服务器。";
  }
  if (cmd === "pnpm build") {
    return "预览终端：未连接真实 PTY。请接入 ade-core ConPTY 以执行构建。";
  }
  return "预览终端不执行系统命令。输入 help 查看可用命令。";
}

function ActiveTerminal(props: ViewProps & TerminalExtras): JSX.Element {
  const {
    workspace,
    task,
    script,
    scriptConsumed,
    showTerminal,
    onOpen,
    onWrite,
    onResize,
    shellName = "PowerShell",
  } = props;

  const taskId = task?.id ?? "__workspace__";
  // Do not fabricate worktree directory slugs; core resolves the real worktree root via taskId.
  const cwd = useMemo(() => workspace?.path || ".", [workspace?.path]);
  const promptLabel = useMemo(
    () =>
      task?.dir === "tree" && task.branch
        ? `PS ${task.branch}>`
        : `PS ${cwd}>`,
    [cwd, task?.branch, task?.dir],
  );

  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lineBufRef = useRef<string>("");
  const historyByTaskRef = useRef<Map<string, string[]>>(new Map());
  const historyIdxRef = useRef<number>(-1);
  const lastScriptIdRef = useRef<string | null>(null);
  const pendingScriptRef = useRef<{
    id: string;
    taskId: string;
    name: ProjectScript;
    command?: string;
  } | null>(null);
  const [detectedScripts, setDetectedScripts] = useState<ProjectScriptInfo[]>([]);
  const [devServers, setDevServers] = useState<DevServerInfo[]>([]);
  const detectedScriptsRef = useRef<ProjectScriptInfo[]>([]);
  detectedScriptsRef.current = detectedScripts;
  const [shells, setShells] = useState<string[]>([]);
  const [selectedShell, setSelectedShell] = useState<string | null>(null);
  const [shellSwitchKey, setShellSwitchKey] = useState(0);
  const selectedShellRef = useRef<string | null>(null);
  selectedShellRef.current = selectedShell;

  useEffect(() => {
    if (!isTauri()) {
      setShells([]);
      return;
    }
    let alive = true;
    desktop.terminalShells().then(
      (items) => {
        if (!alive) return;
        setShells(items);
      },
      () => {
        if (alive) setShells([]);
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!isTauri() || !taskId) {
      setDetectedScripts([]);
      setDevServers([]);
      return;
    }
    let alive = true;
    desktop.projectScripts(taskId).then(
      (items) => { if (alive) setDetectedScripts(items); },
      () => { if (alive) setDetectedScripts([]); },
    );
    desktop.detectDevServers(taskId).then(
      (items) => { if (alive) setDevServers(items); },
      () => { if (alive) setDevServers([]); },
    );
    return () => { alive = false; };
  }, [taskId]);
  const ptyActiveRef = useRef<boolean>(false);
  const ptyReadyRef = useRef<boolean>(false);
  const onWriteRef = useRef(onWrite);
  const onResizeRef = useRef(onResize);
  const scriptConsumedRef = useRef(scriptConsumed);
  const taskRef = useRef(task);
  const taskIdRef = useRef(taskId);
  const promptLabelRef = useRef(promptLabel);
  const execPreviewLineRef = useRef<(raw: string) => void>(() => {});
  const handleClearRef = useRef<() => void>(() => {});
  const writePromptRef = useRef<(term: Terminal) => void>(() => {});

  onWriteRef.current = onWrite;
  onResizeRef.current = onResize;
  scriptConsumedRef.current = scriptConsumed;
  taskRef.current = task;
  taskIdRef.current = taskId;
  promptLabelRef.current = promptLabel;

  const [fallbackMode, setFallbackMode] = useState(false);
  const [fallbackLines, setFallbackLines] = useState<string[]>([]);
  const [fallbackInput, setFallbackInput] = useState("");
  const fallbackOutRef = useRef<HTMLPreElement | null>(null);

  const getHistory = useCallback(() => {
    let list = historyByTaskRef.current.get(taskIdRef.current);
    if (!list) {
      list = [];
      historyByTaskRef.current.set(taskIdRef.current, list);
    }
    return list;
  }, []);

  const writePrompt = useCallback((term: Terminal) => {
    term.write(`\r\n\x1b[34m${promptLabelRef.current}\x1b[0m `);
  }, []);

  const handleClear = useCallback(() => {
    lineBufRef.current = "";
    if (fallbackMode) {
      setFallbackLines([]);
      return;
    }
    const term = termRef.current;
    if (!term) return;
    try {
      term.clear();
      if (!ptyActiveRef.current) {
        term.write(`\x1b[34m${promptLabelRef.current}\x1b[0m `);
      }
    } catch {
      // Ignore xterm clear errors in constrained environments
    }
  }, [fallbackMode]);

  const execPreviewLine = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      const lower = trimmed.toLowerCase();

      if (trimmed) {
        const list = getHistory();
        historyByTaskRef.current.set(
          taskIdRef.current,
          [...list.slice(-49), trimmed],
        );
      }
      historyIdxRef.current = -1;

      if (lower === "exit") {
        showTerminal(false);
        return;
      }

      if (lower === "clear" || lower === "cls") {
        handleClear();
        return;
      }

      const output = runPreviewCommand(raw, taskRef.current, cwd);
      const term = termRef.current;
      if (term) {
        term.write("\r\n");
        if (output !== null) {
          term.write(`${output}\r\n`);
        }
        term.write(`\x1b[34m${promptLabelRef.current}\x1b[0m `);
      } else {
        setFallbackLines((prev) => {
          const next = [...prev, `${promptLabelRef.current} ${raw}`];
          if (output !== null) next.push(output.replace(/\r\n/g, "\n"));
          return next;
        });
      }
    },
    [cwd, getHistory, handleClear, showTerminal],
  );

  const feedLocalInput = useCallback((term: Terminal, data: string) => {
    const chars = Array.from(data);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (ch === "\x1b") {
        // Handle Up / Down arrow escape sequences
        const seq = chars.slice(i, i + 3).join("");
        if (seq === "\x1b[A") {
          i += 2;
          const hist = getHistory();
          if (hist.length === 0) continue;
          const nextIdx =
            historyIdxRef.current === -1
              ? hist.length - 1
              : Math.max(0, historyIdxRef.current - 1);
          historyIdxRef.current = nextIdx;
          const prevLine = hist[nextIdx] ?? "";
          eraseBuffer(term, lineBufRef.current);
          lineBufRef.current = prevLine;
          term.write(prevLine);
          continue;
        }
        if (seq === "\x1b[B") {
          i += 2;
          const hist = getHistory();
          if (historyIdxRef.current === -1) continue;
          const nextIdx = historyIdxRef.current + 1;
          eraseBuffer(term, lineBufRef.current);
          if (nextIdx >= hist.length) {
            historyIdxRef.current = -1;
            lineBufRef.current = "";
          } else {
            historyIdxRef.current = nextIdx;
            const nextLine = hist[nextIdx] ?? "";
            lineBufRef.current = nextLine;
            term.write(nextLine);
          }
          continue;
        }
        continue;
      }

      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && chars[i + 1] === "\n") i += 1;
        const line = lineBufRef.current;
        lineBufRef.current = "";
        execPreviewLineRef.current(line);
      } else if (ch === "\x7f" || ch === "\b") {
        const arr = Array.from(lineBufRef.current);
        if (arr.length > 0) {
          const removed = arr.pop()!;
          lineBufRef.current = arr.join("");
          eraseLastChar(term, removed);
        }
      } else if (ch === "\x03") {
        lineBufRef.current = "";
        term.write("^C");
        writePromptRef.current(term);
      } else if (ch === "\x0c") {
        handleClearRef.current();
      } else if (ch >= " ") {
        lineBufRef.current += ch;
        term.write(ch);
      }
    }
  }, [getHistory]);

  const flushPendingScript = useCallback(
    (activeTaskId: string) => {
      const pending = pendingScriptRef.current;
      if (!pending || pending.taskId !== activeTaskId) return;
      const match = detectedScriptsRef.current.find(
        (item) => item.label === pending.name || item.label.endsWith(` ${pending.name}`),
      );
      const cmd = pending.command ?? match?.command ?? SCRIPT_COMMANDS[pending.name];
      if (ptyActiveRef.current) {
        if (!ptyReadyRef.current || !onWriteRef.current) return;
        pendingScriptRef.current = null;
        void Promise.resolve(onWriteRef.current(activeTaskId, `${cmd}\r`)).catch(
          () => {},
        );
        scriptConsumedRef.current(pending.id);
        return;
      }

      pendingScriptRef.current = null;
      const term = termRef.current;
      if (term) {
        term.write(`${cmd}\r\n`);
        const out = runPreviewCommand(cmd, taskRef.current, cwd);
        if (out !== null) term.writeln(out);
        term.write(`\x1b[34m${promptLabelRef.current}\x1b[0m `);
      } else {
        const out = runPreviewCommand(cmd, taskRef.current, cwd);
        setFallbackLines((prev) => {
          const next = [...prev, `${promptLabelRef.current} ${cmd}`];
          if (out !== null) next.push(out.replace(/\r\n/g, "\n"));
          return next;
        });
      }
      scriptConsumedRef.current(pending.id);
    },
    [cwd],
  );

  execPreviewLineRef.current = execPreviewLine;
  handleClearRef.current = handleClear;
  writePromptRef.current = writePrompt;

  // Mount xterm instance lazily and dispose completely when unmounted or switching task
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // Reset per-task editing state on task switch
    lineBufRef.current = "";
    historyIdxRef.current = -1;
    setFallbackInput("");
    setFallbackLines([]);

    let disposed = false;
    let term: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let rafId: number | null = null;
    let ptyCleanup: (() => void) | void;
    ptyActiveRef.current = Boolean(onOpen);
    ptyReadyRef.current = false;

    try {
      const rootStyle = getComputedStyle(document.documentElement);
      // 终端：13px JetBrains Mono，字号取自 --fs-sm token（xterm 只接受数字）
      const fontFamily = rootStyle.getPropertyValue("--mono").trim();
      const fontSize = Number.parseFloat(rootStyle.getPropertyValue("--fs-sm")) || 13;
      term = new Terminal({
        fontFamily,
        fontSize,
        lineHeight: 1.5,
        cursorBlink: true,
        cursorStyle: "bar",
        convertEol: true,
        scrollback: 2000,
        theme: readTerminalTheme(),
      });
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(host);

      // Copy/Paste keyboard shortcuts (Ctrl+C with selection copies; Ctrl+V pastes cleanly)
      const activeTermRef = term;
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c") {
          if (activeTermRef.hasSelection()) {
            const selected = activeTermRef.getSelection();
            if (selected) {
              void navigator.clipboard.writeText(selected).catch(() => {});
            }
            return false;
          }
          return !ev.shiftKey;
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "v") {
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (!text || disposed) return;
              if (ptyActiveRef.current && ptyReadyRef.current && onWriteRef.current) {
                void Promise.resolve(onWriteRef.current(taskId, text)).catch(
                  () => {},
                );
              } else {
                feedLocalInput(activeTermRef, text);
              }
            })
            .catch(() => {});
          return false;
        }
        return true;
      });

      try {
        fitAddon.fit();
      } catch {
        // Headless or zero-size container; ResizeObserver will refit once visible
      }

      termRef.current = term;
      fitRef.current = fitAddon;
      setFallbackMode(false);
      // 打开终端时直接聚焦，避免快捷键弹出后输入仍落到对话输入框
      requestAnimationFrame(() => {
        if (!disposed) term?.focus();
      });
    } catch {
      // Never throw if canvas/font metrics fail in headless environments
      termRef.current = null;
      fitRef.current = null;
      ptyActiveRef.current = false;
      ptyReadyRef.current = false;
      setFallbackMode(true);
      setFallbackLines(taskRef.current?.terminal ?? []);
      flushPendingScript(taskId);
      return;
    }

    const activeTerm = term;
    const activeFit = fitAddon;

    const doFit = () => {
      if (disposed) return;
      try {
        activeFit.fit();
        if (
          ptyReadyRef.current &&
          onResizeRef.current &&
          activeTerm.cols > 0 &&
          activeTerm.rows > 0
        ) {
          void Promise.resolve(
            onResizeRef.current(taskId, activeTerm.cols, activeTerm.rows),
          ).catch(() => {});
        }
      } catch {
        // Ignore fit errors when container is detached or zero-sized
      }
    };

    try {
      resizeObserver = new ResizeObserver(() => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(doFit);
      });
      resizeObserver.observe(host);
    } catch {
      // Ignore if ResizeObserver is unavailable
    }

    try {
      themeObserver = new MutationObserver(() => {
        if (!disposed) {
          activeTerm.options.theme = readTerminalTheme();
        }
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    } catch {
      // Ignore if MutationObserver fails
    }

    const startFallbackGreeting = () => {
      ptyActiveRef.current = false;
      ptyReadyRef.current = false;
      const lines = taskRef.current?.terminal ?? [];
      if (lines.length > 0) {
        for (const line of lines) {
          activeTerm.writeln(line);
        }
      } else {
        activeTerm.writeln(
          "Sonnet 预览终端（未连接 ConPTY）。输入 help 查看可用命令。",
        );
      }
      activeTerm.write(`\x1b[34m${promptLabelRef.current}\x1b[0m `);
      flushPendingScript(taskId);
    };

    if (onOpen) {
      const size = {
        cols: activeTerm.cols || 80,
        rows: activeTerm.rows || 12,
      };
      let wroteChunk = false;
      const shellOverride = selectedShellRef.current ?? undefined;
      if (isTauri() && taskId !== "__workspace__" && shellSwitchKey === 0) {
        void desktop
          .terminalHistory(taskId)
          .then((hist) => {
            if (!disposed && !wroteChunk && hist) {
              try {
                activeTerm.write(hist);
              } catch {
                // Ignore history replay failures
              }
            }
          })
          .catch(() => {});
      }
      void Promise.resolve(
        onOpen(
          taskId,
          cwd,
          size,
          (chunk) => {
            if (!disposed) {
              wroteChunk = true;
              try {
                activeTerm.write(chunk);
              } catch {
                // Ignore write failures during teardown
              }
            }
          },
          shellOverride,
        ),
      )
        .then((cleanup) => {
          if (disposed) {
            if (typeof cleanup === "function") cleanup();
            return;
          }
          ptyCleanup = cleanup;
          ptyReadyRef.current = true;
          flushPendingScript(taskId);
        })
        .catch((err: unknown) => {
          if (disposed) return;
          activeTerm.writeln(`\x1b[31m终端连接失败：${String(err)}\x1b[0m`);
          startFallbackGreeting();
        });
    } else {
      startFallbackGreeting();
    }

    const dataDisposable = activeTerm.onData((data) => {
      if (ptyActiveRef.current && ptyReadyRef.current && onWriteRef.current) {
        void Promise.resolve(onWriteRef.current(taskId, data)).catch(() => {});
        return;
      }
      if (ptyActiveRef.current) return;
      feedLocalInput(activeTerm, data);
    });

    return () => {
      disposed = true;
      ptyReadyRef.current = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      dataDisposable.dispose();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (typeof ptyCleanup === "function") {
        ptyCleanup();
      }
      try {
        activeTerm.dispose();
      } catch {
        // Ignore dispose errors in headless environments
      }
      termRef.current = null;
      fitRef.current = null;
    };
    // We intentionally key terminal lifecycle on taskId + cwd + PTY callbacks + explicit shell switch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, cwd, onOpen, shellSwitchKey]);

  // Queue requested project script (dev / test / build) and run only on matching task once ready
  useEffect(() => {
    if (!script || script.id === lastScriptIdRef.current) return;
    if (script.taskId !== taskId) return;
    lastScriptIdRef.current = script.id;
    pendingScriptRef.current = {
      id: script.id,
      taskId: script.taskId,
      name: script.name,
      command: script.command,
    };
    flushPendingScript(taskId);
  }, [flushPendingScript, script, taskId]);

  useEffect(() => {
    if (fallbackMode && fallbackOutRef.current) {
      fallbackOutRef.current.scrollTop = fallbackOutRef.current.scrollHeight;
    }
  }, [fallbackLines, fallbackMode]);

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const term = termRef.current;
    if (term && term.hasSelection()) {
      const text = term.getSelection();
      if (text) void navigator.clipboard.writeText(text).catch(() => {});
      term.clearSelection();
      return;
    }
    void navigator.clipboard
      .readText()
      .then((text) => {
        if (!text) return;
        if (ptyActiveRef.current && ptyReadyRef.current && onWriteRef.current) {
          void Promise.resolve(onWriteRef.current(taskId, text)).catch(() => {});
        } else if (term) {
          feedLocalInput(term, text);
        } else {
          setFallbackInput((prev) => `${prev}${text}`);
        }
      })
      .catch(() => {});
  };

  const handleFallbackKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = fallbackInput;
      setFallbackInput("");
      execPreviewLine(val);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      showTerminal(false);
    }
  };

  return (
    <div
      className={`term sn-term ${props.placement === "panel" ? "in-panel" : ""}`.trim()}
      id="term"
      role="region"
      aria-label="终端"
    >
      <div className="th">
        <Icon name="term" />
        <b>终端</b>
        {shells.length > 1 && onOpen ? (
          <TButton
            type="button"
            variant="ghost" size="compact" className="sn-term-shell"
            data-tip="切换终端 Shell"
            onClick={(e) => {
              props.menu(
                e.currentTarget,
                shells.map((sh) => ({
                  label: sh,
                  checked: (selectedShell ?? shellName) === sh || selectedShell === sh,
                  run: () => {
                    setSelectedShell(sh);
                    setShellSwitchKey((k) => k + 1);
                  },
                })),
              );
            }}
          >
            <span>{selectedShell ?? shellName}</span>
            <Icon name="down" size={11} />
          </TButton>
        ) : (
          <span>{selectedShell ?? shellName}</span>
        )}
        {!onOpen ? <span className="tag t-queue">预览终端</span> : null}
        {task?.branch ? (
          <span className="sn-term-branch">{task.branch}</span>
        ) : null}
        <span className="sp" />
        {devServers.length > 0 && (
          <TButton
            type="button"
            variant="ghost" size="compact" className="sn-term-shell"
            data-tip={`点击复制 ${devServers[0].url}`}
            onClick={() => {
              void navigator.clipboard
                .writeText(devServers[0].url)
                .then(() => props.notify(`已复制开发地址 ${devServers[0].url}`))
                .catch(() => {});
            }}
          >
            <span className="mono">:{devServers[0].port}</span>
          </TButton>
        )}
        {detectedScripts.length > 0 && (
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            aria-label="运行项目脚本"
            data-tip="运行项目脚本"
            onClick={(e) => {
              props.menu(
                e.currentTarget,
                detectedScripts.map((item) => ({
                  label: `${item.label}`,
                  hint: item.command,
                  run: () => {
                    if (ptyActiveRef.current && ptyReadyRef.current && onWriteRef.current) {
                      void Promise.resolve(onWriteRef.current(taskId, `${item.command}\r`)).catch(() => {});
                    }
                  },
                })),
              );
            }}
          >
            <Icon name="spark" />
          </TButton>
        )}
        {task&&<TButton type="button" variant="ghost" size="icon-compact" aria-label="引用终端选区" data-tip="引用终端选区" onMouseDown={e=>e.preventDefault()} onClick={()=>{
          const text=termRef.current?.getSelection()||window.getSelection()?.toString()||"";
          void quote(props,task,"终端 · "+shellName,text).catch(props.reportError);
        }}><Icon name="clip"/></TButton>}
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          data-tip="清空终端"
          aria-label="清空终端"
          onClick={handleClear}
        >
          <Icon name="trash" />
        </TButton>
        {props.placement !== "panel" && (
          <TButton
            type="button"
            variant="ghost" size="icon-compact"
            data-tip="收起终端 · Ctrl `"
            aria-label="收起终端"
            onClick={() => showTerminal(false)}
          >
            <Icon name="x" />
          </TButton>
        )}
      </div>
      {fallbackMode ? (
        <>
          <pre ref={fallbackOutRef}>{fallbackLines.join("\n")}</pre>
          <div className="ttyrow">
            <em>{promptLabel}</em>
            <TInput
              value={fallbackInput}
              spellCheck={false}
              autoComplete="off"
              placeholder="输入 help 查看可用命令"
              onChange={(e) => setFallbackInput(e.target.value)}
              onKeyDown={handleFallbackKeyDown}
            />
          </div>
        </>
      ) : (
        <div
          className="sn-term-host"
          ref={hostRef}
          onContextMenu={handleContextMenu}
        />
      )}
    </div>
  );
}

export function TerminalPane(props: ViewProps & TerminalExtras): JSX.Element {
  if (!props.terminalOpen) {
    return <></>;
  }
  return <ActiveTerminal {...props} />;
}

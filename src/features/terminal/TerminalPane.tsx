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
} from "react";
import { Icon } from "../../components/visual";
import type { Task } from "../../ipc";
import type { ProjectScript, ViewProps } from "../context";
import "./terminal.css";

export interface TerminalExtras {
  onOpen?: (
    taskId: string,
    cwd: string,
    size: { cols: number; rows: number },
    onData: (chunk: string) => void,
  ) => Promise<(() => void) | void> | (() => void) | void;
  onWrite?: (taskId: string, data: string) => Promise<void> | void;
  onResize?: (taskId: string, cols: number, rows: number) => Promise<void> | void;
  onClose?: (taskId: string) => Promise<void> | void;
  shellName?: string;
}

const SCRIPT_COMMANDS: Record<ProjectScript, string> = {
  dev: "pnpm dev",
  test: "pnpm test",
  build: "pnpm build",
};

function readCssToken(name: string, fallback: string): string {
  try {
    const val = getComputedStyle(document.documentElement)
      .getPropertyValue(name)
      .trim();
    return val || fallback;
  } catch {
    return fallback;
  }
}

function readTerminalTheme(): ITheme {
  const bg = readCssToken("--bg", "#06080c");
  const fg = readCssToken("--fg", "#eceef2");
  const fg2 = readCssToken("--fg2", "#c4c7cf");
  const muted = readCssToken("--muted", "#9a9ea8");
  const faint = readCssToken("--faint", "#737782");
  const accent = readCssToken("--accent", "#7aa8ff");
  const ok = readCssToken("--ok", "#7cc79a");
  const warn = readCssToken("--warn", "#e3a857");
  const bad = readCssToken("--bad", "#e7826f");

  return {
    background: bg,
    foreground: fg2,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: "rgba(122, 168, 255, 0.25)",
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

function runPreviewCommand(raw: string, task: Task | null, cwd: string): string | null {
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
    const header = `On branch ${task.branch}`;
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
    return task.log
      .map((c) => `${c.sha} ${c.message}`)
      .join("\r\n");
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
    onClose,
    shellName = "PowerShell",
  } = props;

  const taskId = task?.id ?? "__workspace__";
  const cwd = useMemo(() => {
    const base = workspace?.path || ".";
    if (task && task.dir === "tree") {
      const slug = task.branch.replace(/[^a-zA-Z0-9_-]/g, "-");
      return `${base}\\.ade-worktrees\\${slug}`;
    }
    return base;
  }, [task, workspace?.path]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lineBufRef = useRef<string>("");
  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const lastScriptIdRef = useRef<string | null>(null);
  const ptyActiveRef = useRef<boolean>(false);
  const onWriteRef = useRef(onWrite);
  const onResizeRef = useRef(onResize);
  const taskRef = useRef(task);
  const execPreviewLineRef = useRef<(raw: string) => void>(() => {});
  const handleClearRef = useRef<() => void>(() => {});
  const writePromptRef = useRef<(term: Terminal) => void>(() => {});

  onWriteRef.current = onWrite;
  onResizeRef.current = onResize;
  taskRef.current = task;

  const [fallbackMode, setFallbackMode] = useState(false);
  const [fallbackLines, setFallbackLines] = useState<string[]>([]);
  const [fallbackInput, setFallbackInput] = useState("");
  const fallbackOutRef = useRef<HTMLPreElement | null>(null);

  const writePrompt = useCallback(
    (term: Terminal) => {
      term.write(`\r\n\x1b[34mPS ${cwd}>\x1b[0m `);
    },
    [cwd],
  );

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
        term.write(`\x1b[34mPS ${cwd}>\x1b[0m `);
      }
    } catch {
      // Ignore xterm clear errors in constrained environments
    }
  }, [cwd, fallbackMode]);

  const execPreviewLine = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      const lower = trimmed.toLowerCase();

      if (trimmed) {
        historyRef.current = [...historyRef.current.slice(-49), trimmed];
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

      const output = runPreviewCommand(raw, task, cwd);
      const term = termRef.current;
      if (term) {
        term.write("\r\n");
        if (output !== null) {
          term.write(`${output}\r\n`);
        }
        term.write(`\x1b[34mPS ${cwd}>\x1b[0m `);
      } else {
        setFallbackLines((prev) => {
          const next = [...prev, `PS ${cwd}> ${raw}`];
          if (output !== null) next.push(output.replace(/\r\n/g, "\n"));
          return next;
        });
      }
    },
    [cwd, handleClear, showTerminal, task],
  );

  execPreviewLineRef.current = execPreviewLine;
  handleClearRef.current = handleClear;
  writePromptRef.current = writePrompt;

  // Mount xterm instance lazily and dispose completely when unmounted or switching task
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let term: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let rafId: number | null = null;
    let ptyCleanup: (() => void) | void;
    ptyActiveRef.current = Boolean(onOpen);

    try {
      const fontFamily = readCssToken(
        "--mono",
        "'JetBrains Mono', Consolas, monospace",
      );
      term = new Terminal({
        fontFamily,
        fontSize: 12,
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

      try {
        fitAddon.fit();
      } catch {
        // Headless or zero-size container; ResizeObserver will refit once visible
      }

      termRef.current = term;
      fitRef.current = fitAddon;
      setFallbackMode(false);
    } catch {
      // Never throw if canvas/font metrics fail in headless environments
      termRef.current = null;
      fitRef.current = null;
      setFallbackMode(true);
      setFallbackLines(task?.terminal ?? []);
      return;
    }

    const activeTerm = term;
    const activeFit = fitAddon;

    const doFit = () => {
      if (disposed) return;
      try {
        activeFit.fit();
        if (onResizeRef.current && activeTerm.cols > 0 && activeTerm.rows > 0) {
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
      const lines = taskRef.current?.terminal ?? [];
      if (lines.length > 0) {
        for (const line of lines) {
          activeTerm.writeln(line);
        }
      } else {
        activeTerm.writeln("Sonnet 预览终端（未连接 ConPTY）。输入 help 查看可用命令。");
      }
      activeTerm.write(`\x1b[34mPS ${cwd}>\x1b[0m `);
    };

    if (onOpen) {
      const size = {
        cols: activeTerm.cols || 80,
        rows: activeTerm.rows || 12,
      };
      void Promise.resolve(
        onOpen(taskId, cwd, size, (chunk) => {
          if (!disposed) {
            try {
              activeTerm.write(chunk);
            } catch {
              // Ignore write failures during teardown
            }
          }
        }),
      )
        .then((cleanup) => {
          if (disposed) {
            if (typeof cleanup === "function") cleanup();
            return;
          }
          ptyCleanup = cleanup;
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
      if (ptyActiveRef.current && onWriteRef.current) {
        void Promise.resolve(onWriteRef.current(taskId, data)).catch(() => {});
        return;
      }

      // Local fallback echo shell line editor
      if (data === "\r" || data === "\n") {
        const line = lineBufRef.current;
        lineBufRef.current = "";
        execPreviewLineRef.current(line);
      } else if (data === "\x7f" || data === "\b") {
        if (lineBufRef.current.length > 0) {
          lineBufRef.current = lineBufRef.current.slice(0, -1);
          activeTerm.write("\b \b");
        }
      } else if (data === "\x03") {
        lineBufRef.current = "";
        activeTerm.write("^C");
        writePromptRef.current(activeTerm);
      } else if (data === "\x0c") {
        handleClearRef.current();
      } else if (data === "\x1b[A") {
        const hist = historyRef.current;
        if (hist.length === 0) return;
        const nextIdx =
          historyIdxRef.current === -1
            ? hist.length - 1
            : Math.max(0, historyIdxRef.current - 1);
        historyIdxRef.current = nextIdx;
        const prevLine = hist[nextIdx] ?? "";
        while (lineBufRef.current.length > 0) {
          activeTerm.write("\b \b");
          lineBufRef.current = lineBufRef.current.slice(0, -1);
        }
        lineBufRef.current = prevLine;
        activeTerm.write(prevLine);
      } else if (data === "\x1b[B") {
        const hist = historyRef.current;
        if (historyIdxRef.current === -1) return;
        const nextIdx = historyIdxRef.current + 1;
        while (lineBufRef.current.length > 0) {
          activeTerm.write("\b \b");
          lineBufRef.current = lineBufRef.current.slice(0, -1);
        }
        if (nextIdx >= hist.length) {
          historyIdxRef.current = -1;
          lineBufRef.current = "";
        } else {
          historyIdxRef.current = nextIdx;
          const nextLine = hist[nextIdx] ?? "";
          lineBufRef.current = nextLine;
          activeTerm.write(nextLine);
        }
      } else if (data >= " ") {
        lineBufRef.current += data;
        activeTerm.write(data);
      }
    });

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      dataDisposable.dispose();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (typeof ptyCleanup === "function") {
        ptyCleanup();
      }
      if (onClose) {
        void Promise.resolve(onClose(taskId)).catch(() => {});
      }
      try {
        activeTerm.dispose();
      } catch {
        // Ignore dispose errors in headless environments
      }
      termRef.current = null;
      fitRef.current = null;
    };
    // We intentionally key terminal lifecycle on taskId + cwd + PTY callbacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, cwd, onOpen, onClose]);

  // Execute requested project script (dev / test / build)
  useEffect(() => {
    if (!script || script.id === lastScriptIdRef.current) return;
    lastScriptIdRef.current = script.id;

    const cmd = SCRIPT_COMMANDS[script.name];
    if (ptyActiveRef.current && onWrite) {
      void Promise.resolve(onWrite(taskId, `${cmd}\r`)).catch(() => {});
    } else if (termRef.current) {
      const term = termRef.current;
      term.write(`${cmd}\r\n`);
      const out = runPreviewCommand(cmd, task, cwd);
      if (out !== null) term.writeln(out);
      term.write(`\x1b[34mPS ${cwd}>\x1b[0m `);
    } else {
      const out = runPreviewCommand(cmd, task, cwd);
      setFallbackLines((prev) => {
        const next = [...prev, `PS ${cwd}> ${cmd}`];
        if (out !== null) next.push(out.replace(/\r\n/g, "\n"));
        return next;
      });
    }

    scriptConsumed(script.id);
  }, [cwd, onWrite, script, scriptConsumed, task, taskId]);

  useEffect(() => {
    if (fallbackMode && fallbackOutRef.current) {
      fallbackOutRef.current.scrollTop = fallbackOutRef.current.scrollHeight;
    }
  }, [fallbackLines, fallbackMode]);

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
    <div className="term sn-term" id="term" role="region" aria-label="终端">
      <div className="th">
        <Icon name="term" />
        <b>终端</b>
        <span>{shellName}</span>
        {!onOpen ? <span className="tag t-queue">预览终端</span> : null}
        {task ? <span>{task.branch}</span> : null}
        <span className="sp" />
        <button
          type="button"
          className="ib"
          title="清空终端"
          aria-label="清空终端"
          onClick={handleClear}
        >
          <Icon name="trash" />
        </button>
        <button
          type="button"
          className="ib"
          title="收起终端 · Ctrl `"
          aria-label="收起终端"
          onClick={() => showTerminal(false)}
        >
          <Icon name="x" />
        </button>
      </div>
      {fallbackMode ? (
        <>
          <pre ref={fallbackOutRef}>{fallbackLines.join("\n")}</pre>
          <div className="ttyrow">
            <em>PS {cwd}&gt;</em>
            <input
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
        <div className="sn-term-host" ref={hostRef} />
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

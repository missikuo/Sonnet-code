import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Icon, ProviderLogo } from "../../components/visual";
import type { ApprovalMode, Reference, Task } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { live, providerNames, type MenuEntry } from "../context";
import type { WorkbenchProps } from "./types";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_META,
  SLASH_COMMANDS,
  collectKnownFiles,
  findProfile,
  nextApprovalMode,
  profileRemainingPct,
  refLabel,
  resolveActiveModel,
} from "./utils";

interface ComposerProps {
  wb: WorkbenchProps;
  task: Task | null;
  big?: boolean;
  draft: string;
  refs: Reference[];
  onDraftChange: (text: string) => void;
  onRefsChange: (refs: Reference[]) => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  onStop?: () => void;
  onOpenModelMenu?: (anchor: HTMLElement) => void;
}

export function openModelPickerMenu(
  wb: WorkbenchProps,
  task: Task | null,
  anchor: HTMLElement,
) {
  const { snapshot } = wb;
  const activeProfileId = task?.profile_id ?? snapshot.profiles[0]?.id ?? null;
  const activeModel = task?.model ?? snapshot.profiles[0]?.models[0] ?? null;

  const entries: MenuEntry[] = [];
  for (const profile of snapshot.profiles) {
    const remaining = profileRemainingPct(snapshot, profile.id);
    const quotaText = remaining === null ? "本地统计" : `剩余 ${remaining}%`;
    entries.push({
      heading: true,
      label: `${providerNames[profile.provider]} · ${profile.label}  ${quotaText}`,
    });
    for (const model of profile.models) {
      entries.push({
        label: model,
        icon: <ProviderLogo provider={profile.provider} size={13} />,
        hint: quotaText,
        checked: profile.id === activeProfileId && model === activeModel,
        run: async () => {
          if (!task) return;
          try {
            await wb.editTask(task.id, {
              kind: "options",
              profile_id: profile.id,
              model,
              mode: task.mode,
              dir: task.dir,
            });
          } catch (err) {
            wb.reportError(err);
          }
        },
      });
    }
  }
  entries.push({
    label: "账号与额度…",
    icon: <Icon name="gear" />,
    run: () => wb.navigate("settings", "accounts"),
  });
  wb.menu(anchor, entries);
}

export function Composer({
  wb,
  task,
  big = false,
  draft,
  refs,
  onDraftChange,
  onRefsChange,
  textareaRef,
  onStop,
  onOpenModelMenu,
}: ComposerProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);

  const taRef = textareaRef ?? localRef;
  const isRunning = task ? live(task) : false;
  const profile = findProfile(wb.snapshot, task?.profile_id ?? null);
  const model = resolveActiveModel(task, profile);
  const mode: ApprovalMode = task?.mode ?? wb.snapshot.preferences.default_mode;
  const enterToSend = wb.snapshot.preferences.enter_to_send;

  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minHeight = big ? 76 : 48;
    const maxHeight = 220;
    const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight));
    el.style.height = `${next}px`;
  }, [draft, big, taRef]);

  const addRef = useCallback(
    (item: Reference) => {
      const exists = refs.some((r) =>
        r.kind === "file" && item.kind === "file"
          ? r.path === item.path
          : r.kind === "note" && item.kind === "note"
            ? r.id === item.id
            : false,
      );
      if (exists) return;
      onRefsChange([...refs, item]);
    },
    [refs, onRefsChange],
  );

  const removeRef = useCallback(
    (index: number) => {
      onRefsChange(refs.filter((_, i) => i !== index));
    },
    [refs, onRefsChange],
  );

  const openMentionMenu = useCallback(
    async (anchor: HTMLElement, query = "") => {
      const q = query.trim().toLowerCase();
      let filePaths: string[] = [];
      if (task) {
        if (wb.onListFiles) {
          try {
            filePaths = await wb.onListFiles(task.id, query);
          } catch {
            filePaths = [];
          }
        } else if (isTauri()) {
          try {
            filePaths = await desktop.files(task.id, query);
          } catch {
            filePaths = [];
          }
        }
      }
      if (filePaths.length === 0) {
        filePaths = collectKnownFiles(task, wb.workspace).filter((p) =>
          p.toLowerCase().includes(q),
        );
      }
      const notes = (wb.workspace?.notes ?? []).filter((n) =>
        n.title.toLowerCase().includes(q),
      );

      const entries: MenuEntry[] = [];
      if (filePaths.length > 0) {
        entries.push({ heading: true, label: "项目文件" });
        for (const path of filePaths.slice(0, 8)) {
          entries.push({
            label: path,
            icon: <Icon name="file" />,
            run: () => {
              addRef({ kind: "file", path });
              if (query) {
                const nextText = draft.replace(
                  new RegExp(`@${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
                  "",
                );
                onDraftChange(nextText);
              }
              taRef.current?.focus();
            },
          });
        }
      }
      if (notes.length > 0) {
        entries.push({ heading: true, label: "工作区笔记" });
        for (const note of notes.slice(0, 6)) {
          entries.push({
            label: note.title,
            icon: <Icon name="note" />,
            run: () => {
              addRef({ kind: "note", id: note.id });
              if (query) {
                const nextText = draft.replace(
                  new RegExp(`@${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
                  "",
                );
                onDraftChange(nextText);
              }
              taRef.current?.focus();
            },
          });
        }
      }
      if (entries.length === 0) {
        entries.push({
          heading: true,
          label: "没有匹配的文件或笔记",
        });
      }
      wb.menu(anchor, entries);
    },
    [addRef, draft, onDraftChange, taRef, task, wb],
  );

  const openSlashMenu = useCallback(
    (anchor: HTMLElement, query = "") => {
      const q = query.toLowerCase();
      const matched = SLASH_COMMANDS.filter((c) => c.cmd.includes(q));
      const entries: MenuEntry[] = [{ heading: true, label: "命令" }];
      for (const item of matched) {
        entries.push({
          label: item.cmd,
          hint: item.desc,
          run: () => {
            const next = draft.startsWith("/") ? `${item.cmd} ` : `${draft}${item.cmd} `;
            onDraftChange(next);
            taRef.current?.focus();
          },
        });
      }
      if (matched.length === 0) {
        entries.push({ heading: true, label: "没有匹配的命令" });
      }
      wb.menu(anchor, entries);
    },
    [draft, onDraftChange, taRef, wb],
  );

  const cycleMode = useCallback(async () => {
    const next = nextApprovalMode(mode);
    if (!task) {
      await wb.updatePreferences({ default_mode: next });
      wb.notify(`默认审批模式：${next}`);
      return;
    }
    try {
      await wb.editTask(task.id, {
        kind: "options",
        profile_id: task.profile_id,
        model: task.model,
        mode: next,
        dir: task.dir,
      });
    } catch (err) {
      wb.reportError(err);
    }
  }, [mode, task, wb]);

  const handleSend = useCallback(async () => {
    if (sending) return;
    const trimmed = draft.trim();
    if (!trimmed && refs.length === 0) {
      taRef.current?.focus();
      wb.notify("请先输入任务或添加引用");
      return;
    }
    if (!profile) {
      wb.notify("请先在设置中配置至少一个账号");
      wb.navigate("settings", "accounts");
      return;
    }
    if (!task) {
      wb.notify("正在创建新会话…");
      await wb.newTask();
      return;
    }

    setSending(true);
    try {
      await wb.send({
        task_id: task.id,
        prompt: trimmed || "分析引用的内容",
        refs,
        profile_id: profile.id,
        model: model || profile.models[0] || "",
        mode,
        dir: task.dir,
        conflict: null,
      });
    } catch (err) {
      wb.reportError(err);
    } finally {
      setSending(false);
    }
  }, [draft, mode, model, profile, refs, sending, taRef, task, wb]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      void cycleMode();
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      const shouldSend = enterToSend ? !e.ctrlKey && !e.metaKey : e.ctrlKey || e.metaKey;
      if (shouldSend) {
        e.preventDefault();
        void handleSend();
        return;
      }
    }

    if (e.key === "ArrowUp" && !draft.trim() && task) {
      const lastQueued = task.queue[task.queue.length - 1];
      if (lastQueued) {
        e.preventDefault();
        onDraftChange(lastQueued.prompt);
        return;
      }
      const prevTurn = task.turns[task.turns.length - 1];
      if (prevTurn) {
        e.preventDefault();
        onDraftChange(prevTurn.prompt);
      }
    }
  };

  const handleTextChange = (value: string) => {
    onDraftChange(value);
    const anchor = composerRef.current;
    if (!anchor) return;
    if (/^\/\S*$/.test(value)) {
      openSlashMenu(anchor, value);
      return;
    }
    const atMatch = /(?:^|\s)@([^\s@]*)$/.exec(value);
    if (atMatch) {
      void openMentionMenu(anchor, atMatch[1]);
    }
  };

  const handleAttachMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "添加文件",
        icon: <Icon name="clip" />,
        run: () => fileInputRef.current?.click(),
      },
      {
        label: "引用文件或笔记",
        icon: <Icon name="at" />,
        hint: "@",
        run: () => {
          void openMentionMenu(anchor, "");
        },
      },
      {
        label: "斜杠命令",
        icon: <Icon name="cmd" />,
        hint: "/",
        run: () => openSlashMenu(anchor, "/"),
      },
      {
        label: "打开项目笔记",
        icon: <Icon name="note" />,
        run: () => wb.navigate("notes"),
      },
    ];
    wb.menu(anchor, entries);
  };

  const handlePermMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = APPROVAL_MODES.map((m) => ({
      label: APPROVAL_MODE_META[m].label,
      hint: APPROVAL_MODE_META[m].desc,
      checked: mode === m,
      run: async () => {
        if (!task) {
          await wb.updatePreferences({ default_mode: m });
          return;
        }
        try {
          await wb.editTask(task.id, {
            kind: "options",
            profile_id: task.profile_id,
            model: task.model,
            mode: m,
            dir: task.dir,
          });
        } catch (err) {
          wb.reportError(err);
        }
      },
    }));
    entries.push({ heading: true, label: "Shift Tab 切换" });
    wb.menu(anchor, entries);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const added: Reference[] = [];
    for (const file of files) {
      const filePath = (file as File & { path?: string }).path || file.name;
      added.push({ kind: "file", path: filePath });
    }
    const merged = [...refs];
    for (const item of added) {
      if (item.kind === "file" && !merged.some((r) => r.kind === "file" && r.path === item.path)) {
        merged.push(item);
      }
    }
    onRefsChange(merged);
  };

  const placeholder = big
    ? "描述你想做的事…  @ 引用文件，/ 输入命令"
    : isRunning
      ? task?.state === "ask"
        ? "先处理上面的审批，或者告诉它怎么改"
        : "运行中也可以继续输入，会排在本轮之后"
      : "写下第一行…  @ 引用文件，/ 输入命令";

  return (
    <div
      ref={composerRef}
      className={`composer ${dragging ? "drag" : ""}`.trim()}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="wb-drop-input"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) {
            const merged = [...refs];
            for (const f of picked) {
              const p = (f as File & { path?: string }).path || f.name;
              if (!merged.some((r) => r.kind === "file" && r.path === p)) {
                merged.push({ kind: "file", path: p });
              }
            }
            onRefsChange(merged);
          }
          e.target.value = "";
        }}
      />

      {task && task.queue.length > 0 && (
        <div>
          {task.queue.map((entry, idx) => (
            <div className="queued" key={entry.id}>
              <span className="tag t-queue">排队 {idx + 1}</span>
              <span className="qt">{entry.prompt}</span>
              <button
                type="button"
                className="btn ghost"
                onClick={async () => {
                  try {
                    await wb.editTask(task.id, {
                      kind: "remove_queued",
                      id: entry.id,
                    });
                    onDraftChange(entry.prompt);
                    onRefsChange(entry.refs);
                    taRef.current?.focus();
                  } catch (err) {
                    wb.reportError(err);
                  }
                }}
              >
                编辑
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={async () => {
                  try {
                    await wb.editTask(task.id, {
                      kind: "remove_queued",
                      id: entry.id,
                    });
                  } catch (err) {
                    wb.reportError(err);
                  }
                }}
              >
                撤回
              </button>
            </div>
          ))}
        </div>
      )}

      {refs.length > 0 && (
        <div className="chips">
          {refs.map((r, i) => (
            <span
              className="chip"
              key={r.kind === "file" ? `f:${r.path}` : `n:${r.id}`}
            >
              <Icon name={r.kind === "note" ? "note" : "clip"} />
              <span>{refLabel(r, wb.workspace)}</span>
              <button
                type="button"
                aria-label="移除引用"
                onClick={() => removeRef(i)}
              >
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={taRef}
        className="ta"
        rows={big ? 3 : 2}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => handleTextChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />

      <div className="crow">
        <button
          type="button"
          className="ib"
          aria-label="添加附件或引用"
          data-tip="添加附件或 @ 引用"
          onClick={(e) => handleAttachMenu(e.currentTarget)}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="btn"
          disabled={isRunning}
          onClick={(e) => {
            if (onOpenModelMenu) {
              onOpenModelMenu(e.currentTarget);
            } else {
              openModelPickerMenu(wb, task, e.currentTarget);
            }
          }}
        >
          {profile && <ProviderLogo provider={profile.provider} size={13} />}
          <span>{model || "选择模型"}</span>
          <Icon name="down" className="wb-nopts-dd" />
        </button>
        <button
          type="button"
          className="btn"
          data-tip="Shift Tab 切换"
          onClick={(e) => handlePermMenu(e.currentTarget)}
        >
          <span>{mode}</span>
          <Icon name="down" className="wb-nopts-dd" />
        </button>
        <span className="sp" />
        {isRunning && onStop && (
          <button type="button" className="btn stop" onClick={onStop}>
            <Icon name="stop" />
            <span>停止</span>
            <kbd>Esc</kbd>
          </button>
        )}
        <button
          type="button"
          className="btn send"
          disabled={sending}
          onClick={() => void handleSend()}
        >
          <span>{big ? "开始" : "发送"}</span>
          <kbd>{enterToSend ? "Enter" : "Ctrl Enter"}</kbd>
        </button>
      </div>
    </div>
  );
}

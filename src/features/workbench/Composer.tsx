import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type { ApprovalMode, Reference, Task, TaskDir } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { live, providerNames, type MenuEntry } from "../context";
import {
  effortLabel,
  normalizeEffortForModel,
  supportedEfforts,
} from "../../state/reasoningEffort";
import type { WorkbenchProps } from "./types";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_META,
  SLASH_COMMANDS,
  asBoolOrVoid,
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
  onSendPrompt?: (input: {
    prompt: string;
    refs: Reference[];
    profile_id: string;
    model: string;
    effort: string | null;
    mode: ApprovalMode;
    dir: TaskDir;
  }) => Promise<boolean | void> | boolean | void;
  selectedProfileId?: string | null;
  selectedModel?: string | null;
  selectedEffort?: string | null;
  selectedMode?: ApprovalMode;
  selectedDir?: TaskDir;
  onOptionsChange?: (opts: {
    profile_id: string | null;
    model: string | null;
    effort: string | null;
    mode: ApprovalMode;
  }) => void;
}

export function openModelPickerMenu(
  wb: WorkbenchProps,
  task: Task | null,
  anchor: HTMLElement,
  opts?: {
    activeProfileId?: string | null;
    activeModel?: string | null;
    onPick?: (profileId: string, model: string) => void | Promise<unknown>;
  },
) {
  const { snapshot } = wb;
  const activeProfileId =
    opts?.activeProfileId ?? task?.profile_id ?? snapshot.profiles[0]?.id ?? null;
  const activeModel =
    opts?.activeModel ?? task?.model ?? snapshot.profiles[0]?.models[0] ?? null;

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
          if (opts?.onPick) {
            await opts.onPick(profile.id, model);
            return;
          }
          if (!task) {
            wb.notify("请先选择一个项目或新建会话");
            return;
          }
          try {
            const nextEffort = normalizeEffortForModel(
              profile.provider,
              model,
              task.effort,
            );
            await wb.editTask(task.id, {
              kind: "options",
              profile_id: profile.id,
              model,
              effort: nextEffort,
              mode: task.mode,
              dir: task.dir,
            });
            if (task.turns.length > 0 && (task.profile_id !== profile.id || task.model !== model)) {
              wb.notify(`已切换至 ${model}，下次发送将自动交接上下文`);
            }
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

function mergeFileRefs(existing: Reference[], paths: string[]): Reference[] {
  const merged = [...existing];
  for (const path of paths) {
    if (!path) continue;
    if (!merged.some((r) => r.kind === "file" && r.path === path)) {
      merged.push({ kind: "file", path });
    }
  }
  return merged;
}

function findTokenBeforeCaret(
  text: string,
  caret: number,
  prefix: "@" | "/",
): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret);
  const re =
    prefix === "@"
      ? /(^|\s)(@[^\s@]*)$/
      : /(^|\s)(\/[^\s/]*)$/;
  const match = re.exec(before);
  if (!match) return null;
  const token = match[2];
  return {
    start: caret - token.length,
    end: caret,
    query: prefix === "@" ? token.slice(1) : token,
  };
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
  onSendPrompt,
  selectedProfileId,
  selectedModel,
  selectedEffort,
  selectedMode,
  selectedDir,
  onOptionsChange,
}: ComposerProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const menuAnchorRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef(draft);
  const refsRef = useRef(refs);
  const prevDraftLenRef = useRef(draft.length);
  const mentionSeqRef = useRef(0);
  const dragDepthRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);

  draftRef.current = draft;
  refsRef.current = refs;

  const taRef = textareaRef ?? localRef;
  const isRunning = task ? live(task) : false;
  const effectiveProfileId =
    selectedProfileId !== undefined ? selectedProfileId : (task?.profile_id ?? null);
  const profile = findProfile(wb.snapshot, effectiveProfileId);
  const model =
    selectedModel ?? resolveActiveModel(task, profile);
  const effortOptions = supportedEfforts(profile?.provider, model);
  const rawEffort =
    selectedEffort !== undefined ? selectedEffort : (task?.effort ?? null);
  const effort = normalizeEffortForModel(profile?.provider, model, rawEffort);
  const mode: ApprovalMode =
    selectedMode ?? task?.mode ?? wb.snapshot.preferences.default_mode;
  const dir: TaskDir =
    selectedDir ?? task?.dir ?? (wb.snapshot.preferences.worktree ? "tree" : "current");
  const enterToSend = wb.snapshot.preferences.enter_to_send;
  const sendMode = wb.snapshot.preferences.send_mode;
  const canSteerNow = Boolean(task && task.state === "run" && sendMode === "steer");

  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minHeight = big ? 76 : 48;
    const maxHeight = 220;
    const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight));
    el.style.height = `${next}px`;
  }, [draft, big, taRef]);

  // Native Tauri drag-drop listener so dropped files include full disk paths
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    const isInsideComposer = (pos: { x: number; y: number }) => {
      const el = composerRef.current;
      if (!el) return false;
      const dpr = window.devicePixelRatio || 1;
      const x = pos.x / dpr;
      const y = pos.y / dpr;
      const rect = el.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };

    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(isInsideComposer(payload.position));
        } else if (payload.type === "leave") {
          setDragging(false);
        } else if (payload.type === "drop") {
          const hit = isInsideComposer(payload.position);
          setDragging(false);
          if (!hit || payload.paths.length === 0) return;
          onRefsChange(mergeFileRefs(refsRef.current, payload.paths));
        }
      })
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [onRefsChange]);

  const addRef = useCallback(
    (item: Reference) => {
      const current = refsRef.current;
      const exists = current.some((r) =>
        r.kind === "file" && item.kind === "file"
          ? r.path === item.path
          : r.kind === "note" && item.kind === "note"
            ? r.id === item.id
            : false,
      );
      if (exists) return;
      onRefsChange([...current, item]);
    },
    [onRefsChange],
  );

  const removeRef = useCallback(
    (index: number) => {
      onRefsChange(refsRef.current.filter((_, i) => i !== index));
    },
    [onRefsChange],
  );

  const replaceTokenRange = useCallback(
    (range: { start: number; end: number } | null, replacement: string) => {
      const latest = draftRef.current;
      if (!range) {
        if (replacement) onDraftChange(`${latest}${replacement}`);
        return;
      }
      const next =
        latest.slice(0, range.start) + replacement + latest.slice(range.end);
      onDraftChange(next);
      const caret = range.start + replacement.length;
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(caret, caret);
      });
    },
    [onDraftChange, taRef],
  );

  const getMenuAnchor = useCallback(
    (fallback?: HTMLElement): HTMLElement =>
      menuAnchorRef.current ?? fallback ?? composerRef.current!,
    [],
  );

  const openMentionMenu = useCallback(
    async (
      anchor: HTMLElement,
      query = "",
      range: { start: number; end: number } | null = null,
    ) => {
      const seq = ++mentionSeqRef.current;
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
      if (seq !== mentionSeqRef.current) return;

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
              if (range) replaceTokenRange(range, "");
              else taRef.current?.focus();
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
              if (range) replaceTokenRange(range, "");
              else taRef.current?.focus();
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
    [addRef, replaceTokenRange, taRef, task, wb],
  );

  const openSlashMenu = useCallback(
    (
      anchor: HTMLElement,
      query = "",
      range: { start: number; end: number } | null = null,
    ) => {
      const q = query.toLowerCase();
      const matched = SLASH_COMMANDS.filter((c) => c.cmd.includes(q));
      const entries: MenuEntry[] = [{ heading: true, label: "命令" }];
      for (const item of matched) {
        entries.push({
          label: item.cmd,
          hint: item.desc,
          run: () => {
            if (range) replaceTokenRange(range, `${item.cmd} `);
            else {
              const latest = draftRef.current;
              const prefix =
                latest.length > 0 && !/\s$/.test(latest) ? " " : "";
              onDraftChange(`${latest}${prefix}${item.cmd} `);
              taRef.current?.focus();
            }
          },
        });
      }
      if (matched.length === 0) {
        entries.push({ heading: true, label: "没有匹配的命令" });
      }
      wb.menu(anchor, entries);
    },
    [onDraftChange, replaceTokenRange, taRef, wb],
  );

  const applyModelChoice = useCallback(
    async (profileId: string, nextModel: string) => {
      const nextProf = findProfile(wb.snapshot, profileId);
      const nextEffort = normalizeEffortForModel(
        nextProf?.provider,
        nextModel,
        rawEffort,
      );
      if (onOptionsChange) {
        onOptionsChange({
          profile_id: profileId,
          model: nextModel,
          effort: nextEffort,
          mode,
        });
      }
      if (!task) {
        if (!onOptionsChange) {
          wb.notify("请先选择一个项目或新建会话");
        }
        return;
      }
      try {
        await wb.editTask(task.id, {
          kind: "options",
          profile_id: profileId,
          model: nextModel,
          effort: nextEffort,
          mode: task.mode,
          dir: task.dir,
        });
        if (task.turns.length > 0 && (task.profile_id !== profileId || task.model !== nextModel)) {
          wb.notify(`已切换至 ${nextModel}，下次发送将自动交接上下文`);
        }
      } catch (err) {
        wb.reportError(err);
      }
    },
    [mode, onOptionsChange, rawEffort, task, wb],
  );

  const applyEffortChoice = useCallback(
    async (nextEffort: string | null) => {
      if (onOptionsChange) {
        onOptionsChange({
          profile_id: profile?.id ?? null,
          model: model || null,
          effort: nextEffort,
          mode,
        });
      }
      if (!task) return;
      try {
        await wb.editTask(task.id, {
          kind: "options",
          profile_id: task.profile_id,
          model: task.model,
          effort: nextEffort,
          mode: task.mode,
          dir: task.dir,
        });
      } catch (err) {
        wb.reportError(err);
      }
    },
    [mode, model, onOptionsChange, profile?.id, task, wb],
  );

  const handleEffortMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      { heading: true, label: `${model || "模型"} 支持的推理力度` },
      {
        label: "默认",
        hint: "使用 CLI/模型默认力度",
        checked: effort === null,
        run: () => void applyEffortChoice(null),
      },
      ...effortOptions.map((opt) => ({
        label: opt.label,
        hint: opt.value,
        checked: effort === opt.value,
        run: () => void applyEffortChoice(opt.value),
      })),
    ];
    wb.menu(anchor, entries);
  };

  const applyModeChoice = useCallback(
    async (nextMode: ApprovalMode) => {
      if (onOptionsChange) {
        onOptionsChange({
          profile_id: profile?.id ?? null,
          model: model || null,
          effort,
          mode: nextMode,
        });
      }
      if (!task) {
        if (!onOptionsChange) {
          await wb.updatePreferences({ default_mode: nextMode });
          wb.notify(`默认审批模式：${nextMode}`);
        }
        return;
      }
      try {
        await wb.editTask(task.id, {
          kind: "options",
          profile_id: task.profile_id,
          model: task.model,
          effort: task.effort,
          mode: nextMode,
          dir: task.dir,
        });
      } catch (err) {
        wb.reportError(err);
      }
    },
    [effort, model, onOptionsChange, profile?.id, task, wb],
  );

  const cycleMode = useCallback(() => {
    void applyModeChoice(nextApprovalMode(mode));
  }, [applyModeChoice, mode]);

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

    const payload = {
      prompt: trimmed || "分析引用的内容",
      refs,
      profile_id: profile.id,
      model: model || profile.models[0] || "",
      effort,
      mode,
      dir,
    };

    if (onSendPrompt) {
      setSending(true);
      try {
        await onSendPrompt(payload);
      } catch (err) {
        wb.reportError(err);
      } finally {
        setSending(false);
      }
      return;
    }

    if (!task) {
      wb.notify("正在创建新会话…");
      await wb.newTask();
      return;
    }

    setSending(true);
    try {
      const res = asBoolOrVoid(
        await wb.send({
          task_id: task.id,
          ...payload,
          conflict: null,
        }),
      );
      if (res !== false) {
        onDraftChange("");
        onRefsChange([]);
      }
    } catch (err) {
      wb.reportError(err);
    } finally {
      setSending(false);
    }
  }, [
    dir,
    draft,
    effort,
    mode,
    model,
    onDraftChange,
    onRefsChange,
    onSendPrompt,
    profile,
    refs,
    sending,
    taRef,
    task,
    wb,
  ]);

  const recallQueuedEntry = useCallback(
    async (entry: Task["queue"][number]) => {
      if (!task) return;
      if (draftRef.current.trim() || refsRef.current.length > 0) {
        const ok = await wb.confirm(
          "替换当前草稿？",
          "输入框已有未发送内容，编辑排队消息将替换当前草稿与引用。",
          "替换",
        );
        if (!ok) return;
      }
      try {
        await wb.editTask(task.id, { kind: "remove_queued", id: entry.id });
        onDraftChange(entry.prompt);
        onRefsChange(entry.refs);
        taRef.current?.focus();
      } catch (err) {
        wb.reportError(err);
      }
    },
    [onDraftChange, onRefsChange, taRef, task, wb],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      cycleMode();
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      const shouldSend = enterToSend
        ? !e.ctrlKey && !e.metaKey
        : e.ctrlKey || e.metaKey;
      if (shouldSend) {
        e.preventDefault();
        void handleSend();
        return;
      }
    }

    if (e.key === "ArrowUp" && !draft.trim() && refs.length === 0 && task) {
      const lastQueued = task.queue[task.queue.length - 1];
      if (lastQueued) {
        e.preventDefault();
        void recallQueuedEntry(lastQueued);
        return;
      }
      const prevTurn = task.turns[task.turns.length - 1];
      if (prevTurn) {
        e.preventDefault();
        onDraftChange(prevTurn.prompt);
        onRefsChange(prevTurn.refs);
      }
    }
  };

  const handleTextChange = (
    value: string,
    caret: number = value.length,
  ) => {
    const grew = value.length >= prevDraftLenRef.current;
    prevDraftLenRef.current = value.length;
    onDraftChange(value);
    if (!grew) return;

    const anchor = getMenuAnchor();
    const slashToken = findTokenBeforeCaret(value, caret, "/");
    if (slashToken && slashToken.start === 0) {
      openSlashMenu(anchor, slashToken.query, slashToken);
      return;
    }
    const atToken = findTokenBeforeCaret(value, caret, "@");
    if (atToken) {
      void openMentionMenu(anchor, atToken.query, atToken);
    }
  };

  const handlePickFiles = async () => {
    if (isTauri()) {
      try {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const selected = await open({
          multiple: true,
          directory: false,
          title: "选择要引用的文件",
        });
        if (typeof selected === "string") {
          onRefsChange(mergeFileRefs(refsRef.current, [selected]));
        } else if (Array.isArray(selected) && selected.length > 0) {
          onRefsChange(mergeFileRefs(refsRef.current, selected));
        }
        taRef.current?.focus();
        return;
      } catch (err) {
        wb.reportError(err);
        return;
      }
    }
    fileInputRef.current?.click();
  };

  const handleAttachMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      {
        label: "添加文件",
        icon: <Icon name="clip" />,
        run: () => handlePickFiles(),
      },
      {
        label: "引用文件或笔记",
        icon: <Icon name="at" />,
        hint: "@",
        run: () => openMentionMenu(getMenuAnchor(anchor), "", null),
      },
      {
        label: "斜杠命令",
        icon: <Icon name="cmd" />,
        hint: "/",
        run: () => openSlashMenu(getMenuAnchor(anchor), "/", null),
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
      run: () => applyModeChoice(m),
    }));
    entries.push({ heading: true, label: "Shift Tab 切换" });
    wb.menu(anchor, entries);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files: File[] = [];
    if (e.clipboardData.files.length > 0) {
      files.push(...Array.from(e.clipboardData.files));
    } else if (e.clipboardData.items) {
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (files.length === 0) return;
    e.preventDefault();
    const paths = files.map((file, idx) => {
      const maybePath = (file as File & { path?: string }).path;
      if (maybePath) return maybePath;
      if (file.name) return file.name;
      const ext = file.type.split("/")[1] || "bin";
      return `pasted-${Date.now()}-${idx + 1}.${ext}`;
    });
    onRefsChange(mergeFileRefs(refsRef.current, paths));
    wb.notify(`已添加 ${paths.length} 个粘贴文件`);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (isTauri()) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    if (!dragging) setDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (isTauri()) return;
    e.preventDefault();
  };

  const handleDragLeave = () => {
    if (isTauri()) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (isTauri()) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const paths = files.map(
      (file) => (file as File & { path?: string }).path || file.name,
    );
    onRefsChange(mergeFileRefs(refsRef.current, paths));
  };

  const placeholder = big
    ? "描述你想做的事…  @ 引用文件，/ 输入命令"
    : isRunning
      ? task?.state === "ask"
        ? "先处理上面的审批，或者告诉它怎么改"
        : sendMode === "steer"
          ? "运行中可直接插话，会立即注入或打断并发送"
          : "运行中也可以继续输入，会排在本轮之后"
      : "写下第一行…  @ 引用文件，/ 输入命令";

  return (
    <div
      ref={composerRef}
      className={`composer ${dragging ? "drag" : ""}`.trim()}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        ref={menuAnchorRef}
        aria-hidden="true"
        style={{ height: 0, width: 0, pointerEvents: "none" }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="wb-drop-input"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) {
            const paths = picked.map(
              (f) => (f as File & { path?: string }).path || f.name,
            );
            onRefsChange(mergeFileRefs(refsRef.current, paths));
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
                onClick={() => void recallQueuedEntry(entry)}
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
        aria-label="任务指令"
        onChange={(e) =>
          handleTextChange(
            e.target.value,
            e.target.selectionStart ?? e.target.value.length,
          )
        }
        onPaste={handlePaste}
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
              openModelPickerMenu(wb, task, e.currentTarget, {
                activeProfileId: profile?.id ?? null,
                activeModel: model || null,
                onPick: applyModelChoice,
              });
            }
          }}
        >
          {profile && <ProviderLogo provider={profile.provider} size={13} />}
          <span>{model || "选择模型"}</span>
          <Icon name="down" className="wb-nopts-dd" />
        </button>
        {effortOptions.length > 0 && (
          <button
            type="button"
            className="btn"
            disabled={isRunning}
            aria-label="推理力度"
            data-tip="按当前模型实际支持的参数调节推理力度"
            onClick={(e) => handleEffortMenu(e.currentTarget)}
          >
            <Icon name="gauge" size={13} />
            <span>{effortLabel(effort)}</span>
            <Icon name="down" className="wb-nopts-dd" />
          </button>
        )}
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
          {sending && <Loader kind="sonnet" size={13} />}
          <span>{big ? "开始" : canSteerNow ? "插话" : "发送"}</span>
          <kbd>{enterToSend ? "Enter" : "Ctrl Enter"}</kbd>
        </button>
      </div>
    </div>
  );
}

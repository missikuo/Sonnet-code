import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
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
import type { ApprovalMode, Reference, SlashCommandInfo, Task, TaskDir } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { accountStateLabel, accountStatus, profileModels, useProfileStatuses } from "../../ipc/accounts";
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
  supportsMode,
  unsupportedModeHint,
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
  delivery?:"queue"|"steer"|"interrupt";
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
    mode?: ApprovalMode;
  },
) {
  wb.menu(anchor, snapshot => buildModelEntries(wb, snapshot, task, opts));
}

function buildModelEntries(
  wb: WorkbenchProps,
  snapshot: WorkbenchProps["snapshot"],
  task: Task | null,
  opts: Parameters<typeof openModelPickerMenu>[3],
) {
  const activeProfileId =
    opts?.activeProfileId ?? task?.profile_id ?? null;
  const activeModel =
    opts?.activeModel ?? task?.model ?? null;

  const entries: MenuEntry[] = [];
  for (const profile of snapshot.profiles) {
    const remaining = profileRemainingPct(snapshot, profile.id, profile.id === activeProfileId ? activeModel : undefined);
    const quotaText = remaining === null ? "额度未知" : `剩余 ${remaining}%`;
    entries.push({
      providerGroup: { id: profile.id, name: `${providerNames[profile.provider]} · ${profile.label}`, active: profile.id === activeProfileId },
      icon: <ProviderLogo provider={profile.provider} size={16} />,
      heading: true,
      label: `${providerNames[profile.provider]} · ${profile.label}  ${quotaText}`,
    });
    const status = accountStatus(profile.id);
    const blocked = isTauri() && status?.state !== "connected";
    const compatible = supportsMode(profile, opts?.mode ?? task?.mode ?? snapshot.preferences.default_mode);
    const models = profileModels(profile);
    if (!models.length) {
      entries.push({ heading: true, label: blocked ? accountStateLabel(status) : "没有可用模型" });
    }
    for (const { id: model, label } of models) {
      // 右侧标签只放真实数据：上下文窗口（若提供方报告了）。
      // 模型一行说明与倍率（Qoder 的 Auto 1× / Efficient 0.3×）不在计划内，有意不做。
      const ctx = status?.models?.find((item) => item.id === model)?.context_window ?? null;
      const modelQuota = profile.provider === "antigravity" ? profileRemainingPct(snapshot, profile.id, model) : null;
      entries.push({
        label,
        modelKey: `${profile.id}:${model}`,
        icon: <ProviderLogo provider={profile.provider} size={13} />,
        hint: blocked
          ? accountStateLabel(status)
          : !compatible
            ? "当前账号不支持只读"
            : [modelQuota === null ? null : `剩余 ${modelQuota}%`, ctx ? fmtContextWindow(ctx) : null].filter(Boolean).join(" · "),
        disabled: blocked || !compatible,
        checked: profile.id === activeProfileId && model === activeModel,
        run: async () => {
          if(task?.turns.length && task.profile_id!==profile.id && !await wb.confirm(
            "切换账号并交接上下文？",
            "下次发送时，将向 "+profile.label+" 提供任务目标、相关历史消息、工具结果、变更路径和引用的文本摘要。历史图片仅传递名称。",
            "确认切换",
          ))return;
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
              status?.models?.find((item) => item.id === model)?.efforts,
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
    label: "管理智能体提供方…",
    icon: <Icon name="gear" />,
    run: () => wb.navigate("settings", "accounts"),
  });
  entries[0].searchPlaceholder = "搜索模型或账号";
  return entries;
}

function fmtContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

/** 输入框左下权限胶囊的短标签。 */
const MODE_SHORT: Record<ApprovalMode, string> = {
  Ask: "每次询问",
  Auto: "自动审批",
  ReadOnly: "只读",
  Plan: "计划",
  FullAccess: "完全访问",
};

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
  const statuses = useProfileStatuses(wb.snapshot.profiles);
  const status = profile ? statuses[profile.id] : undefined;
  const checkingAccount = isTauri() && Boolean(profile) && !status;
  const capability=status?.models?.find(item=>item.id===model);
  const modelEfforts=capability?.efforts;
  const effortOptions = supportedEfforts(profile?.provider, model, modelEfforts);
  const rawEffort =
    selectedEffort !== undefined ? selectedEffort : (task?.effort ?? null);
  const effort = normalizeEffortForModel(profile?.provider, model, rawEffort, modelEfforts);
  const mode: ApprovalMode =
    selectedMode ?? task?.mode ?? wb.snapshot.preferences.default_mode;
  const dir: TaskDir =
    selectedDir ?? task?.dir ?? (wb.snapshot.preferences.worktree ? "tree" : "current");
  const enterToSend = wb.snapshot.preferences.enter_to_send;
  const hasDraft = draft.trim().length > 0 || refs.length > 0;
  const sendMode = wb.snapshot.preferences.send_mode;
  type Delivery="steer"|"queue";
  const [editing,setEditing]=useState<{id:string,text:string}|null>(null);
  const [staging,setStaging]=useState(false);
  const [dynamicSlash, setDynamicSlash] = useState<SlashCommandInfo[]>([]);
  const activeId=useRef(task?.id);
  activeId.current=task?.id;
  useEffect(() => {
    if (!isTauri() || !task?.id) {
      setDynamicSlash([]);
      return;
    }
    let alive = true;
    desktop.slashCommands(task.id).then(
      (items) => {
        if (alive) setDynamicSlash(items);
      },
      () => {
        if (alive) setDynamicSlash([]);
      },
    );
    return () => {
      alive = false;
    };
  }, [task?.id]);
  const nativeSteer=profile?.provider==="codex";
  const delivery:Delivery|undefined=task?.state==="run"?
    (nativeSteer&&sendMode==="steer"?"steer":"queue"):isRunning?"queue":undefined;
  const canSteerNow=delivery==="steer";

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
      const canCompact = Boolean(task?.turns.length && task.state !== "closed" && !live(task) && refs.length === 0);
      const merged = new Map<string, { cmd: string; desc: string }>();
      for (const item of SLASH_COMMANDS) {
        merged.set(item.cmd, { cmd: item.cmd, desc: item.desc });
      }
      for (const item of dynamicSlash) {
        if (!merged.has(item.name)) {
          merged.set(item.name, {
            cmd: item.name,
            desc: item.description ? `${item.source} · ${item.description}` : item.source,
          });
        }
      }
      const matched = Array.from(merged.values()).filter(
        (c) => c.cmd.toLowerCase().includes(q) && (c.cmd !== "/compact" || canCompact),
      );
      const entries: MenuEntry[] = [{ heading: true, label: "命令与 Skills" }];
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
    [dynamicSlash, onDraftChange, refs.length, replaceTokenRange, taRef, task, wb],
  );

  const applyModelChoice = useCallback(
    async (profileId: string, nextModel: string) => {
      const nextProf = findProfile(wb.snapshot, profileId);
      if (!nextProf || !supportsMode(nextProf, mode)) return;
      const available = statuses[profileId]?.models?.find((item) => item.id === nextModel);
      const nextEffort = normalizeEffortForModel(
        nextProf?.provider,
        nextModel,
        rawEffort,
        available?.efforts,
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
    [mode, onOptionsChange, rawEffort, statuses, task, wb],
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
      if (!supportsMode(profile, nextMode)) {
        wb.notify("当前账号不支持只读模式");
        return;
      }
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
    [effort, model, onOptionsChange, profile, task, wb],
  );

  const cycleMode = useCallback(() => {
    void applyModeChoice(nextApprovalMode(mode, profile));
  }, [applyModeChoice, mode, profile]);

  const handleSend = useCallback(async () => {
    if (sending||staging) return;
    const trimmed = draft.trim();
    if (!trimmed && refs.length === 0) {
      taRef.current?.focus();
      wb.notify("请先输入任务或添加引用");
      return;
    }
    if (trimmed === "/compact") {
      if (refs.length > 0) {
        wb.notify("压缩上下文时不能附带文件或引用");
        return;
      }
      if (!task?.turns.length || live(task)) {
        wb.notify(task?.turns.length ? "请等待当前轮次结束再压缩上下文" : "当前会话还没有可压缩的上下文");
        return;
      }
      if (task.state === "closed") {
        wb.notify("已关闭的会话无法压缩");
        return;
      }
    }
    if (!profile) {
      wb.notify(effectiveProfileId ? "当前账号已移除，请重新选择账号和模型" : "请先选择账号和模型");
      return;
    }

    if (isTauri() && status?.state !== "connected") {
      wb.notify(`当前账号${accountStateLabel(status)}，请在账号设置中检查连接`);
      return;
    }
    if (!supportsMode(profile, mode)) {
      wb.notify("当前账号不支持只读模式");
      return;
    }
    if (!model) {
      wb.notify("请先选择模型");
      return;
    }
    if(capability?.input_types?.length&&!capability.input_types.includes("image")&&refs.some(r=>r.kind!=="note"&&/\.(png|webp|jpg|jpeg|gif)$/i.test(r.kind==="file"?r.path:r.name))){
      wb.notify("当前模型未声明图片输入能力，请重新选择模型");
      return;
    }
    const payload = {
      delivery,
      prompt: trimmed || "分析引用的内容",
      refs,
      profile_id: profile.id,
      model,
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
        },delivery),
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
    effectiveProfileId,
    effort,
    mode,
    model,
    onDraftChange,
    onRefsChange,
    onSendPrompt,
    profile,
    refs,
    sending,staging,delivery,status,capability,
    status,
    taRef,
    task,
    wb,
  ]);

  const recallQueuedEntry = useCallback(
    async (entry: Task["queue"][number]) => {
      if (!task) return;
      setEditing({id:entry.id,text:entry.prompt});
    },
    [task],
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
        const selected = await openDialog({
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
      hint: supportsMode(profile, m) ? APPROVAL_MODE_META[m].desc : unsupportedModeHint(m),
      disabled: !supportsMode(profile, m),
      checked: mode === m,
      run: () => applyModeChoice(m),
    }));
    entries.push({ heading: true, label: "Shift Tab 切换" });
    wb.menu(anchor, entries);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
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
    if(isTauri()){
      if(staging||sending) return;
      const id=task?.id;
      setStaging(true);
      try{
        if(files.length+refsRef.current.length>16||files.reduce((n,f)=>n+f.size,0)>16*1024*1024) throw Error("附件数量或总大小超出限制");
        const captured:Reference[]=[];
        for(const file of files){
          if(!file.size||file.size>8*1024*1024)throw Error("附件为空或超过 8 MiB");
          const content=await new Promise<string>((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(String(reader.result).split(",")[1]);
            reader.onerror=()=>reject(reader.error);
            reader.readAsDataURL(file);
          });
          captured.push(await desktop.stageAttachment(file.name||"粘贴内容",content));
        }
        if(activeId.current===id)onRefsChange([...refsRef.current,...captured]);
      }catch(error){wb.reportError(error)}finally{setStaging(false)}
      return;
    }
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
        : canSteerNow
          ? "引导：模型确认后接收"
          : "添加到队列"
      : task && task.turns.length > 0
        ? "继续对话…  @ 引用文件，/ 输入命令"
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
              {editing?.id===entry.id?<><textarea aria-label="编辑排队消息" value={editing.text} onChange={event=>setEditing({...editing,text:event.target.value})}/>
                <button className="btn ghost" disabled={!editing.text.trim()} type="button" onClick={async()=>{
                  try{await wb.editTask(task.id,{kind:"update_queued",entry:{...entry,prompt:editing.text}});setEditing(null)}
                  catch(error){wb.reportError(error)}
                }}>保存</button>
                <button className="btn ghost" type="button" onClick={()=>setEditing(null)}>取消</button>
              </>:<span className="qt">{entry.prompt}</span>}
              <button type="button" className="ib" aria-label="复制排队消息" data-tip="复制排队消息"
                onClick={() => void navigator.clipboard.writeText(entry.prompt).then(() => wb.notify("已复制消息")).catch(wb.reportError)}>
                <Icon name="copy" />
              </button>
              {isTauri()&&task.state==="run"&&nativeSteer&&profile&&model&&<button type="button" disabled={sending||!!editing} className="btn ghost" onClick={async()=>{
                setSending(true);
                try{
                  await desktop.send({task_id:task.id,profile_id:profile.id,model,effort,mode,dir,prompt:entry.prompt,refs:entry.refs,conflict:null},"promote",entry.id);
                  wb.notify("已改为引导");
                }catch(error){wb.reportError(error)}finally{setSending(false);void wb.refreshTask(task.id)}
              }}>改为引导</button>}
              {idx>0&&<button type="button" className="btn ghost" onClick={()=>void wb.editTask(task.id,{kind:"move_queued",id:entry.id,position:idx-1}).catch(wb.reportError)}>上移</button>}
              {idx+1<task.queue.length&&<button type="button" className="btn ghost" onClick={()=>void wb.editTask(task.id,{kind:"move_queued",id:entry.id,position:idx+1}).catch(wb.reportError)}>下移</button>}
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

      <div className="crow wb-crow">
        <button
          type="button"
          className="ib wb-cbtn"
          aria-label="添加附件或引用"
          data-tip="添加附件、@ 引用或 / 命令"
          onClick={(e) => handleAttachMenu(e.currentTarget)}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="ib wb-cbtn"
          aria-label="添加文件"
          data-tip="添加文件"
          disabled={staging}
          onClick={() => void handlePickFiles()}
        >
          <Icon name="clip" />
        </button>
        <button
          type="button"
          className={`wb-pill wb-perm m-${mode}`}
          data-tip={`${APPROVAL_MODE_META[mode].desc} · Shift Tab 切换`}
          aria-label={`访问权限：${APPROVAL_MODE_META[mode].label}`}
          onClick={(e) => handlePermMenu(e.currentTarget)}
        >
          <Icon name="shield" size={13} />
          <span>{MODE_SHORT[mode]}</span>
          <Icon name="down" className="wb-nopts-dd" />
        </button>
        <span className="sp" />
        <button
          type="button"
          className="wb-pill wb-model"
          disabled={isRunning}
          aria-label="选择模型"
          data-tip={isRunning ? "运行中不能切换模型" : `${profile?.label ?? "选择账号"} · ${model || "切换模型"}`}
          onClick={(e) => {
            if (onOpenModelMenu) {
              onOpenModelMenu(e.currentTarget);
            } else {
              openModelPickerMenu(wb, task, e.currentTarget, {
                activeProfileId: profile?.id ?? null,
                mode,
                activeModel: model || null,
                onPick: applyModelChoice,
              });
            }
          }}
        >
          {profile ? <ProviderLogo provider={profile.provider} size={13} /> : <Icon name="spark" size={13} />}
          <span>{(profile && profileModels(profile).find(item => item.id === model)?.label) || model || "选择模型"}</span>
          <Icon name="down" className="wb-nopts-dd" />
        </button>
        {effortOptions.length > 0 && (
          <button
            type="button"
            className="wb-pill"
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
        {(!isRunning || hasDraft) && (
          <button
            type="button"
            className={`wb-send ${hasDraft ? "" : "empty"}`.trim()}
            disabled={sending || staging || checkingAccount}
            aria-busy={checkingAccount || sending || staging}
            aria-label={big ? "开始" : canSteerNow ? "插话" : isRunning ? "加入队列" : "发送"}
            data-tip={checkingAccount ? "正在检测账号" : `${big ? "开始" : canSteerNow ? "插话" : isRunning ? "加入队列" : "发送"} · ${enterToSend ? "Enter" : "Ctrl Enter"}`}
            onClick={() => void handleSend()}
          >
            {sending || staging || checkingAccount ? <Loader kind="sonnet" size={14} /> : <Icon name="arrowdown" size={14} className="wb-up" />}
          </button>
        )}
        {isRunning && onStop && (
          <button
            type="button"
            className="wb-stop"
            aria-label="停止"
            data-tip="停止 · Esc"
            onClick={onStop}
          >
            <span className="wb-stop-sq" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

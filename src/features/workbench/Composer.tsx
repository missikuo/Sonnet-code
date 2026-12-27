import { TButton, TTextarea } from "../../components/tahoeui/sonnet/controls";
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
import { Icon, ProviderLogo, type IconName } from "../../components/visual";
import {
  type ModelPickerData,
  type ModelPickerEffort,
  type ModelPickerItem,
  type ModelPickerSection,
  type PermissionPickerData,
} from "../../components/ui";
import { PERMISSION_LEVELS } from "../../state/approvalModes";
import type { ApprovalMode, Reference, SlashCommandInfo, Task, TaskDir } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { accountStateLabel, accountStatus, profileModels, useProfileStatuses } from "../../ipc/accounts";
import { live, providerNames, type MenuEntry } from "../context";
import { draftMemory } from "../../state/draftMemory";
import {
  EFFORT_ORDER,
  effortLabel,
  effortShortLabel,
  normalizeEffortForModel,
  splitEffortVariant,
  supportedEfforts,
  type ReasoningEffort,
} from "../../state/reasoningEffort";
import type { WorkbenchProps } from "./types";
import { TahoeIsland } from "../../components/tahoeui/sonnet/TahoeIsland";
import { Composer as TahoeComposer } from "../../components/tahoeui/ui/composer";
import {
  APPROVAL_MODE_META,
  SLASH_COMMANDS,
  asBoolOrVoid,
  collectKnownFiles,
  accountModelBlockReason,
  modelQuotaBlockReason,
  findProfile,
  limitLevelClass,
  nextApprovalMode,
  profileRemainingPct,
  refLabel,
  resolveActiveModel,
  supportsMode,
  unsupportedModeHint,
  effectiveMode,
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

type PickModel = (profileId: string, model: string) => Promise<boolean>;

/**
 * 打开 Codex 式模型选择器（components/ui/ModelPicker）。
 * 每个基础模型一行：推理档位写在模型名里的提供方（Antigravity「Gemini Helium (High)」）合并成一行，
 * 档位交给底部「推理强度」分段控件；其余提供方的档位来自 reasoningEffort.supportedEfforts。
 */
function openModelPickerMenu(
  wb: WorkbenchProps,
  anchor: HTMLElement,
  opts: {
    activeProfileId: string | null;
    activeModel: string | null;
    activeEffort: string | null;
    task: Task | null;
    mode: ApprovalMode;
    onPick: PickModel;
    onEffort: (effort: string | null) => void | Promise<unknown>;
  },
) {
  wb.menu(anchor, (snapshot) => [
    { label: "选择模型", modelPicker: buildModelPicker(wb, snapshot, opts) },
  ]);
}

const RECENT_KEY = "sonnet.recentModels";
const RECENT_MAX = 3;
function readRecent(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
function pushRecent(key: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...readRecent().filter((id) => id !== key)].slice(0, RECENT_MAX)));
  } catch {
    /* 存储不可用时只是没有「最近使用」 */
  }
}

const toPickerEfforts = (levels: { value: string }[]): ModelPickerEffort[] =>
  levels.map(({ value }) => ({ value, label: effortShortLabel(value), title: effortLabel(value) }));

function buildModelPicker(
  wb: WorkbenchProps,
  snapshot: WorkbenchProps["snapshot"],
  opts: Parameters<typeof openModelPickerMenu>[2],
): ModelPickerData {
  const { activeProfileId, activeModel, activeEffort, task, mode } = opts;
  const all = new Map<string, ModelPickerItem>();
  const sections: ModelPickerSection[] = [];
  for (const profile of snapshot.profiles) {
    const isActive = profile.id === activeProfileId;
    const quota = isActive ? profileRemainingPct(snapshot, profile.id, activeModel) : null;
    const status = accountStatus(profile.id);
    const accountReason = accountModelBlockReason(profile, effectiveMode(task, profile, mode).mode);

    // 按基础模型合并：档位写在模型名里的变体并成一行
    const groups = new Map<string, { label: string; variants: { id: string; effort: ReasoningEffort | null }[]; known: { value: string }[] }>();
    for (const { id, label } of profileModels(profile)) {
      const known = supportedEfforts(profile.provider, id, status?.models?.find((item) => item.id === id)?.efforts);
      const variant = known.length ? null : splitEffortVariant(label);
      const key = variant ? `~${variant.base}` : id;
      const group = groups.get(key) ?? { label: variant?.base ?? label, variants: [], known };
      group.variants.push({ id, effort: variant?.effort ?? null });
      groups.set(key, group);
    }

    const items: ModelPickerItem[] = [];
    for (const [base, group] of groups) {
      const variantBased = group.variants[0].effort !== null;
      const current = isActive ? group.variants.find((v) => v.id === activeModel) : undefined;
      const selected = current !== undefined;
      const first = group.variants[0].id;
      const caps = status?.models?.find((item) => item.id === (current?.id ?? first));
      const sorted = [...group.variants].sort((a, b) => EFFORT_ORDER.indexOf(a.effort!) - EFFORT_ORDER.indexOf(b.effort!));
      const key = `${profile.id}:${base}`;
      // 切到这个模型时用哪个变体：沿用当前档位（若该模型有这一档），否则用提供方列出的第一个
      const wanted = current?.effort ?? splitEffortVariant(activeModel ?? "")?.effort ?? activeEffort;
      const target = variantBased ? (group.variants.find((v) => v.effort === wanted)?.id ?? first) : first;
      const reason = accountReason ?? modelQuotaBlockReason(snapshot, profile.id, target);
      const item: ModelPickerItem = {
        key,
        label: group.label,
        logo: <ProviderLogo provider={profile.provider} size={14} />,
        description: caps?.context_window ? `上下文 ${fmtContextWindow(caps.context_window)}` : undefined,
        disabled: reason !== undefined,
        reason,
        selected,
        efforts: variantBased ? toPickerEfforts(sorted.map((v) => ({ value: v.effort! }))) : toPickerEfforts(group.known),
        effort: selected ? (variantBased ? current!.effort : activeEffort) : null,
        allowDefault: !variantBased,
        pick: async () => {
          if (await opts.onPick(profile.id, target)) pushRecent(key);
        },
        setEffort: variantBased
          ? (effort) => {
              const id = group.variants.find((v) => v.effort === effort)?.id;
              return id ? opts.onPick(profile.id, id) : undefined;
            }
          : (effort) => opts.onEffort(effort),
      };
      items.push(item);
      all.set(key, item);
    }
    sections.push({
      id: profile.id,
      label: `${providerNames[profile.provider]} · ${profile.label}`,
      quota,
      quotaLevel: limitLevelClass(quota),
      reason: accountReason,
      items,
      empty: items.length ? undefined : accountReason ?? "没有可用模型",
    });
  }
  // 最近使用不含当前模型（它在自己的分组里已打勾），没有别的就不显示这一组
  const recent = readRecent()
    .map((key) => all.get(key))
    .filter((item): item is ModelPickerItem => item !== undefined && !item.selected)
    .slice(0, RECENT_MAX);
  return {
    placeholder: "搜索模型或账号",
    sections,
    recent,
    manageLabel: "管理提供方…",
    manage: () => wb.navigate("settings", "accounts"),
  };
}

function fmtContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

/** 每个审批模式的图标：权限四档（锁 / 询问 / 盾牌打勾 / 开锁）+ 计划。 */
const MODE_ICON: Record<ApprovalMode, IconName> = {
  ReadOnly: "lock",
  Ask: "comment",
  Auto: "shieldok",
  Plan: "note",
  FullAccess: "unlock",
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
  // 触发器文字「模型 · 档位」：档位写在模型名里的（Gemini Helium (High)）拆开显示
  const modelLabel = (profile && profileModels(profile).find((item) => item.id === model)?.label) || model;
  const modelVariant = effortOptions.length ? null : splitEffortVariant(modelLabel);
  const triggerModel = modelVariant?.base ?? modelLabel;
  const triggerEffortValue = modelVariant?.effort ?? effort;
  const triggerEffort = effortShortLabel(triggerEffortValue);
  const triggerEffortTitle = effortLabel(triggerEffortValue);
  // 旁聊的审批模式由后端固定（只读 / 逐项审批），这里显示实际生效的那个并锁定胶囊
  const locked = effectiveMode(
    task,
    profile,
    selectedMode ?? task?.mode ?? wb.snapshot.preferences.default_mode,
  );
  const mode: ApprovalMode = locked.mode;
  const modeLockReason = locked.reason;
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
    async (profileId: string, nextModel: string): Promise<boolean> => {
      const nextProfile = findProfile(wb.snapshot, profileId);
      if (!nextProfile) return false;
      const available = statuses[profileId]?.models?.find((item) => item.id === nextModel);
      const nextEffort = normalizeEffortForModel(
        nextProfile.provider,
        nextModel,
        rawEffort,
        available?.efforts,
      );
      if (task) return wb.selectTaskModel(task.id, profileId, nextModel, nextEffort);

      const reason = accountModelBlockReason(nextProfile, mode) ??
        modelQuotaBlockReason(wb.snapshot, profileId, nextModel);
      if (reason || !onOptionsChange) {
        wb.notify(reason ?? "请先选择一个项目或新建会话");
        return false;
      }
      onOptionsChange({
        profile_id: profileId,
        model: nextModel,
        effort: nextEffort,
        mode,
      });
      return true;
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

  const applyModeChoice = useCallback(
    async (nextMode: ApprovalMode) => {
      if (!supportsMode(profile, nextMode)) {
        wb.notify(unsupportedModeHint(nextMode, profile));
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
          wb.notify(`默认审批模式：${APPROVAL_MODE_META[nextMode].label}`);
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
    if (modeLockReason) {
      wb.notify(modeLockReason);
      return;
    }
    void applyModeChoice(nextApprovalMode(mode, profile));
  }, [applyModeChoice, mode, modeLockReason, profile, wb]);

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
      wb.notify(unsupportedModeHint(mode, profile));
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
        if (task) draftMemory.clearTask(task.id);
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

  const syncCaret = useCallback(
    (el: HTMLTextAreaElement, markOrigin: boolean) => {
      if (!task?.id) return;
      const hasContent = el.value.trim().length > 0 || refsRef.current.length > 0;
      if (!hasContent) {
        draftMemory.clearTask(task.id);
        return;
      }
      draftMemory.saveCaret(task.id, {
        start: el.selectionStart ?? el.value.length,
        end: el.selectionEnd ?? el.value.length,
        direction:
          el.selectionDirection === "forward" ||
          el.selectionDirection === "backward" ||
          el.selectionDirection === "none"
            ? el.selectionDirection
            : "none",
        scrollTop: el.scrollTop,
      });
      if (markOrigin) draftMemory.markOrigin(task.id);
    },
    [task?.id],
  );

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

  // 权限开关（T3 式四档 + 计划开关）：切换不关浮层，Shift Tab 在输入框里循环（不含完全访问）
  const handlePermMenu = (anchor: HTMLElement) => {
    const data: PermissionPickerData = {
      levels: PERMISSION_LEVELS.map((m) => ({
        value: m,
        label: APPROVAL_MODE_META[m].label,
        desc: APPROVAL_MODE_META[m].desc,
        icon: MODE_ICON[m],
        reason: supportsMode(profile, m) ? undefined : unsupportedModeHint(m, profile),
        warning: APPROVAL_MODE_META[m].warning,
      })),
      mode,
      plan: {
        label: APPROVAL_MODE_META.Plan.label,
        desc: APPROVAL_MODE_META.Plan.desc,
        reason: supportsMode(profile, "Plan") ? undefined : unsupportedModeHint("Plan", profile),
      },
      hint: "Shift Tab 切换档位（完全访问只能在这里手动选）",
      set: applyModeChoice,
    };
    wb.menu(anchor, [{ label: "访问权限", permissionPicker: data }]);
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
              {editing?.id===entry.id?<><TTextarea aria-label="编辑排队消息" value={editing.text} onChange={event=>setEditing({...editing,text:event.target.value})}/>
                <TButton variant="ghost" size="compact" disabled={!editing.text.trim()} type="button" onClick={async()=>{
                  try{await wb.editTask(task.id,{kind:"update_queued",entry:{...entry,prompt:editing.text}});setEditing(null)}
                  catch(error){wb.reportError(error)}
                }}>保存</TButton>
                <TButton variant="ghost" size="compact" type="button" onClick={()=>setEditing(null)}>取消</TButton>
              </>:<span className="qt">{entry.prompt}</span>}
              <TButton type="button" variant="ghost" size="icon-compact" aria-label="复制排队消息" data-tip="复制排队消息"
                onClick={() => void navigator.clipboard.writeText(entry.prompt).then(() => wb.notify("已复制消息")).catch(wb.reportError)}>
                <Icon name="copy" />
              </TButton>
              {isTauri()&&task.state==="run"&&nativeSteer&&profile&&model&&<TButton type="button" disabled={sending||!!editing} variant="ghost" size="compact" onClick={async()=>{
                setSending(true);
                try{
                  await desktop.send({task_id:task.id,profile_id:profile.id,model,effort,mode,dir,prompt:entry.prompt,refs:entry.refs,conflict:null},"promote",entry.id);
                  wb.notify("已改为引导");
                }catch(error){wb.reportError(error)}finally{setSending(false);void wb.refreshTask(task.id)}
              }}>改为引导</TButton>}
              {idx>0&&<TButton type="button" variant="ghost" size="compact" onClick={()=>void wb.editTask(task.id,{kind:"move_queued",id:entry.id,position:idx-1}).catch(wb.reportError)}>上移</TButton>}
              {idx+1<task.queue.length&&<TButton type="button" variant="ghost" size="compact" onClick={()=>void wb.editTask(task.id,{kind:"move_queued",id:entry.id,position:idx+1}).catch(wb.reportError)}>下移</TButton>}
              <TButton
                type="button"
                variant="ghost" size="compact"
                onClick={() => void recallQueuedEntry(entry)}
              >
                编辑
              </TButton>
              <TButton
                type="button"
                variant="ghost" size="compact"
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
              </TButton>
            </div>
          ))}
        </div>
      )}

      {/* Tahoe UI 实验：输入框外壳、发送 / 停止按钮换成 Tahoe 的 Composer；草稿、引用、快捷键仍由这里处理 */}
      <TahoeIsland className="wb-tahoe-composer">
        <TahoeComposer
          status="ready"
          value={draft}
          placeholder={placeholder}
          textareaRef={taRef}
          handleEnter={false}
          action={isRunning && onStop && !hasDraft ? "stop" : "send"}
          pending={sending || staging || checkingAccount}
          canSend={hasDraft}
          sendLabel={checkingAccount ? "正在检测账号" : big ? "开始" : canSteerNow ? "插话" : isRunning ? "加入队列" : "发送"}
          stopLabel={task?.state === "wait" ? "取消目录等待" : "停止"}
          onSend={() => void handleSend()}
          onStop={() => onStop?.()}
          textareaProps={{
            rows: big ? 3 : 2,
            "aria-label": "任务指令",
            onChange: (e) => {
              handleTextChange(e.target.value, e.target.selectionStart ?? e.target.value.length);
              syncCaret(e.currentTarget, true);
            },
            onSelect: (e) => syncCaret(e.currentTarget, false),
            onKeyUp: (e) => {
              if (e.nativeEvent.isComposing) return;
              if (
                e.key.startsWith("Arrow") ||
                e.key === "Home" ||
                e.key === "End" ||
                e.key === "PageUp" ||
                e.key === "PageDown"
              ) {
                syncCaret(e.currentTarget, true);
              }
            },
            onMouseUp: (e) => syncCaret(e.currentTarget, true),
            onPaste: handlePaste,
            onKeyDown: handleKeyDown,
          }}
          top={
            refs.length > 0 ? (
        <div className="chips">
          {refs.map((r, i) => (
            <span
              className="chip"
              key={r.kind === "file" ? `f:${r.path}` : `n:${r.id}`}
            >
              <Icon name={r.kind === "note" ? "note" : "clip"} />
              <span>{refLabel(r, wb.workspace)}</span>
              <TButton variant="ghost" size="compact"
                type="button"
                aria-label="移除引用"
                onClick={() => removeRef(i)}
              >
                <Icon name="x" />
              </TButton>
            </span>
          ))}
        </div>
            ) : null
          }
          toolbar={
            <div className="crow wb-crow">
        <TButton
          type="button"
          variant="ghost" size="icon-compact" className="wb-cbtn"
          aria-label="添加附件或引用"
          data-tip="添加附件、@ 引用或 / 命令"
          onClick={(e) => handleAttachMenu(e.currentTarget)}
        >
          <Icon name="plus" />
        </TButton>
        <TButton
          type="button"
          variant="ghost" size="icon-compact" className="wb-cbtn"
          aria-label="添加文件"
          data-tip="添加文件"
          disabled={staging}
          onClick={() => void handlePickFiles()}
        >
          <Icon name="clip" />
        </TButton>
        {modeLockReason ? (
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`wb-pill wb-perm locked m-${mode}`}
            data-tip={modeLockReason}
            aria-label={`访问权限：${APPROVAL_MODE_META[mode].label}（固定）`}
            aria-disabled="true"
            onClick={() => wb.notify(modeLockReason)}
          >
            <Icon name={MODE_ICON[mode]} size={13} />
            <span>{APPROVAL_MODE_META[mode].label}</span>
          </TButton>
        ) : (
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            className={`wb-pill wb-perm m-${mode}`}
            data-tip={`${APPROVAL_MODE_META[mode].desc} · Shift Tab 切换`}
            aria-label={`访问权限：${APPROVAL_MODE_META[mode].label}`}
            aria-haspopup="dialog"
            onClick={(e) => handlePermMenu(e.currentTarget)}
          >
            <Icon name={MODE_ICON[mode]} size={13} />
            <span>{APPROVAL_MODE_META[mode].label}</span>
            <Icon name="down" className="wb-nopts-dd" />
          </TButton>
        )}
        <span className="sp" />
        <TButton variant="ghost" size="compact" data-layout="sonnet"
          type="button"
          className="wb-pill wb-model"
          disabled={isRunning}
          aria-label="选择模型"
          aria-haspopup="dialog"
          data-tip={isRunning ? "运行中不能切换模型" : `${profile?.label ?? "选择账号"} · ${triggerModel || "切换模型"}${triggerEffort ? ` · 推理 ${triggerEffortTitle}` : ""}`}
          onClick={(e) => {
            openModelPickerMenu(wb, e.currentTarget, {
              activeProfileId: profile?.id ?? null,
              activeModel: model || null,
              activeEffort: effort,
              task,
              mode,
              onPick: applyModelChoice,
              onEffort: applyEffortChoice,
            });
          }}
        >
          {profile ? <ProviderLogo provider={profile.provider} size={13} /> : <Icon name="spark" size={13} />}
          <span className="wb-model-label">
            <span className="wb-model-name">{triggerModel || "选择模型"}</span>
            {triggerEffort ? (
              <>
                <span className="wb-model-sep" aria-hidden="true">·</span>
                <span className="wb-model-effort">{triggerEffort}</span>
              </>
            ) : null}
          </span>
          <Icon name="down" className="wb-nopts-dd" />
        </TButton>
            </div>
          }
        />
      </TahoeIsland>
    </div>
  );
}

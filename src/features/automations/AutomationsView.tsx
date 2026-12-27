import { FluidList } from "../../components/tahoeui/sonnet/FluidList";
import { TButton, TInput, TTextarea } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import { Switch, TabList, Segmented, hasOpenOverlay } from "../../components/ui";
import type { ApprovalMode, Automation, Trigger } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { accountStateLabel, profileModels, useProfileStatuses } from "../../ipc/accounts";
import { providerNames, stateNames, type ViewProps } from "../context";
import "../../styles/pages.css";
import "./automations.css";
import { EmptyArt } from "../../components/illustrations/Illustrations";
import { FULL_ACCESS_WARNING } from "../settings/constants";
import { approvalModeLabel, approvalModeOptions } from "../../state/approvalModes";

const TRIGGER_OPTIONS: Array<{ value: Trigger; label: string }> = [
  { value: "daily0900", label: "每天 09:00" },
  { value: "daily1800", label: "每天 18:00" },
  { value: "after_commit", label: "提交后" },
];

// 与输入框权限开关同名（这里不提供计划）
const MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = approvalModeOptions(["ReadOnly", "Ask", "Auto", "FullAccess"]);

const triggerLabel = (trigger: Trigger): string =>
  TRIGGER_OPTIONS.find((item) => item.value === trigger)?.label ?? trigger;

const modeLabel = approvalModeLabel;

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;


function formatTime(value: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  const diffSec = Math.floor((Date.now() - parsed) / 1000);
  if (diffSec >= 0 && diffSec < 60) return "刚刚";
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec >= 3600 && diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(parsed).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

interface FormDraft {
  id: string | null;
  title: string;
  trigger: Trigger;
  profile_id: string;
  model: string;
  mode: ApprovalMode;
  prompt: string;
  enabled: boolean;
  last_run: string | null;
  runs: string[];
}

interface FormErrors {
  title?: string;
  prompt?: string;
  profile?: string;
}

function isDraftDirty(a: FormDraft | null, b: FormDraft | null): boolean {
  if (!a || !b) return false;
  return (
    a.title !== b.title ||
    a.trigger !== b.trigger ||
    a.profile_id !== b.profile_id ||
    a.model !== b.model ||
    a.mode !== b.mode ||
    a.prompt !== b.prompt ||
    a.enabled !== b.enabled
  );
}

export function AutomationsView(props: ViewProps) {
  const { snapshot, workspace } = props;
  const automations = workspace?.automations ?? [];
  const profiles = snapshot.profiles;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusTab, setStatusTab] = useState<"all" | "on" | "off">("all");
  const [triggerFilter, setTriggerFilter] = useState<Trigger | null>(null);
  const [form, setForm] = useState<FormDraft | null>(null);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const initialFormRef = useRef<FormDraft | null>(null);
  const runInFlightRef = useRef(false);
  const prevWorkspaceIdRef = useRef<string | undefined>(workspace?.id);
  const titleRef = useRef<HTMLInputElement>(null);

  const activeAuto: Automation | null =
    automations.find((item) => item.id === selectedId) ?? automations[0] ?? null;

  const isDirty = isDraftDirty(form, initialFormRef.current);

  useEffect(() => {
    if (prevWorkspaceIdRef.current !== workspace?.id) {
      if (isDraftDirty(form, initialFormRef.current)) {
        props.notify("切换工作区时已放弃未保存的自动化表单");
      }
      prevWorkspaceIdRef.current = workspace?.id;
      setSelectedId(null);
      setForm(null);
      setFormErrors({});
      initialFormRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.id]);

  const formOpen = form !== null;
  const formId = form?.id ?? null;

  useEffect(() => {
    if (formOpen) {
      titleRef.current?.focus();
    }
  }, [formId, formOpen]);

  const confirmDiscardIfDirty = useCallback(async (): Promise<boolean> => {
    if (!isDraftDirty(form, initialFormRef.current)) return true;
    return props.confirm(
      "放弃未保存更改",
      "当前自动化表单有未保存的编辑，确定放弃吗？",
      "放弃更改",
      true,
    );
  }, [form, props]);

  useEffect(() => {
    if (!formOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || hasOpenOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      void confirmDiscardIfDirty().then((ok) => {
        if (!ok) return;
        setForm(null);
        setFormErrors({});
        initialFormRef.current = null;
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmDiscardIfDirty, formOpen]);

  const statuses = useProfileStatuses(profiles);
  const defaultProfile = profiles.find((profile) => !isTauriRuntime() || statuses[profile.id]?.state === "connected") ?? null;

  const startNew = async () => {
    if (!(await confirmDiscardIfDirty())) return;
    const draft: FormDraft = {
      id: null,
      title: "",
      trigger: "daily0900",
      profile_id: defaultProfile?.id ?? "",
      model: defaultProfile ? profileModels(defaultProfile)[0]?.id ?? "" : "",
      mode: snapshot.preferences.default_mode,
      prompt: "",
      enabled: true,
      last_run: null,
      runs: [],
    };
    initialFormRef.current = draft;
    setFormErrors({});
    setForm(draft);
  };

  const startEdit = async (item: Automation) => {
    if (form && form.id !== item.id && !(await confirmDiscardIfDirty())) return;
    const draft: FormDraft = {
      id: item.id,
      title: item.title,
      trigger: item.trigger,
      profile_id: item.profile_id,
      model: item.model,
      mode: item.mode,
      prompt: item.prompt,
      enabled: item.enabled,
      last_run: item.last_run,
      runs: [...item.runs],
    };
    setSelectedId(item.id);
    initialFormRef.current = draft;
    setFormErrors({});
    setForm(draft);
  };

  const selectItem = async (id: string) => {
    if (form && !(await confirmDiscardIfDirty())) return;
    setSelectedId(id);
    setForm(null);
    setFormErrors({});
    initialFormRef.current = null;
  };

  const cancelForm = async () => {
    if (!(await confirmDiscardIfDirty())) return;
    setForm(null);
    setFormErrors({});
    initialFormRef.current = null;
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !form || saving) return;

    const title = form.title.trim();
    const prompt = form.prompt.trim();
    const nextErrors: FormErrors = {};
    if (!title) nextErrors.title = "请填写自动化名称";
    if (!prompt) nextErrors.prompt = "请填写自动化指令";

    const chosenProfile = profiles.find((entry) => entry.id === form.profile_id);
    if (!form.profile_id || !chosenProfile) {
      nextErrors.profile =
        profiles.length === 0
          ? "请先前往「设置 › 账号与额度」添加至少一个账号后再创建自动化"
          : "请选择一个有效的账号与模型";
    } else if (!form.model.trim() && chosenProfile.models.length === 0) {
      nextErrors.profile = "该账号尚未配置可用模型";
    }

    if (nextErrors.title || nextErrors.prompt || nextErrors.profile) {
      setFormErrors(nextErrors);
      props.notify(nextErrors.profile ?? nextErrors.title ?? nextErrors.prompt ?? "请检查表单");
      return;
    }

    const finalModel = form.model.trim() || chosenProfile?.models[0] || "";
    const automation: Automation = {
      id: form.id ?? crypto.randomUUID(),
      title,
      trigger: form.trigger,
      profile_id: chosenProfile!.id,
      model: finalModel,
      mode: form.mode,
      prompt,
      enabled: form.enabled,
      last_run: form.last_run,
      runs: form.runs,
    };
    setSaving(true);
    try {
      await props.editWorkspace({ kind: "save_automation", automation });
      setSelectedId(automation.id);
      setForm(null);
      setFormErrors({});
      initialFormRef.current = null;
      props.notify(form.id ? `已保存自动化『${title}』` : `已创建自动化『${title}』`);
    } catch (error) {
      props.reportError(error);
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: Automation) => {
    try {
      const updated: Automation = { ...item, enabled: !item.enabled };
      await props.editWorkspace({ kind: "save_automation", automation: updated });
      props.notify(updated.enabled ? `已启用『${item.title}』` : `已暂停『${item.title}』`);
    } catch (error) {
      props.reportError(error);
    }
  };

  const handleDelete = async (item: Automation) => {
    try {
      await props.editWorkspace({ kind: "delete_automation", id: item.id });
      if (form?.id === item.id) {
        setForm(null);
        setFormErrors({});
        initialFormRef.current = null;
      }
      if (selectedId === item.id) {
        const remaining = automations.filter((entry) => entry.id !== item.id);
        setSelectedId(remaining[0]?.id ?? null);
      }
      props.notify(`已删除自动化『${item.title}』`, async () => {
        try {
          await props.editWorkspace({ kind: "save_automation", automation: item });
          setSelectedId(item.id);
        } catch (error) {
          props.reportError(error);
        }
      });
    } catch (error) {
      props.reportError(error);
    }
  };

  const handleRunNow = async (item: Automation) => {
    if (!workspace || runInFlightRef.current) return;

    const profile = profiles.find((entry) => entry.id === item.profile_id);
    if (!profile) {
      props.notify("自动化绑定的账号已移除，请编辑自动化并选择账号");
      return;
    }
    if (isTauriRuntime() && statuses[profile.id]?.state !== "connected") {
      props.notify(`自动化绑定的账号${accountStateLabel(statuses[profile.id])}`);
      return;
    }
    const model = item.model;
    if (!model || !profileModels(profile).some((entry) => entry.id === model)) {
      props.notify("自动化绑定的模型不可用，请编辑自动化并重新选择模型");
      return;
    }
    if (!isTauriRuntime()) {
      props.notify("立即运行需要桌面端后端创建会话与工作树");
      return;
    }

    runInFlightRef.current = true;
    setRunning(true);
    let createdId: string | null = null;
    try {
      const created = await desktop.createTask(workspace.id);
      createdId = created.id;
      const result = (await props.send({
        task_id: created.id,
        prompt: item.prompt,
        refs: [],
        profile_id: profile.id,
        model,
        effort: null,
        mode: item.mode,
        dir: "tree",
        conflict: null,
      })) as boolean | void;

      if (result === false) {
        await desktop.deleteTask(created.id).catch(() => {});
        createdId = null;
        return;
      }

      const updated: Automation = {
        ...item,
        last_run: new Date().toISOString(),
        runs: [created.id, ...item.runs.filter((runId) => runId !== created.id)],
      };
      await props.editWorkspace({ kind: "save_automation", automation: updated });
      if (result !== true) {
        props.openTask(created.id, "work");
      }
      props.notify(`已启动自动化『${item.title}』`);
    } catch (error) {
      if (createdId) {
        await desktop.deleteTask(createdId).catch(() => {});
      }
      props.reportError(error);
    } finally {
      runInFlightRef.current = false;
      setRunning(false);
    }
  };

  const openModelMenu = (anchor: HTMLElement) => {
    if (!form) return;
    if (profiles.length === 0) {
      props.notify("请先在设置中添加账号");
      return;
    }
    const entries = profiles.flatMap((profile) => [
      {
        label: `${providerNames[profile.provider]} · ${profile.label}`,
        heading: true,
      },
      ...profile.models.map((model) => ({
        label: model,
        icon: <ProviderLogo provider={profile.provider} size={13} />,
        checked: form.profile_id === profile.id && form.model === model,
        run: () => {
          setForm((prev) =>
            prev ? { ...prev, profile_id: profile.id, model } : prev,
          );
          setFormErrors((prev) => ({ ...prev, profile: undefined }));
        },
      })),
    ]);
    props.menu(anchor, entries);
  };

  const enabledCount = automations.filter((item) => item.enabled).length;
  const pausedCount = automations.length - enabledCount;

  const visibleAutomations = automations.filter(
    (item) =>
      (statusTab === "all" || (statusTab === "on") === item.enabled) &&
      (!triggerFilter || item.trigger === triggerFilter),
  );

  const header = (
    <div className="vhead">
      <h1>自动化</h1>
      <p>
        {enabledCount} 个启用
        <span className="meta-sep" aria-hidden="true">·</span>
        {pausedCount} 个暂停
      </p>
      <span className="sp" />
      <div className="acts">
        <TButton
          type="button"
          variant="secondary" size="compact"
          disabled={!workspace}
          onClick={() => void startNew()}
        >
          <Icon name="plus" />
          新建自动化
        </TButton>
      </div>
    </div>
  );

  if (!workspace) {
    return (
      <section className="view split show isempty" id="v-auto">
        {header}
        <div className="emptyblock on">
          <div>
            <EmptyArt slot="auto" fallback={<Loader kind="planning" size={52} />} />
            <b>尚未打开工作区</b>
            <p>自动化任务按工作区隔离配置，先选择一个项目文件夹。</p>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void props.pickWorkspace().catch(props.reportError)}
            >
              选择项目
            </TButton>
          </div>
        </div>
      </section>
    );
  }

  const formProfile = form
    ? profiles.find((entry) => entry.id === form.profile_id) ?? null
    : null;
  const activeProfile = activeAuto
    ? profiles.find((entry) => entry.id === activeAuto.profile_id) ?? null
    : null;

  const saveBlockedByProfile = Boolean(form && profiles.length === 0);

  return (
    <section className="view split show" id="v-auto">
      {header}
      <div className="pbar">
        <TabList className="ptabs edge-fade" label="自动化状态">
          {(
            [
              { value: "all", label: "全部", count: automations.length },
              { value: "on", label: "已启用", count: enabledCount },
              { value: "off", label: "已暂停", count: pausedCount },
            ] as const
          ).map((option) => (
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              key={option.value}
              type="button"
              role="tab"
              aria-selected={statusTab === option.value}
              className={statusTab === option.value ? "on" : ""}
              onClick={() => setStatusTab(option.value)}
            >
              {option.label}
              <em>{option.count}</em>
            </TButton>
          ))}
        </TabList>
        <div className="pchips edge-fade" aria-label="按触发条件筛选">
          {TRIGGER_OPTIONS.map((option) => (
            <TButton variant="tertiary" size="compact" active={triggerFilter === option.value}
              key={option.value}
              type="button"
              aria-pressed={triggerFilter === option.value}
              onClick={() =>
                setTriggerFilter((prev) => (prev === option.value ? null : option.value))
              }
            >
              {option.label}
            </TButton>
          ))}
        </div>
      </div>
      <FluidList rowSelector=".auto-row" className="list rowl" role="list" aria-label="自动化列表">
        {automations.length === 0 ? (
          <div className="blank start">
            还没有自动化
          </div>
        ) : visibleAutomations.length === 0 ? (
          <div className="blank start">
            当前筛选下没有自动化
          </div>
        ) : (
          visibleAutomations.map((item) => {
            const isSelected = !form && activeAuto?.id === item.id;
            return (
              <div
                key={item.id}
                role="listitem"
                className={`auto-row ${isSelected ? "act" : ""}`}
              >
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  type="button"
                  className="auto-row-main"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => void selectItem(item.id)}
                >
                  <span className="picon">
                    <Icon name={item.trigger === "after_commit" ? "commit" : "clock"} />
                    <span className={`st ${item.enabled ? "run" : ""}`} />
                  </span>
                  <div className="auto-row-body">
                    <div className="prow-title" data-tip={item.title}>
                      {item.title}
                    </div>
                    <div className="prow-sub">
                      {triggerLabel(item.trigger)}
                      <span className="meta-sep" aria-hidden="true">·</span>
                      {item.enabled ? "已启用" : "已暂停"}
                      {item.last_run ? (
                        <>
                          <span className="meta-sep" aria-hidden="true">·</span>
                          上次 {formatTime(item.last_run)}
                        </>
                      ) : null}
                    </div>
                  </div>
                </TButton>
                <Switch
                  checked={item.enabled}
                  label={item.enabled ? `暂停 ${item.title}` : `启用 ${item.title}`}
                  onToggle={() => void handleToggle(item)}
                />
              </div>
            );
          })
        )}
      </FluidList>

      {form ? (
        <form className="detail" onSubmit={(event) => void handleSave(event)}>
          <h2>
            {form.id ? "编辑自动化" : "新建自动化"}
            {isDirty ? <span className="auto-dirty">未保存</span> : null}
          </h2>
          <dl className="dl2">
            <dt>
              <label htmlFor="aname" className="auto-label">
                任务名称
              </label>
            </dt>
            <dd>
              <TInput
                ref={titleRef}
                className="sm"
                id="aname"
                aria-invalid={Boolean(formErrors.title)}
                placeholder="例如：每日构建与测试检查"
                value={form.title}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((prev) => (prev ? { ...prev, title: value } : prev));
                  if (formErrors.title) setFormErrors((prev) => ({ ...prev, title: undefined }));
                }}
              />
              {formErrors.title && <div className="auto-field-err">{formErrors.title}</div>}
            </dd>
            <dt>运行条件</dt>
            <dd>
              <Segmented label="触发条件" className="auto-seg-wrap">
                {TRIGGER_OPTIONS.map((option) => (
                  <TButton variant="ghost" size="compact" data-layout="sonnet"
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={form.trigger === option.value}
                    className={form.trigger === option.value ? "on" : ""}
                    onClick={() =>
                      setForm((prev) =>
                        prev ? { ...prev, trigger: option.value } : prev,
                      )
                    }
                  >
                    {option.label}
                  </TButton>
                ))}
              </Segmented>
            </dd>
            <dt>账号与模型</dt>
            <dd>
              {profiles.length === 0 ? (
                <div className="auto-missing-prof">
                  <span>尚未配置账号，无法保存自动化。</span>
                  <TButton
                    type="button"
                    variant="secondary" size="compact"
                    onClick={() => props.navigate("settings", "accounts")}
                  >
                    前往添加账号
                  </TButton>
                </div>
              ) : (
                <TButton
                  type="button"
                  variant="secondary" size="compact"
                  onClick={(event) => openModelMenu(event.currentTarget)}
                >
                  {formProfile && (
                    <ProviderLogo provider={formProfile.provider} size={13} />
                  )}
                  <span>
                    {formProfile
                      ? `${providerNames[formProfile.provider]} · ${formProfile.label} / ${form.model || "选择模型"}`
                      : "选择账号与模型"}
                  </span>
                  <Icon name="down" className="dd" />
                </TButton>
              )}
              {formErrors.profile && <div className="auto-field-err">{formErrors.profile}</div>}
            </dd>
            <dt>审批模式</dt>
            <dd>
              <Segmented label="审批模式" className="auto-seg-wrap">
                {MODE_OPTIONS.map((option) => (
                  <TButton variant="ghost" size="compact" data-layout="sonnet"
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={form.mode === option.value}
                    className={`${form.mode === option.value ? "on" : ""} ${option.value === "FullAccess" ? "mode-warn" : ""}`.trim()}
                    onClick={() =>
                      setForm((prev) =>
                        prev ? { ...prev, mode: option.value } : prev,
                      )
                    }
                  >
                    {option.label}
                  </TButton>
                ))}
              </Segmented>
              {form.mode === "FullAccess" && (
                <div className="auto-field-note mode-warn" role="note">{FULL_ACCESS_WARNING}</div>
              )}
            </dd>
            <dt>
              <label htmlFor="aprompt" className="auto-label">
                自动化指令
              </label>
            </dt>
            <dd>
              <TTextarea
                className="tarea sm"
                id="aprompt"
                aria-invalid={Boolean(formErrors.prompt)}
                placeholder="需要执行的指令…"
                value={form.prompt}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((prev) => (prev ? { ...prev, prompt: value } : prev));
                  if (formErrors.prompt) setFormErrors((prev) => ({ ...prev, prompt: undefined }));
                }}
              />
              {formErrors.prompt && <div className="auto-field-err">{formErrors.prompt}</div>}
            </dd>
          </dl>
          <div className="inline-acts">
            <TButton
              type="button"
              variant="ghost" size="compact"
              onClick={() => void cancelForm()}
            >
              取消 <kbd>Esc</kbd>
            </TButton>
            <TButton
              type="submit"
              variant="primary" size="compact"
              disabled={saving || saveBlockedByProfile}
              data-tip={saveBlockedByProfile ? "请先添加账号后再保存" : undefined}
            >
              {saving && <Loader kind="coding" size={13} />}
              {saving ? "保存中…" : form.id ? "保存" : "创建"}
            </TButton>
          </div>
        </form>
      ) : activeAuto ? (
        <div className="detail">
          <h2 className="auto-detail-title">{activeAuto.title}</h2>
          <div className="meta">
            {activeAuto.enabled ? "已启用" : "已暂停"}
            {activeAuto.last_run
              ? ` · 上次运行 ${formatTime(activeAuto.last_run)}`
              : ""}
          </div>
          <dl className="dl2">
            <dt>触发</dt>
            <dd>{triggerLabel(activeAuto.trigger)}</dd>
            <dt>任务</dt>
            <dd className="pre-wrap">
              {activeAuto.prompt}
            </dd>
            <dt>账号与模型</dt>
            <dd className="row-wrap">
              {activeProfile ? (
                <>
                  <ProviderLogo provider={activeProfile.provider} size={13} />
                  <span>
                    {providerNames[activeProfile.provider]} · {activeProfile.label}
                    {activeAuto.model ? ` / ${activeAuto.model}` : ""}
                  </span>
                </>
              ) : (
                <span className="tone-warn">
                  原绑定账号不存在{activeAuto.model ? `（${activeAuto.model}）` : ""}
                </span>
              )}
            </dd>
            <dt>审批模式</dt>
            <dd>{modeLabel(activeAuto.mode)}</dd>
            <dt>工作目录</dt>
            <dd className="mono txt-xs">
              新建工作树 auto/…
            </dd>
            <dt>完成后</dt>
            <dd>发到收件箱</dd>
          </dl>
          <div className="inline-acts auto-detail-actions">
            <TButton
              type="button"
              variant="primary" size="compact"
              disabled={running}
              onClick={() => void handleRunNow(activeAuto)}
            >
              {running && <Loader kind="delegating" size={13} />}
              {running ? "启动中…" : "立即运行"}
            </TButton>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void startEdit(activeAuto)}
            >
              编辑
            </TButton>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void handleToggle(activeAuto)}
            >
              {activeAuto.enabled ? "暂停" : "启用"}
            </TButton>
            <span className="sp" />
            <TButton
              type="button"
              variant="destructive" size="compact"
              onClick={() => void handleDelete(activeAuto)}
            >
              删除
            </TButton>
          </div>

          <div className="shead">最近运行</div>
          {activeAuto.runs.length === 0 ? (
            <p className="txt-note">还没有运行过</p>
          ) : (
            <table className="grid auto-run-table">
              <thead>
                <tr>
                  <th>会话</th>
                  <th>状态</th>
                  <th>耗时</th>
                  <th>最近更新</th>
                </tr>
              </thead>
              <tbody>
                {activeAuto.runs.map((runId) => {
                  const matchedTask = workspace.tasks.find(
                    (task) => task.id === runId,
                  );
                  if (!matchedTask) {
                    return (
                      <tr className="row" key={runId}>
                        <td className="tone-muted">
                          已移除会话（{runId.slice(0, 8)}）
                        </td>
                        <td>—</td>
                        <td className="m">—</td>
                        <td className="m">—</td>
                      </tr>
                    );
                  }
                  const lastTurn =
                    matchedTask.turns.length > 0
                      ? matchedTask.turns[matchedTask.turns.length - 1]
                      : null;
                  const stateColor =
                    matchedTask.state === "done"
                      ? "var(--success)"
                      : matchedTask.state === "failed"
                        ? "var(--error)"
                        : matchedTask.state === "ask"
                          ? "var(--warning-text)"
                          : matchedTask.state === "run"
                            ? "var(--primary)"
                            : "var(--text-3)";
                  const duration = formatDuration(matchedTask.elapsed);
                  return (
                    <tr
                      className="row"
                      key={runId}
                      style={{ cursor: "pointer" }}
                      tabIndex={0}
                      onClick={() => props.openTask(matchedTask.id, "work")}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          props.openTask(matchedTask.id, "work");
                        }
                      }}
                    >
                      <td className="auto-run-title-cell">
                        <b>{matchedTask.title}</b>
                        {matchedTask.state === "failed" && lastTurn?.error ? (
                          <span className="auto-run-err" data-tip={lastTurn.error}>
                            {lastTurn.error}
                          </span>
                        ) : matchedTask.branch ? (
                          <span className="auto-run-meta">
                            {matchedTask.branch}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <span style={{ color: stateColor }}>
                          {stateNames[matchedTask.state]}
                        </span>
                      </td>
                      <td className="m">{duration || "—"}</td>
                      <td className="m">{formatTime(matchedTask.updated_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="detail">
          <div className="empty-art-detail txt-note auto-empty-detail">
            <EmptyArt slot="auto" />
            <span>点击右上角「新建自动化」，配置定时或提交事件任务规则。</span>
          </div>
        </div>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import { Icon, ProviderLogo } from "../../components/visual";
import type { ApprovalMode, Automation, Trigger } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { providerNames, stateNames, type ViewProps } from "../context";

const TRIGGER_OPTIONS: Array<{ value: Trigger; label: string }> = [
  { value: "daily0900", label: "每天 09:00" },
  { value: "daily1800", label: "每天 18:00" },
  { value: "after_commit", label: "提交后" },
];

const MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: "Ask", label: "逐项审批" },
  { value: "Auto", label: "自动" },
  { value: "ReadOnly", label: "只读" },
];

const triggerLabel = (trigger: Trigger): string =>
  TRIGGER_OPTIONS.find((item) => item.value === trigger)?.label ?? trigger;

const modeLabel = (mode: ApprovalMode): string =>
  MODE_OPTIONS.find((item) => item.value === mode)?.label ?? mode;

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function formatTime(value: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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

export function AutomationsView(props: ViewProps) {
  const { snapshot, workspace } = props;
  const automations = workspace?.automations ?? [];
  const profiles = snapshot.profiles;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<FormDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const activeAuto: Automation | null =
    automations.find((item) => item.id === selectedId) ?? automations[0] ?? null;

  useEffect(() => {
    setSelectedId(null);
    setForm(null);
  }, [workspace?.id]);

  const formOpen = form !== null;
  const formId = form?.id ?? null;

  useEffect(() => {
    if (formOpen) {
      titleRef.current?.focus();
    }
  }, [formId, formOpen]);

  const defaultProfile = profiles[0] ?? null;

  const startNew = () => {
    setForm({
      id: null,
      title: "",
      trigger: "daily0900",
      profile_id: defaultProfile?.id ?? "",
      model: defaultProfile?.models[0] ?? "",
      mode: snapshot.preferences.default_mode,
      prompt: "",
      enabled: true,
      last_run: null,
      runs: [],
    });
  };

  const startEdit = (item: Automation) => {
    setSelectedId(item.id);
    setForm({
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
    });
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !form || saving) return;
    const title = form.title.trim();
    const prompt = form.prompt.trim();
    if (!title) {
      props.notify("请填写自动化名称");
      return;
    }
    if (!prompt) {
      props.notify("请填写自动化指令");
      return;
    }
    const automation: Automation = {
      id: form.id ?? crypto.randomUUID(),
      title,
      trigger: form.trigger,
      profile_id: form.profile_id,
      model: form.model,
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
    if (!workspace || running) return;
    const profile =
      profiles.find((entry) => entry.id === item.profile_id) ?? profiles[0] ?? null;
    if (!profile) {
      props.notify("请先在设置 › 账号与额度中添加账号");
      return;
    }
    const model = item.model || profile.models[0] || "";
    if (!model) {
      props.notify("该账号尚未配置可用模型");
      return;
    }
    if (!isTauriRuntime()) {
      props.notify("立即运行需要桌面端后端创建会话与工作树");
      return;
    }
    setRunning(true);
    try {
      const created = await desktop.createTask(workspace.id);
      await props.send({
        task_id: created.id,
        prompt: item.prompt,
        refs: [],
        profile_id: profile.id,
        model,
        mode: item.mode,
        dir: "tree",
        conflict: null,
      });
      const updated: Automation = {
        ...item,
        last_run: new Date().toISOString(),
        runs: [created.id, ...item.runs.filter((runId) => runId !== created.id)],
      };
      await props.editWorkspace({ kind: "save_automation", automation: updated });
      props.openTask(created.id, "work");
      props.notify(`已启动自动化『${item.title}』`);
    } catch (error) {
      props.reportError(error);
    } finally {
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
        run: () =>
          setForm((prev) =>
            prev ? { ...prev, profile_id: profile.id, model } : prev,
          ),
      })),
    ]);
    props.menu(anchor, entries);
  };

  const enabledCount = automations.filter((item) => item.enabled).length;
  const pausedCount = automations.length - enabledCount;

  const header = (
    <div className="vhead">
      <h1>自动化</h1>
      <p>
        {enabledCount} 个启用 · {pausedCount} 个暂停
      </p>
      <span className="sp" />
      <div className="acts">
        <button
          type="button"
          className="btn sec"
          disabled={!workspace}
          onClick={startNew}
        >
          <Icon name="plus" />
          新建自动化
        </button>
      </div>
    </div>
  );

  if (!workspace) {
    return (
      <section className="view split show isempty" id="v-auto">
        {header}
        <div className="emptyblock" style={{ display: "flex" }}>
          <div>
            <Icon name="clock" />
            <b>尚未打开工作区</b>
            <p>自动化任务按工作区隔离配置，先选择一个项目文件夹。</p>
            <button
              type="button"
              className="btn sec"
              onClick={() => void props.pickWorkspace().catch(props.reportError)}
            >
              选择项目
            </button>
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

  return (
    <section className="view split show" id="v-auto">
      {header}
      <div className="list rowl">
        {automations.length === 0 ? (
          <div className="blank" style={{ textAlign: "left" }}>
            还没有自动化
          </div>
        ) : (
          automations.map((item) => {
            const isSelected = !form && activeAuto?.id === item.id;
            return (
              <div
                key={item.id}
                className={`li ${isSelected ? "act" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedId(item.id);
                  setForm(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelectedId(item.id);
                    setForm(null);
                  }
                }}
              >
                <span className="vg">
                  <span className={`st ${item.enabled ? "run" : ""}`} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="t1">{item.title}</div>
                  <div className="t2" style={{ fontFamily: "var(--font)" }}>
                    {triggerLabel(item.trigger)} · {item.enabled ? "已启用" : "已暂停"}
                    {item.last_run ? ` · 上次 ${formatTime(item.last_run)}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  aria-label={item.enabled ? `暂停 ${item.title}` : `启用 ${item.title}`}
                  className={`sw ${item.enabled ? "on" : ""}`}
                  style={{ alignSelf: "center" }}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleToggle(item);
                  }}
                />
              </div>
            );
          })
        )}
      </div>

      {form ? (
        <form className="detail" onSubmit={(event) => void handleSave(event)}>
          <h2>{form.id ? "编辑自动化" : "新建自动化"}</h2>
          <div className="meta">按时间或事件在独立工作树中启动会话</div>
          <dl className="dl2">
            <dt>任务名称</dt>
            <dd>
              <input
                ref={titleRef}
                className="tinput sm"
                id="aname"
                placeholder="例如：每日构建与测试检查"
                value={form.title}
                onChange={(event) =>
                  setForm((prev) =>
                    prev ? { ...prev, title: event.target.value } : prev,
                  )
                }
              />
            </dd>
            <dt>运行条件</dt>
            <dd>
              <div className="seg2" role="radiogroup" aria-label="触发条件">
                {TRIGGER_OPTIONS.map((option) => (
                  <button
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
                  </button>
                ))}
              </div>
            </dd>
            <dt>账号与模型</dt>
            <dd>
              {profiles.length === 0 ? (
                <span style={{ color: "var(--muted)", fontSize: 12.5 }}>
                  尚未配置账号，请先前往设置添加
                </span>
              ) : (
                <button
                  type="button"
                  className="btn sec"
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
                </button>
              )}
            </dd>
            <dt>审批模式</dt>
            <dd>
              <div className="seg2" role="radiogroup" aria-label="审批模式">
                {MODE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={form.mode === option.value}
                    className={form.mode === option.value ? "on" : ""}
                    onClick={() =>
                      setForm((prev) =>
                        prev ? { ...prev, mode: option.value } : prev,
                      )
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </dd>
            <dt>自动化指令</dt>
            <dd>
              <textarea
                className="tarea sm"
                id="aprompt"
                placeholder="需要执行的指令…"
                value={form.prompt}
                onChange={(event) =>
                  setForm((prev) =>
                    prev ? { ...prev, prompt: event.target.value } : prev,
                  )
                }
              />
            </dd>
          </dl>
          <div className="inline-acts">
            <button
              type="button"
              className="btn ghost"
              onClick={() => setForm(null)}
            >
              取消
            </button>
            <button type="submit" className="btn pri" disabled={saving}>
              {form.id ? "保存" : "创建"}
            </button>
          </div>
        </form>
      ) : activeAuto ? (
        <div className="detail">
          <h2>{activeAuto.title}</h2>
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
            <dd style={{ whiteSpace: "pre-wrap" }}>{activeAuto.prompt}</dd>
            <dt>账号与模型</dt>
            <dd style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {activeProfile ? (
                <>
                  <ProviderLogo provider={activeProfile.provider} size={13} />
                  <span>
                    {providerNames[activeProfile.provider]} · {activeProfile.label}
                    {activeAuto.model ? ` / ${activeAuto.model}` : ""}
                  </span>
                </>
              ) : (
                <span style={{ color: "var(--muted)" }}>
                  {activeAuto.model || "未绑定账号"}
                </span>
              )}
            </dd>
            <dt>审批模式</dt>
            <dd>{modeLabel(activeAuto.mode)}</dd>
            <dt>工作目录</dt>
            <dd style={{ fontFamily: "var(--mono)", fontSize: 12 }}>
              新建工作树 auto/…
            </dd>
            <dt>完成后</dt>
            <dd>发到收件箱</dd>
          </dl>
          <div className="inline-acts">
            <button
              type="button"
              className="btn pri"
              disabled={running}
              onClick={() => void handleRunNow(activeAuto)}
            >
              立即运行
            </button>
            <button
              type="button"
              className="btn sec"
              onClick={() => startEdit(activeAuto)}
            >
              编辑
            </button>
            <button
              type="button"
              className="btn sec"
              onClick={() => void handleToggle(activeAuto)}
            >
              {activeAuto.enabled ? "暂停" : "启用"}
            </button>
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => void handleDelete(activeAuto)}
            >
              删除
            </button>
          </div>

          <div className="shead">最近运行</div>
          {activeAuto.runs.length === 0 ? (
            <p style={{ color: "var(--muted)", fontSize: 12.5 }}>还没有运行过</p>
          ) : (
            <table className="grid" style={{ maxWidth: 560 }}>
              <tbody>
                {activeAuto.runs.map((runId) => {
                  const matchedTask = workspace.tasks.find(
                    (task) => task.id === runId,
                  );
                  if (!matchedTask) {
                    return (
                      <tr className="row" key={runId}>
                        <td style={{ color: "var(--muted)" }}>
                          已移除会话（{runId.slice(0, 8)}）
                        </td>
                        <td>—</td>
                        <td className="m">—</td>
                      </tr>
                    );
                  }
                  const stateColor =
                    matchedTask.state === "done"
                      ? "var(--ok)"
                      : matchedTask.state === "failed"
                        ? "var(--bad)"
                        : matchedTask.state === "ask"
                          ? "var(--warn)"
                          : matchedTask.state === "run"
                            ? "var(--accent)"
                            : "var(--muted)";
                  return (
                    <tr
                      className="row"
                      key={runId}
                      style={{ cursor: "pointer" }}
                      onClick={() => props.openTask(matchedTask.id, "work")}
                    >
                      <td>
                        <b>{matchedTask.title}</b>
                      </td>
                      <td>
                        <span style={{ color: stateColor }}>
                          {stateNames[matchedTask.state]}
                        </span>
                      </td>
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
          <div style={{ color: "var(--muted)", fontSize: 13, paddingTop: 12 }}>
            点击右上角「新建自动化」，按定时或提交事件自动执行任务。
          </div>
        </div>
      )}
    </section>
  );
}

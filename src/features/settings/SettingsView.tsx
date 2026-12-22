import { useEffect, useState } from "react";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type {
  LimitWindow,
  Preferences,
  Provider,
  ProviderProfile,
  Theme,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { useAutoCollapse } from "../../state/autoCollapse";
import { defaultPreferences } from "../../state/helpers";
import { providerNames, type ViewProps } from "../context";
import {
  APPROVAL_MODE_OPTIONS,
  DEFAULT_HIDDEN_DETAILS,
  DEFAULT_PERMISSION_RULES,
  DEFAULT_PROVIDER_MODELS,
  DETAIL_ITEMS,
  EDITOR_OPTIONS,
  KEYBINDINGS,
  SETTINGS_NAV,
  buildLoginGuide,
  normalizeSettingsTab,
  type PermissionRule,
  type RuleAction,
} from "./constants";
import "./settings.css";

export interface SettingsViewProps extends ViewProps {
  onDeleteProfile?: (profileId: string) => Promise<boolean | void>;
  onUpdateProfile?: (profile: ProviderProfile) => Promise<boolean | void>;
}

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const hasOpenOverlay = () =>
  typeof document !== "undefined" &&
  Boolean(
    document.querySelector(
      '.scrim.show, [role="dialog"], [role="menu"], .pal.show, .pop.show',
    ),
  );

const RULES_STORAGE_KEY = "sonnet:permission-rules";

function loadPermissionRules(): PermissionRule[] {
  try {
    const raw = localStorage.getItem(RULES_STORAGE_KEY);
    if (!raw) return DEFAULT_PERMISSION_RULES;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PERMISSION_RULES;
    return parsed.filter(
      (item): item is PermissionRule =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as PermissionRule).id === "string" &&
        typeof (item as PermissionRule).operation === "string" &&
        typeof (item as PermissionRule).scope === "string" &&
        ((item as PermissionRule).action === "allow" ||
          (item as PermissionRule).action === "ask" ||
          (item as PermissionRule).action === "deny"),
    );
  } catch {
    return DEFAULT_PERMISSION_RULES;
  }
}

function quotaLevel(pct: number): "" | "mid" | "low" {
  if (pct < 15) return "low";
  if (pct < 35) return "mid";
  return "";
}

function formatReset(resetsAt: string | null): string {
  if (!resetsAt) return "";
  const parsed = Date.parse(resetsAt);
  if (Number.isNaN(parsed)) return resetsAt;
  const diffMin = Math.max(0, Math.round((parsed - Date.now()) / 60_000));
  if (diffMin < 60) return `${diffMin} 分钟后重置`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `${hours} 小时后重置`;
  const days = Math.floor(hours / 24);
  return `${days} 天后重置`;
}

function nextRuleAction(action: RuleAction): RuleAction {
  if (action === "allow") return "ask";
  if (action === "ask") return "deny";
  return "allow";
}

function ruleActionMeta(action: RuleAction): { label: string; cls: string } {
  if (action === "allow") return { label: "允许", cls: "act-y" };
  if (action === "ask") return { label: "询问", cls: "act-a" };
  return { label: "拒绝", cls: "act-n" };
}

function QuotaLine({
  label,
  window: limit,
}: {
  label: string;
  window: LimitWindow | undefined;
}) {
  if (!limit || limit.remaining_pct === null) {
    return (
      <div className="sq">
        <span>{label}</span>
        <span
          style={{
            gridColumn: "2 / 4",
            color: "var(--muted)",
            textAlign: "right",
          }}
        >
          本地统计
        </span>
      </div>
    );
  }
  const pct = Math.max(0, Math.min(100, limit.remaining_pct));
  const level = quotaLevel(pct);
  const resetText = formatReset(limit.resets_at);
  return (
    <div className="sq" title={limit.recover_note ?? (resetText || undefined)}>
      <span>{label}</span>
      <div className={`sqb ${level}`}>
        <i style={{ width: `${pct}%` }} />
        {limit.pace_pct !== null && (
          <em style={{ left: `${Math.max(0, Math.min(100, limit.pace_pct))}%` }} />
        )}
      </div>
      <b className={level}>{pct}%</b>
    </div>
  );
}

function SwitchRow({
  title,
  description,
  checked,
  onToggle,
}: {
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="scrow">
      <div className="scrow-l">
        <b>{title}</b>
        <small>{description}</small>
      </div>
      <div className="scrow-r">
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={title}
          className={`sw ${checked ? "on" : ""}`}
          onClick={onToggle}
        />
      </div>
    </div>
  );
}

function SettingsNavIcon({ name }: { name: (typeof SETTINGS_NAV)[number]["icon"] }) {
  if (name === "gear") {
    return (
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  return <Icon name={name} />;
}

export function SettingsView(props: SettingsViewProps) {
  const { snapshot, settingsTab, onDeleteProfile, onUpdateProfile } = props;
  const activeTab = normalizeSettingsTab(settingsTab);
  const prefs = snapshot.preferences;
  const [autoCollapse, setAutoCollapse] = useAutoCollapse();

  const [addingAccount, setAddingAccount] = useState(false);
  const [newProvider, setNewProvider] = useState<Provider>("claude_code");
  const [newLabel, setNewLabel] = useState("");
  const [newModels, setNewModels] = useState(
    DEFAULT_PROVIDER_MODELS.claude_code.models.join(", "),
  );
  const [accountError, setAccountError] = useState<string | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);
  const [loginGuideProfileId, setLoginGuideProfileId] = useState<string | null>(null);

  const [rules, setRules] = useState<PermissionRule[]>(loadPermissionRules);
  const [addingRule, setAddingRule] = useState(false);
  const [ruleOp, setRuleOp] = useState("");
  const [ruleScope, setRuleScope] = useState("全部 Agent");
  const [ruleAction, setRuleAction] = useState<RuleAction>("ask");
  const [ruleError, setRuleError] = useState<string | null>(null);

  // Capture Escape to close inline forms/panels without leaving Settings
  useEffect(() => {
    if (!addingAccount && !addingRule && !loginGuideProfileId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || hasOpenOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      if (loginGuideProfileId) {
        setLoginGuideProfileId(null);
      } else if (addingAccount) {
        setAddingAccount(false);
        setAccountError(null);
      } else if (addingRule) {
        setAddingRule(false);
        setRuleError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [addingAccount, addingRule, loginGuideProfileId]);

  const patchPrefs = async (patch: Partial<Preferences>): Promise<boolean> => {
    try {
      const result = (await props.updatePreferences(patch)) as boolean | void;
      return result !== false;
    } catch (error) {
      props.reportError(error);
      return false;
    }
  };

  const persistRules = (next: PermissionRule[]) => {
    setRules(next);
    try {
      localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      props.notify("浏览器存储空间不足，权限规则未能持久化");
    }
  };

  const copyText = (text: string, label: string) => {
    if (!navigator.clipboard?.writeText) {
      props.notify("当前环境不支持自动复制，请手动选择命令");
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => props.notify(`已复制${label}`))
      .catch(() => props.notify("复制失败，请手动选择命令"));
  };

  const handleToggleDetail = (key: string) => {
    const hidden = new Set(prefs.hidden_details);
    if (hidden.has(key)) {
      hidden.delete(key);
    } else {
      hidden.add(key);
    }
    void patchPrefs({ hidden_details: Array.from(hidden) });
  };

  const handleResetDetails = async () => {
    const ok = await patchPrefs({ hidden_details: [...DEFAULT_HIDDEN_DETAILS] });
    if (ok) {
      props.notify("已恢复默认会话详情项");
    }
  };

  const handleResetPreferences = async () => {
    const confirmed = await props.confirm(
      "重置所有偏好设置",
      "将主题、编辑器、默认审批模式与通知选项恢复为默认值（保留工作区与账号）。",
      "恢复默认",
      true,
    );
    if (!confirmed) return;
    const defaults = defaultPreferences();
    const ok = await patchPrefs({ ...defaults, onboarded: true });
    if (ok) {
      props.notify("已重置偏好设置");
    }
  };

  const handleReopenOnboarding = async () => {
    const confirmed = await props.confirm(
      "重新打开首次引导",
      "将重新进入初始配置页面，不会删除已有工作区或账号。",
      "打开引导",
    );
    if (!confirmed) return;
    const ok = await patchPrefs({ onboarded: false });
    if (ok) {
      props.navigate("onboarding");
    }
  };

  const handleCreateAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label) {
      setAccountError("请填写账号名称");
      return;
    }
    const duplicate = snapshot.profiles.some(
      (p) =>
        p.provider === newProvider &&
        p.label.trim().toLowerCase() === label.toLowerCase(),
    );
    if (duplicate) {
      setAccountError(`该提供方下已存在名为「${label}」的账号`);
      return;
    }
    const parsedModels = Array.from(
      new Set(
        newModels
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
    const fallback = DEFAULT_PROVIDER_MODELS[newProvider];
    const finalModels = parsedModels.length > 0 ? parsedModels : [...fallback.models];
    setAccountError(null);
    setSavingAccount(true);
    try {
      let created: ProviderProfile;
      if (isTauriRuntime()) {
        created = await desktop.addProfile(newProvider, label, finalModels);
      } else {
        created = {
          id: crypto.randomUUID(),
          provider: newProvider,
          label,
          models: finalModels,
          auth_strategy: "isolated_home",
          isolated_home: "",
          plan: fallback.plan,
        };
      }
      props.addProfile(created);
      props.notify(`已添加账号 ${providerNames[newProvider]} · ${created.label}`);
      setNewLabel("");
      setAddingAccount(false);
      setLoginGuideProfileId(created.id);
    } catch (error) {
      props.reportError(error);
    } finally {
      setSavingAccount(false);
    }
  };

  const handleRenameProfile = async (profile: ProviderProfile) => {
    if (!onUpdateProfile) return;
    const next = await props.prompt("重命名账号", profile.label, "保存");
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed) {
      props.notify("账号名称不能为空");
      return;
    }
    try {
      const ok = await onUpdateProfile({ ...profile, label: trimmed });
      if (ok !== false) props.notify(`已重命名账号为「${trimmed}」`);
    } catch (error) {
      props.reportError(error);
    }
  };

  const handleDeleteProfile = async (profile: ProviderProfile) => {
    if (!onDeleteProfile) return;
    const confirmed = await props.confirm(
      "移除账号",
      `将从配置中移除「${providerNames[profile.provider]} · ${profile.label}」。已有会话记录不会被删除。`,
      "移除",
      true,
    );
    if (!confirmed) return;
    try {
      const ok = await onDeleteProfile(profile.id);
      if (ok !== false) {
        if (loginGuideProfileId === profile.id) setLoginGuideProfileId(null);
        props.notify(`已移除账号「${profile.label}」`);
      }
    } catch (error) {
      props.reportError(error);
    }
  };

  const handleAddRule = (event: React.FormEvent) => {
    event.preventDefault();
    const op = ruleOp.trim();
    const scope = ruleScope.trim() || "全部 Agent";
    if (!op) {
      setRuleError("请填写操作描述");
      return;
    }
    const exists = rules.some(
      (item) =>
        item.operation.trim().toLowerCase() === op.toLowerCase() &&
        item.scope.trim().toLowerCase() === scope.toLowerCase(),
    );
    if (exists) {
      setRuleError("已存在相同操作与范围的规则");
      return;
    }
    const next: PermissionRule[] = [
      ...rules,
      {
        id: crypto.randomUUID(),
        operation: op,
        scope,
        action: ruleAction,
        custom: true,
      },
    ];
    persistRules(next);
    setRuleOp("");
    setRuleScope("全部 Agent");
    setRuleAction("ask");
    setRuleError(null);
    setAddingRule(false);
    props.notify("已添加权限规则");
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    const next = [...rules];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    persistRules(next);
  };

  const visibleCount = DETAIL_ITEMS.filter(
    (item) => !prefs.hidden_details.includes(item.key),
  ).length;

  const quietStart = prefs.quiet_start ?? "";
  const quietEnd = prefs.quiet_end ?? "";
  const quietError =
    (Boolean(quietStart) !== Boolean(quietEnd))
      ? "请同时填写勿扰开始和结束时间，或清除两者"
      : quietStart && quietEnd && quietStart === quietEnd
        ? "开始时间与结束时间不能相同"
        : null;

  const loginProfile = loginGuideProfileId
    ? snapshot.profiles.find((p) => p.id === loginGuideProfileId) ?? null
    : null;

  const [detailsOpen, setDetailsOpen] = useState(false);

  const renderGeneral = () => {
    const themeOptions: Array<{ value: Theme; label: string }> = [
      { value: "light", label: "浅色" },
      { value: "dark", label: "深色" },
      { value: "system", label: "跟随系统" },
    ];

    return (
      <>
        <div className="scard-label">外观</div>
        <div className="scard">
          <div className="scrow">
            <div className="scrow-l">
              <b>界面主题</b>
              <small>孔雀石浅色纸面、深色煤黑或跟随系统外观</small>
            </div>
            <div className="scrow-r">
              <div className="sseg" role="radiogroup" aria-label="主题">
                {themeOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={prefs.theme === option.value}
                    className={prefs.theme === option.value ? "on" : ""}
                    onClick={() => void patchPrefs({ theme: option.value })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="scrow">
            <div className="scrow-l">
              <b>会话详情卡片</b>
              <small>自定义右侧详情卡片按需显示的字段</small>
            </div>
            <div className="scrow-r">
              <button
                type="button"
                className="btn sec"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                已开启 {visibleCount}/{DETAIL_ITEMS.length} 项
                <Icon name="down" size={12} />
              </button>
            </div>
          </div>

          {detailsOpen && (
            <>
              <div className="set-detail-grid">
                {DETAIL_ITEMS.map((item) => {
                  const visible = !prefs.hidden_details.includes(item.key);
                  return (
                    <div key={item.key} className="set-detail-item">
                      <span
                        style={{
                          color: visible ? "var(--fg)" : "var(--muted)",
                        }}
                      >
                        {item.label}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={visible}
                        aria-label={item.label}
                        className={`sw ${visible ? "on" : ""}`}
                        onClick={() => handleToggleDetail(item.key)}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="scrow">
                <div className="scrow-l">
                  <small>仅影响右侧详情分组卡显示，不删除任何会话数据。</small>
                </div>
                <div className="scrow-r">
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void handleResetDetails()}
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="scard-label">通知与提醒</div>
        <div className="scard">
          <SwitchRow
            title="会话完成"
            description="完成后发到收件箱，并在后台时发送系统通知"
            checked={prefs.notify_done}
            onToggle={() => void patchPrefs({ notify_done: !prefs.notify_done })}
          />

          <SwitchRow
            title="需要审批"
            description="等待批准时立即通知，不受勿扰时段影响"
            checked={prefs.notify_approval}
            onToggle={() =>
              void patchPrefs({ notify_approval: !prefs.notify_approval })
            }
          />

          <div className="scrow">
            <div className="scrow-l">
              <b>勿扰时段</b>
              <small>该时段内完成通知只记入收件箱（支持跨夜，例如 22:00 – 08:00）</small>
            </div>
            <div className="scrow-r" style={{ flexWrap: "wrap" }}>
              <input
                type="time"
                className="tinput sm"
                aria-label="勿扰开始时间"
                style={{ width: 104, fontFamily: "var(--mono)" }}
                value={quietStart}
                onChange={(event) =>
                  void patchPrefs({ quiet_start: event.target.value || null })
                }
              />
              <span style={{ color: "var(--faint)" }}>–</span>
              <input
                type="time"
                className="tinput sm"
                aria-label="勿扰结束时间"
                style={{ width: 104, fontFamily: "var(--mono)" }}
                value={quietEnd}
                onChange={(event) =>
                  void patchPrefs({ quiet_end: event.target.value || null })
                }
              />
              {(quietStart || quietEnd) && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() =>
                    void patchPrefs({ quiet_start: null, quiet_end: null })
                  }
                >
                  清除
                </button>
              )}
            </div>
          </div>
          {quietError && <div className="set-field-err">{quietError}</div>}
        </div>
        <p className="hint">
          通知偏好已随桌面端配置保存；系统原生弹窗通知将在后续引擎版本中接入。
        </p>

        <div className="set-danger-zone">
          <h3>危险区域</h3>
          <div className="set-danger-row">
            <div>
              <b>重新运行首次引导</b>
              <small>再次查看账号检测、项目文件夹和默认审批配置</small>
            </div>
            <button
              type="button"
              className="btn sec"
              onClick={() => void handleReopenOnboarding()}
            >
              打开引导
            </button>
          </div>
          <div className="set-danger-row">
            <div>
              <b>重置所有偏好设置</b>
              <small>恢复主题、编辑器、审批模式与通知为默认值</small>
            </div>
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => void handleResetPreferences()}
            >
              重置偏好
            </button>
          </div>
        </div>
      </>
    );
  };

  const renderChat = () => (
    <>
      <div className="scard-label">发送策略</div>
      <div className="scard">
        <div className="scrow">
          <div className="scrow-l">
            <b>执行中发送消息</b>
            <small>默认立即发送；排队等待会将新指令加入本轮之后</small>
          </div>
          <div className="scrow-r">
            <div className="sseg" role="radiogroup" aria-label="执行中发送消息">
              {(
                [
                  { value: "steer", label: "立即插话" },
                  { value: "queue", label: "排队等待" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.send_mode === option.value}
                  className={prefs.send_mode === option.value ? "on" : ""}
                  onClick={() => void patchPrefs({ send_mode: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <SwitchRow
          title="按 Enter 发送"
          description="关闭后使用 Ctrl + Enter 发送任务，Enter 用于换行"
          checked={prefs.enter_to_send}
          onToggle={() =>
            void patchPrefs({ enter_to_send: !prefs.enter_to_send })
          }
        />

        <div className="scrow">
          <div className="scrow-l">
            <b>默认审批模式</b>
            <small>新会话执行命令与写入文件前的默认策略</small>
          </div>
          <div className="scrow-r">
            <div className="sseg" role="radiogroup" aria-label="默认审批模式">
              {APPROVAL_MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.default_mode === option.value}
                  className={prefs.default_mode === option.value ? "on" : ""}
                  onClick={() => void patchPrefs({ default_mode: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="scard-label">阅读与动效</div>
      <div className="scard">
        <SwitchRow
          title="滚动时自动收起输入框"
          description="向上浏览历史消息时折叠底部输入框，释放阅读空间"
          checked={autoCollapse}
          onToggle={() => setAutoCollapse(!autoCollapse)}
        />

        <SwitchRow
          title="减少动效"
          description="关闭界面过渡和动态效果，加载图形显示完整静态笔画"
          checked={prefs.reduce_motion}
          onToggle={() =>
            void patchPrefs({ reduce_motion: !prefs.reduce_motion })
          }
        />
      </div>

      <p className="hint">
        Codex 支持原生轮次插话（turn/steer）；Claude Code 与 Antigravity 在立即插话模式下会中断当前轮次并优先执行新指令。推理力度按各模型实际支持的参数显示。
      </p>
    </>
  );

  const renderAccounts = () => (
    <>
      <div className="scard-label">
        <span>已配置的账号</span>
        <span className="sp" />
        <button
          type="button"
          className="btn sec"
          onClick={() => {
            setAccountError(null);
            setAddingAccount((open) => !open);
          }}
        >
          <Icon name="plus" />
          添加账号
        </button>
      </div>

      {addingAccount && (
        <form
          className="set-panel"
          onSubmit={(event) => void handleCreateAccount(event)}
        >
          <dl className="dl2" style={{ margin: 0 }}>
            <dt>提供方</dt>
            <dd>
              <div className="seg2 set-seg-wrap" role="radiogroup" aria-label="选择提供方">
                {(["claude_code", "codex", "antigravity"] as const).map(
                  (provider) => (
                    <button
                      key={provider}
                      type="button"
                      role="radio"
                      aria-checked={newProvider === provider}
                      className={newProvider === provider ? "on" : ""}
                      onClick={() => {
                        setNewProvider(provider);
                        setNewModels(
                          DEFAULT_PROVIDER_MODELS[provider].models.join(", "),
                        );
                        setAccountError(null);
                      }}
                    >
                      {providerNames[provider]}
                    </button>
                  ),
                )}
              </div>
            </dd>
            <dt>
              <label htmlFor="acc-label" className="set-field-label">
                账号名称
              </label>
            </dt>
            <dd>
              <input
                id="acc-label"
                className="tinput sm"
                placeholder="例如：工作号 / 个人号"
                value={newLabel}
                onChange={(event) => {
                  setNewLabel(event.target.value);
                  if (accountError) setAccountError(null);
                }}
              />
            </dd>
            <dt>
              <label htmlFor="acc-models" className="set-field-label">
                可用模型
              </label>
            </dt>
            <dd>
              <input
                id="acc-models"
                className="tinput sm"
                placeholder="以逗号分隔模型名"
                value={newModels}
                onChange={(event) => setNewModels(event.target.value)}
              />
            </dd>
          </dl>
          {accountError && <div className="set-field-err">{accountError}</div>}
          <div className="inline-acts" style={{ justifyContent: "flex-end", marginTop: 12 }}>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setAddingAccount(false);
                setAccountError(null);
              }}
            >
              取消 <kbd>Esc</kbd>
            </button>
            <button
              type="submit"
              className="btn pri"
              disabled={savingAccount}
            >
              {savingAccount && <Loader kind="coding" size={13} />}
              {savingAccount ? "创建中…" : "创建账号"}
            </button>
          </div>
        </form>
      )}

      {loginProfile && (() => {
        const guide = buildLoginGuide(loginProfile);
        const detected = snapshot.detected.includes(loginProfile.provider);
        return (
          <div className="set-panel" role="region" aria-label="隔离账号登录指引">
            <div className="set-login-head">
              <ProviderLogo provider={loginProfile.provider} size={15} />
              <b>
                {providerNames[loginProfile.provider]} · {loginProfile.label} 登录指引
              </b>
              <span className="sp" />
              <button
                type="button"
                className="ib"
                aria-label="关闭登录指引"
                onClick={() => setLoginGuideProfileId(null)}
              >
                <Icon name="x" size={13} />
              </button>
            </div>
            <p style={{ color: "var(--muted)", fontSize: 12.5, lineHeight: 1.65 }}>
              为避免读取或覆盖系统默认凭据，Sonnet 不会自动弹出外部登录。
              {!detected && (
                <span style={{ color: "var(--warn)" }}>
                  {" "}当前未检测到该 CLI，请先安装后再执行以下命令。
                </span>
              )}
            </p>
            <div className="set-cmd-box">
              <code>{guide.isolatedHome}</code>
              <button
                type="button"
                className="btn ghost"
                onClick={() => copyText(guide.isolatedHome, "隔离目录路径")}
              >
                <Icon name="copy" size={12} />
                复制路径
              </button>
            </div>
            <div className="set-cmd-box">
              <code>{guide.command}</code>
              <button
                type="button"
                className="btn sec"
                onClick={() => copyText(guide.command, "登录命令")}
              >
                <Icon name="copy" size={12} />
                复制命令
              </button>
            </div>
            <small style={{ color: "var(--faint)", fontSize: 11.5 }}>
              在独立的 PowerShell 终端运行上述命令即可将凭据隔离保存到 <code>{guide.envVar}</code>。
            </small>
          </div>
        );
      })()}

      {snapshot.profiles.length === 0 ? (
        <div className="scard scard-pad" style={{ color: "var(--muted)", fontSize: 13 }}>
          还没有添加账号。点击上方「添加账号」创建隔离的 CLI 配置。
        </div>
      ) : (
        <div className="scard">
          {snapshot.profiles.map((profile) => {
          const sessionLimit = snapshot.limits.find(
            (limit) => limit.profile_id === profile.id && limit.kind === "session",
          );
          const weeklyLimit = snapshot.limits.find(
            (limit) => limit.profile_id === profile.id && limit.kind === "weekly",
          );
          return (
            <div key={profile.id} className="set-account-row">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <ProviderLogo provider={profile.provider} size={15} />
                  <b style={{ fontWeight: 550 }}>
                    {providerNames[profile.provider]} · {profile.label}
                  </b>
                  {profile.plan && (
                    <span className="tag t-queue">{profile.plan}</span>
                  )}
                </div>
                <div
                  style={{
                    color: "var(--muted)",
                    fontSize: 12,
                    fontFamily: "var(--mono)",
                    marginTop: 3,
                    paddingLeft: 23,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {profile.models.join(" / ") || "未指定模型"}
                </div>
                {profile.isolated_home && (
                  <div className="set-account-path" title={profile.isolated_home}>
                    {profile.isolated_home}
                  </div>
                )}
              </div>
              <div>
                <QuotaLine label="5 小时" window={sessionLimit} />
                <QuotaLine label="本周" window={weeklyLimit} />
              </div>
              <div className="set-account-acts">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setLoginGuideProfileId(profile.id)}
                >
                  登录指引
                </button>
                {onUpdateProfile && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void handleRenameProfile(profile)}
                  >
                    重命名
                  </button>
                )}
                {onDeleteProfile && (
                  <button
                    type="button"
                    className="btn ghost danger"
                    onClick={() => void handleDeleteProfile(profile)}
                  >
                    移除
                  </button>
                )}
              </div>
            </div>
          );
        })}
        </div>
      )}

      <div className="inline-acts" style={{ marginTop: 14 }}>
        <button
          type="button"
          className="btn ghost"
          onClick={() => props.navigate("usage")}
        >
          查看用量与限制
        </button>
      </div>

      <p className="hint">
        每个账号使用独立的配置目录隔离凭据。拿不到官方额度时显示「本地统计」，不阻塞对话流程。
        {(!onUpdateProfile || !onDeleteProfile) && " 账号重命名与移除需后端接口接入后启用。"}
      </p>
    </>
  );

  const renderWorkspace = () => (
    <>
      <div className="scard-label">工作树与编辑器</div>
      <div className="scard">
        <SwitchRow
          title="新会话默认使用独立工作树"
          description="每个会话在独立的 Git worktree 分支上改动"
          checked={prefs.worktree}
          onToggle={() => void patchPrefs({ worktree: !prefs.worktree })}
        />
        <div className="scrow">
          <div className="scrow-l">
            <b>默认编辑器</b>
            <small>“在编辑器中打开”使用的外部程序</small>
          </div>
          <div className="scrow-r">
            <button
              type="button"
              className="btn sec"
              onClick={(event) => {
                const currentEditor = prefs.editor || "VS Code";
                props.menu(
                  event.currentTarget,
                  EDITOR_OPTIONS.map((editor) => ({
                    label: editor,
                    checked: currentEditor === editor,
                    run: () => void patchPrefs({ editor }),
                  })),
                );
              }}
            >
              {prefs.editor || "VS Code"}
              <Icon name="down" className="dd" />
            </button>
          </div>
        </div>
      </div>

      <div className="scard-label">
        <span>权限规则</span>
        <span className="sp" />
        <button
          type="button"
          className="btn sec"
          onClick={() => {
            setRuleError(null);
            setAddingRule((open) => !open);
          }}
        >
          <Icon name="plus" />
          添加规则
        </button>
      </div>
      {addingRule && (
        <form className="set-panel" onSubmit={handleAddRule}>
          <dl className="dl2" style={{ margin: 0 }}>
            <dt>
              <label htmlFor="rule-op" className="set-field-label">
                操作描述
              </label>
            </dt>
            <dd>
              <input
                id="rule-op"
                className="tinput sm"
                placeholder="例如：访问外部网络"
                value={ruleOp}
                onChange={(event) => {
                  setRuleOp(event.target.value);
                  if (ruleError) setRuleError(null);
                }}
              />
            </dd>
            <dt>
              <label htmlFor="rule-scope" className="set-field-label">
                适用范围
              </label>
            </dt>
            <dd>
              <input
                id="rule-scope"
                className="tinput sm"
                placeholder="全部 Agent"
                value={ruleScope}
                onChange={(event) => {
                  setRuleScope(event.target.value);
                  if (ruleError) setRuleError(null);
                }}
              />
            </dd>
            <dt>处理方式</dt>
            <dd>
              <div className="seg2 set-seg-wrap" role="radiogroup" aria-label="规则处理方式">
                {(["allow", "ask", "deny"] as const).map((action) => (
                  <button
                    key={action}
                    type="button"
                    role="radio"
                    aria-checked={ruleAction === action}
                    className={ruleAction === action ? "on" : ""}
                    onClick={() => setRuleAction(action)}
                  >
                    {ruleActionMeta(action).label}
                  </button>
                ))}
              </div>
            </dd>
          </dl>
          {ruleError && <div className="set-field-err" style={{ padding: "8px 0 0" }}>{ruleError}</div>}
          <div className="inline-acts" style={{ justifyContent: "flex-end", marginTop: 10 }}>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setAddingRule(false);
                setRuleError(null);
              }}
            >
              取消 <kbd>Esc</kbd>
            </button>
            <button type="submit" className="btn pri">
              添加
            </button>
          </div>
        </form>
      )}
      <div className="scard scard-pad">
        <table className="t prt set-perm-table">
          <thead>
            <tr>
              <th>操作</th>
              <th>适用于</th>
              <th>处理</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((rule, index) => {
              const meta = ruleActionMeta(rule.action);
              return (
                <tr key={rule.id}>
                  <td>{rule.operation}</td>
                  <td style={{ color: "var(--muted)", fontFamily: "var(--font)" }}>
                    {rule.scope}
                  </td>
                  <td>
                    <span className="set-rule-acts">
                      <button
                        type="button"
                        className={`btn ghost ${meta.cls}`}
                        onClick={() =>
                          persistRules(
                            rules.map((item) =>
                              item.id === rule.id
                                ? { ...item, action: nextRuleAction(item.action) }
                                : item,
                            ),
                          )
                        }
                        title="点击切换：允许 / 询问 / 拒绝"
                      >
                        {meta.label}
                        <Icon name="down" size={12} />
                      </button>
                      <button
                        type="button"
                        className="ib"
                        aria-label="上移规则"
                        title="上移规则"
                        disabled={index === 0}
                        style={{ width: 22, height: 22, transform: "rotate(180deg)" }}
                        onClick={() => moveRule(index, -1)}
                      >
                        <Icon name="down" size={12} />
                      </button>
                      <button
                        type="button"
                        className="ib"
                        aria-label="下移规则"
                        title="下移规则"
                        disabled={index === rules.length - 1}
                        style={{ width: 22, height: 22 }}
                        onClick={() => moveRule(index, 1)}
                      >
                        <Icon name="down" size={12} />
                      </button>
                      {rule.custom && (
                        <button
                          type="button"
                          className="ib"
                          aria-label="删除规则"
                          title="删除规则"
                          style={{ width: 22, height: 22 }}
                          onClick={() =>
                            persistRules(rules.filter((item) => item.id !== rule.id))
                          }
                        >
                          <Icon name="x" size={12} />
                        </button>
                      )}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginBottom: 18 }}>
        规则从上到下匹配；未命中时按当前会话审批模式处理（当前默认：
        {APPROVAL_MODE_OPTIONS.find((item) => item.value === prefs.default_mode)?.label ??
          prefs.default_mode}
        ）。以上规则目前暂存于本地界面偏好，尚未与 Rust 后端审批引擎强制联动。
      </p>

      <div className="scard-label">MCP 工具</div>
      <div className="scard scard-pad">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          <Icon name="layers" size={16} />
          <b style={{ fontWeight: 550 }}>未检测到已连接的 MCP 服务器</b>
        </div>
        <p style={{ color: "var(--muted)", fontSize: 12.5, lineHeight: 1.7 }}>
          当前工作区尚未配置 <code>.sonnet/mcp.json</code>。配置外部 MCP 服务器后，这里会列出连接状态与工具数量；工具首次调用时按「权限规则」处理。
        </p>
      </div>
      <p className="hint">
        MCP 服务器管理正在接入中。目前不会展示模拟的已连接服务，避免混淆实际运行状态。
      </p>
    </>
  );

  const renderKeys = () => (
    <div className="scard">
      {KEYBINDINGS.map((item) => (
        <div className="scrow" key={item.action}>
          <div className="scrow-l">
            <b>{item.action}</b>
          </div>
          <div className="scrow-r">
            <span className="skey">{item.keys}</span>
          </div>
        </div>
      ))}
    </div>
  );

  const renderAbout = () => (
    <div className="scard">
      <div className="scrow">
        <div className="scrow-l">
          <b>版本</b>
          <small>Sonnet 桌面工作台</small>
        </div>
        <div className="scrow-r">
          <span className="skey">v0.1.0</span>
        </div>
      </div>
      <div className="scrow">
        <div className="scrow-l">
          <b>表面系统</b>
          <small>孔雀石明暗双主题 · 浅纸 / 深煤</small>
        </div>
        <div className="scrow-r">
          <span className="skey">Malachite</span>
        </div>
      </div>
      <div className="scrow">
        <div className="scrow-l">
          <b>状态动效</b>
          <small>统一笔画描边 Loader · 共享时钟与后台暂停</small>
        </div>
        <div className="scrow-r">
          <span style={{ fontSize: 12, color: "var(--muted)" }}>已内置</span>
        </div>
      </div>
      <div className="scrow">
        <div className="scrow-l">
          <b>品牌标识</b>
          <small>保留真实模型提供方标识</small>
        </div>
        <div className="scrow-r">
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            Claude · Codex · Antigravity
          </span>
        </div>
      </div>
    </div>
  );

  const renderBody = () => {
    switch (activeTab) {
      case "general":
        return renderGeneral();
      case "chat":
        return renderChat();
      case "accounts":
        return renderAccounts();
      case "workspace":
        return renderWorkspace();
      case "keys":
        return renderKeys();
      case "about":
        return renderAbout();
    }
  };

  const navMeta =
    SETTINGS_NAV.find((item) => item.id === activeTab) ?? SETTINGS_NAV[0];

  return (
    <section className="view show" id="v-settings">
      <div className="set-shell">
        <aside className="set-side">
          <div className="set-side-title">设置</div>
          <div role="tablist" aria-label="设置分类">
            {SETTINGS_NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={activeTab === item.id}
                className={`set-nav-item${activeTab === item.id ? " act" : ""}`}
                onClick={() => props.navigate("settings", item.id)}
              >
                <SettingsNavIcon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </aside>
        <main className="set-main" role="tabpanel">
          <div className="set-inner">
            <div className="set-hdr">
              <h1>{navMeta.label}</h1>
              <p>{navMeta.subtitle}</p>
            </div>
            {renderBody()}
          </div>
        </main>
      </div>
    </section>
  );
}

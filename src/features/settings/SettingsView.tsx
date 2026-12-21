import { useState } from "react";
import { Icon, ProviderLogo } from "../../components/visual";
import type {
  LimitWindow,
  Preferences,
  Provider,
  ProviderProfile,
  Theme,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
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
  type PermissionRule,
  type RuleAction,
} from "./constants";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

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
    <div className="srow">
      <div>
        <b>{title}</b>
        <small>{description}</small>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        className={`sw ${checked ? "on" : ""}`}
        onClick={onToggle}
      />
    </div>
  );
}

export function SettingsView(props: ViewProps) {
  const { snapshot, settingsTab } = props;
  const prefs = snapshot.preferences;

  const [addingAccount, setAddingAccount] = useState(false);
  const [newProvider, setNewProvider] = useState<Provider>("claude_code");
  const [newLabel, setNewLabel] = useState("");
  const [newModels, setNewModels] = useState(
    DEFAULT_PROVIDER_MODELS.claude_code.models.join(", "),
  );
  const [savingAccount, setSavingAccount] = useState(false);

  const [rules, setRules] = useState<PermissionRule[]>(loadPermissionRules);
  const [addingRule, setAddingRule] = useState(false);
  const [ruleOp, setRuleOp] = useState("");
  const [ruleScope, setRuleScope] = useState("全部 Agent");
  const [ruleAction, setRuleAction] = useState<RuleAction>("ask");

  const patchPrefs = (patch: Partial<Preferences>) => {
    void props.updatePreferences(patch).catch(props.reportError);
  };

  const persistRules = (next: PermissionRule[]) => {
    setRules(next);
    try {
      localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota issues in restricted environments.
    }
  };

  const handleToggleDetail = (key: string) => {
    const hidden = new Set(prefs.hidden_details);
    if (hidden.has(key)) {
      hidden.delete(key);
    } else {
      hidden.add(key);
    }
    patchPrefs({ hidden_details: Array.from(hidden) });
  };

  const handleResetDetails = () => {
    patchPrefs({ hidden_details: [...DEFAULT_HIDDEN_DETAILS] });
    props.notify("已恢复默认会话详情项");
  };

  const handleCreateAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label) {
      props.notify("请填写账号名称");
      return;
    }
    const models = newModels
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const fallback = DEFAULT_PROVIDER_MODELS[newProvider];
    const finalModels = models.length > 0 ? models : [...fallback.models];
    setSavingAccount(true);
    try {
      if (isTauriRuntime()) {
        const profile = await desktop.addProfile(
          newProvider,
          label,
          finalModels,
        );
        props.addProfile(profile);
        props.notify(`已添加账号 ${providerNames[newProvider]} · ${profile.label}`);
      } else {
        const profile: ProviderProfile = {
          id: crypto.randomUUID(),
          provider: newProvider,
          label,
          models: finalModels,
          auth_strategy: "isolated_home",
          isolated_home: "",
          plan: fallback.plan,
        };
        props.addProfile(profile);
        props.notify(`已添加账号 ${providerNames[newProvider]} · ${label}`);
      }
      setNewLabel("");
      setAddingAccount(false);
    } catch (error) {
      props.reportError(error);
    } finally {
      setSavingAccount(false);
    }
  };

  const handleLogin = async (profile: ProviderProfile) => {
    if (isTauriRuntime()) {
      try {
        await desktop.login(profile.id);
        props.notify(`已启动 ${providerNames[profile.provider]} 登录流程`);
      } catch (error) {
        props.reportError(error);
      }
      return;
    }
    const hint =
      profile.provider === "claude_code"
        ? "claude login"
        : profile.provider === "codex"
          ? "codex login"
          : "agy auth";
    props.notify(`请在桌面端或终端运行 ${hint} 完成登录`);
  };

  const handleAddRule = (event: React.FormEvent) => {
    event.preventDefault();
    const op = ruleOp.trim();
    if (!op) return;
    const next: PermissionRule[] = [
      ...rules,
      {
        id: crypto.randomUUID(),
        operation: op,
        scope: ruleScope.trim() || "全部 Agent",
        action: ruleAction,
        custom: true,
      },
    ];
    persistRules(next);
    setRuleOp("");
    setRuleScope("全部 Agent");
    setRuleAction("ask");
    setAddingRule(false);
  };

  const visibleCount = DETAIL_ITEMS.filter(
    (item) => !prefs.hidden_details.includes(item.key),
  ).length;

  const renderGeneral = () => (
    <>
      <div className="srow">
        <div>
          <b>默认编辑器</b>
          <small>“在编辑器中打开”使用的外部程序</small>
        </div>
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
                run: () => patchPrefs({ editor }),
              })),
            );
          }}
        >
          {prefs.editor || "VS Code"}
          <Icon name="down" className="dd" />
        </button>
      </div>

      <SwitchRow
        title="按 Enter 发送"
        description="关闭后使用 Ctrl + Enter 发送任务，Enter 用于换行"
        checked={prefs.enter_to_send}
        onToggle={() => patchPrefs({ enter_to_send: !prefs.enter_to_send })}
      />

      <SwitchRow
        title="新会话默认使用独立工作树"
        description="每个会话在独立的 Git worktree 分支上改动"
        checked={prefs.worktree}
        onToggle={() => patchPrefs({ worktree: !prefs.worktree })}
      />

      <div className="srow">
        <div>
          <b>默认审批模式</b>
          <small>新会话执行命令与写入文件前的默认策略</small>
        </div>
        <div className="seg2" role="radiogroup" aria-label="默认审批模式">
          {APPROVAL_MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={prefs.default_mode === option.value}
              className={prefs.default_mode === option.value ? "on" : ""}
              onClick={() => patchPrefs({ default_mode: option.value })}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    </>
  );

  const renderAppearance = () => {
    const themeOptions: Array<{ value: Theme; label: string }> = [
      { value: "dark", label: "深色" },
      { value: "light", label: "浅色" },
      { value: "system", label: "跟随系统" },
    ];
    const textureOptions: Array<{ value: number; label: string }> = [
      { value: 0, label: "关" },
      { value: 1, label: "淡" },
      { value: 2, label: "标准" },
    ];

    return (
      <>
        <div className="srow">
          <div>
            <b>主题</b>
            <small>深色、浅色或跟随系统外观</small>
          </div>
          <div className="seg2" role="radiogroup" aria-label="主题">
            {themeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={prefs.theme === option.value}
                className={prefs.theme === option.value ? "on" : ""}
                onClick={() => patchPrefs({ theme: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="srow">
          <div>
            <b>背景纹理</b>
            <small>星浪 ASCII 纹理的浓度</small>
          </div>
          <div className="seg2" role="radiogroup" aria-label="背景纹理">
            {textureOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={prefs.texture === option.value}
                className={prefs.texture === option.value ? "on" : ""}
                onClick={() => patchPrefs({ texture: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <SwitchRow
          title="减少动效"
          description="关闭界面过渡和背景视频动画"
          checked={prefs.reduce_motion}
          onToggle={() => patchPrefs({ reduce_motion: !prefs.reduce_motion })}
        />

        <div className="shead" style={{ maxWidth: 640 }}>
          会话详情卡（已开启 {visibleCount}/{DETAIL_ITEMS.length} 项）
          <span className="sp" />
          <button
            type="button"
            className="btn ghost"
            style={{ height: 24, fontSize: 12 }}
            onClick={handleResetDetails}
          >
            恢复默认
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            columnGap: 32,
            maxWidth: 640,
            marginTop: 6,
          }}
        >
          {DETAIL_ITEMS.map((item) => {
            const visible = !prefs.hidden_details.includes(item.key);
            return (
              <div
                key={item.key}
                className="srow"
                style={{ padding: "8px 0", cursor: "pointer" }}
                onClick={() => handleToggleDetail(item.key)}
              >
                <div>
                  <span style={{ fontSize: 13, color: visible ? "var(--fg)" : "var(--muted)" }}>
                    {item.label}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={visible}
                  aria-label={item.label}
                  className={`sw ${visible ? "on" : ""}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleToggleDetail(item.key);
                  }}
                />
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const renderAccounts = () => (
    <>
      <div className="shead" style={{ marginTop: 0, maxWidth: 640 }}>
        已配置的账号
        <span className="sp" />
        <button
          type="button"
          className="btn sec"
          onClick={() => setAddingAccount((open) => !open)}
        >
          <Icon name="plus" />
          添加账号
        </button>
      </div>

      {addingAccount && (
        <form
          onSubmit={(event) => void handleCreateAccount(event)}
          style={{
            background: "var(--tier2)",
            borderRadius: "var(--rl)",
            padding: "14px 16px",
            margin: "10px 0 18px",
            maxWidth: 640,
          }}
        >
          <dl className="dl2" style={{ margin: 0 }}>
            <dt>提供方</dt>
            <dd>
              <div className="seg2">
                {(["claude_code", "codex", "antigravity"] as const).map(
                  (provider) => (
                    <button
                      key={provider}
                      type="button"
                      className={newProvider === provider ? "on" : ""}
                      onClick={() => {
                        setNewProvider(provider);
                        setNewModels(
                          DEFAULT_PROVIDER_MODELS[provider].models.join(", "),
                        );
                      }}
                    >
                      {providerNames[provider]}
                    </button>
                  ),
                )}
              </div>
            </dd>
            <dt>账号名称</dt>
            <dd>
              <input
                className="tinput sm"
                placeholder="例如：工作号 / 个人号"
                value={newLabel}
                onChange={(event) => setNewLabel(event.target.value)}
              />
            </dd>
            <dt>可用模型</dt>
            <dd>
              <input
                className="tinput sm"
                placeholder="以逗号分隔模型名"
                value={newModels}
                onChange={(event) => setNewModels(event.target.value)}
              />
            </dd>
          </dl>
          <div className="inline-acts" style={{ justifyContent: "flex-end", marginTop: 12 }}>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setAddingAccount(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn pri"
              disabled={savingAccount}
            >
              创建账号
            </button>
          </div>
        </form>
      )}

      {snapshot.profiles.length === 0 ? (
        <div
          style={{
            background: "var(--tier2)",
            borderRadius: "var(--rl)",
            padding: "18px 20px",
            maxWidth: 640,
            marginTop: 8,
            color: "var(--muted)",
            fontSize: 13,
          }}
        >
          还没有添加账号。点击上方「添加账号」创建隔离的 CLI 配置。
        </div>
      ) : (
        snapshot.profiles.map((profile) => {
          const sessionLimit = snapshot.limits.find(
            (limit) => limit.profile_id === profile.id && limit.kind === "session",
          );
          const weeklyLimit = snapshot.limits.find(
            (limit) => limit.profile_id === profile.id && limit.kind === "weekly",
          );
          return (
            <div
              key={profile.id}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) 210px auto",
                alignItems: "center",
                gap: 20,
                padding: "12px 0",
                maxWidth: 640,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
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
              </div>
              <div>
                <QuotaLine label="5 小时" window={sessionLimit} />
                <QuotaLine label="本周" window={weeklyLimit} />
              </div>
              <button
                type="button"
                className="btn ghost"
                onClick={() => void handleLogin(profile)}
              >
                登录
              </button>
            </div>
          );
        })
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
      </p>
    </>
  );

  const renderMcp = () => (
    <>
      <div className="shead" style={{ marginTop: 0, maxWidth: 640 }}>
        已配置的服务器
      </div>
      <div
        style={{
          background: "var(--tier2)",
          borderRadius: "var(--rl)",
          padding: "20px",
          maxWidth: 640,
          marginTop: 8,
        }}
      >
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

  const renderPermissions = () => (
    <>
      <div className="shead" style={{ marginTop: 0, maxWidth: 640 }}>
        规则从上到下匹配，命中第一条即生效
        <span className="sp" />
        <button
          type="button"
          className="btn sec"
          onClick={() => setAddingRule((open) => !open)}
        >
          <Icon name="plus" />
          添加规则
        </button>
      </div>

      {addingRule && (
        <form
          onSubmit={handleAddRule}
          style={{
            background: "var(--tier2)",
            borderRadius: "var(--rl)",
            padding: "12px 14px",
            margin: "10px 0 14px",
            maxWidth: 640,
          }}
        >
          <dl className="dl2" style={{ margin: 0 }}>
            <dt>操作描述</dt>
            <dd>
              <input
                className="tinput sm"
                placeholder="例如：访问外部网络"
                value={ruleOp}
                onChange={(event) => setRuleOp(event.target.value)}
              />
            </dd>
            <dt>适用范围</dt>
            <dd>
              <input
                className="tinput sm"
                placeholder="全部 Agent"
                value={ruleScope}
                onChange={(event) => setRuleScope(event.target.value)}
              />
            </dd>
            <dt>处理方式</dt>
            <dd>
              <div className="seg2">
                {(["allow", "ask", "deny"] as const).map((action) => (
                  <button
                    key={action}
                    type="button"
                    className={ruleAction === action ? "on" : ""}
                    onClick={() => setRuleAction(action)}
                  >
                    {ruleActionMeta(action).label}
                  </button>
                ))}
              </div>
            </dd>
          </dl>
          <div className="inline-acts" style={{ justifyContent: "flex-end", marginTop: 10 }}>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setAddingRule(false)}
            >
              取消
            </button>
            <button type="submit" className="btn pri">
              添加
            </button>
          </div>
        </form>
      )}

      <table className="t prt">
        <thead>
          <tr>
            <th>操作</th>
            <th>适用于</th>
            <th>处理</th>
          </tr>
        </thead>
        <tbody>
          {rules.map((rule) => {
            const meta = ruleActionMeta(rule.action);
            return (
              <tr key={rule.id}>
                <td>{rule.operation}</td>
                <td style={{ color: "var(--muted)", fontFamily: "var(--font)" }}>
                  {rule.scope}
                </td>
                <td>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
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
                    {rule.custom && (
                      <button
                        type="button"
                        className="ib"
                        aria-label="删除规则"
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

      <p className="hint">
        未命中任何规则时，按当前会话的审批模式处理（当前默认：
        {APPROVAL_MODE_OPTIONS.find((item) => item.value === prefs.default_mode)?.label ??
          prefs.default_mode}
        ）。以上规则暂存于本地界面偏好中。
      </p>
    </>
  );

  const renderNotifications = () => (
    <>
      <SwitchRow
        title="会话完成"
        description="完成后发到收件箱，并在后台时发送系统通知"
        checked={prefs.notify_done}
        onToggle={() => patchPrefs({ notify_done: !prefs.notify_done })}
      />

      <SwitchRow
        title="需要审批"
        description="等待批准时立即通知，不受勿扰时段影响"
        checked={prefs.notify_approval}
        onToggle={() => patchPrefs({ notify_approval: !prefs.notify_approval })}
      />

      <div className="srow">
        <div>
          <b>勿扰时段</b>
          <small>该时段内完成通知只记入收件箱</small>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "none" }}>
          <input
            type="time"
            className="tinput sm"
            aria-label="勿扰开始时间"
            style={{ width: 102, fontFamily: "var(--mono)" }}
            value={prefs.quiet_start ?? ""}
            onChange={(event) =>
              patchPrefs({ quiet_start: event.target.value || null })
            }
          />
          <span style={{ color: "var(--faint)" }}>–</span>
          <input
            type="time"
            className="tinput sm"
            aria-label="勿扰结束时间"
            style={{ width: 102, fontFamily: "var(--mono)" }}
            value={prefs.quiet_end ?? ""}
            onChange={(event) =>
              patchPrefs({ quiet_end: event.target.value || null })
            }
          />
          {(prefs.quiet_start || prefs.quiet_end) && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => patchPrefs({ quiet_start: null, quiet_end: null })}
            >
              清除
            </button>
          )}
        </div>
      </div>
    </>
  );

  const renderKeys = () => (
    <>
      {KEYBINDINGS.map((item) => (
        <div className="srow" key={item.action} style={{ padding: "7px 0" }}>
          <div>{item.action}</div>
          <kbd style={{ fontSize: 12, color: "var(--fg2)", flex: "none" }}>
            {item.keys}
          </kbd>
        </div>
      ))}
    </>
  );

  const renderBody = () => {
    switch (settingsTab) {
      case "general":
        return renderGeneral();
      case "appearance":
        return renderAppearance();
      case "accounts":
        return renderAccounts();
      case "mcp":
        return renderMcp();
      case "permissions":
        return renderPermissions();
      case "notifications":
        return renderNotifications();
      case "keys":
        return renderKeys();
    }
  };

  return (
    <section
      className="view split show"
      id="v-settings"
      style={{ gridTemplateColumns: "180px minmax(0,1fr)" }}
    >
      <div className="vhead">
        <h1>设置</h1>
      </div>
      <div className="setnav" role="tablist" aria-label="设置分类">
        {SETTINGS_NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={settingsTab === item.id}
            className={settingsTab === item.id ? "act" : ""}
            onClick={() => props.navigate("settings", item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className="spane"
        role="tabpanel"
        style={{
          display: "block",
          overflow: "auto",
          minHeight: 0,
          paddingBottom: 28,
        }}
      >
        {renderBody()}
      </div>
    </section>
  );
}

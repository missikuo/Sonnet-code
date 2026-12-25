import { useEffect, useMemo, useRef, useState } from "react";
import { Switch, TabList, Segmented, hasOpenOverlay } from "../../components/ui";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type {
  ApprovalRule,
  LimitWindow,
  McpServerInfo,
  Preferences,
  Provider,
  ProviderProfile,
  SkillInfo,
  Theme,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
import {
  accountStateLabel,
  isSystemProfile,
  piLocal,
  piLocalReady,
  profileModels,
  useProfileStatuses,
  type PiLocalConfig,
} from "../../ipc/accounts";
import { AccountConnection } from "./AccountConnection";
import { PiLocalSetup, PREVIEW_PI_CONFIG } from "./PiLocalSetup";
import {
  DiagnosticsMaintenanceSection,
} from "./P3Sections";
import { useAutoCollapse } from "../../state/autoCollapse";
import {
  useAsciiBackground,
  useBackgroundKind,
  type BackgroundKind,
} from "../../state/asciiBackground";
import { IllustrationSettings } from "./IllustrationSettings";
import { useBackgroundIllustrationStatus } from "../../state/illustrations";
import {
  useAppearance,
  type ChatFont,
  type ChatSize,
  type ChatWidth,
  type Palette,
} from "../../state/appearance";
import { TimeField } from "./TimeField";
import { ProjectsPage } from "./ProjectsPage";
import { FormDialog, SetRow, TagInput } from "./rows";
import { defaultPreferences } from "../../state/helpers";
import { live, providerNames, type ViewProps } from "../context";
import { AboutVersion } from "../updater/AboutVersion";
import {
  APPROVAL_MODE_OPTIONS,
  FULL_ACCESS_WARNING,
  DEFAULT_HIDDEN_DETAILS,
  DEFAULT_PROVIDER_MODELS,
  DETAIL_ITEMS,
  EDITOR_OPTIONS,
  KEYBINDINGS,
  SETTINGS_GROUPS,
  SETTINGS_NAV,
  normalizeSettingsTab,
  type SettingsNavIconName,
} from "./constants";
import "../../styles/pages.css";
import "./settings.css";

export interface SettingsViewProps extends ViewProps {
  onRefreshLimits?: () => Promise<void>;
  refreshingLimits?: boolean;
  onDeleteProfile?: (profileId: string) => Promise<boolean | void>;
  onUpdateProfile?: (profile: ProviderProfile) => Promise<boolean | void>;
  /** 左栏「设置」标题的 id，供外层对话框 aria-labelledby 使用 */
  titleId?: string;
}

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;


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

function formatAgo(ts: number): string {
  const min = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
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
            color: "var(--text-3)",
            textAlign: "right",
          }}
        >
          {limit?.error || "尚未获取额度"}
        </span>
      </div>
    );
  }
  const pct = Math.max(0, Math.min(100, limit.remaining_pct));
  const level = quotaLevel(pct);
  const resetText = formatReset(limit.resets_at);
  return (
    <div className="sq" data-tip={limit.recover_note ?? (resetText || undefined)}>
      <span>{label}</span>
      <div className={`sqb ${level}`}>
        <i style={{ width: `${pct}%` }} />
        {limit.pace_pct !== null && (
          <em style={{ left: `${Math.max(0, Math.min(100, limit.pace_pct))}%` }} />
        )}
      </div>
      <b className={level}>{pct}%</b>
      <small>{resetText || "未提供重置时间"}</small>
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
        <Switch label={title} checked={checked} onToggle={onToggle} />
      </div>
    </div>
  );
}

function SegRow<T extends string | number>({
  title,
  description,
  value,
  options,
  onChange,
}: {
  title: string;
  description: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="scrow">
      <div className="scrow-l">
        <b>{title}</b>
        <small>{description}</small>
      </div>
      <div className="scrow-r">
        <Segmented label={title} size="md">
          {options.map((option) => (
            <button
              key={String(option.value)}
              type="button"
              role="radio"
              aria-checked={value === option.value}
              className={value === option.value ? "on" : ""}
              onClick={() => onChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </Segmented>
      </div>
    </div>
  );
}

function PaletteSwatch({ palette }: { palette: Palette }) {
  // 色块取自各配色的 shell / content / primary（仅示意，不读 CSS 变量，避免随当前配色变化）
  const colors =
    palette === "forest"
      ? ["var(--swatch-forest-shell)", "var(--swatch-forest-content)", "var(--swatch-forest-accent)"]
      : ["var(--swatch-parchment-shell)", "var(--swatch-parchment-content)", "var(--swatch-parchment-accent)"];
  return (
    <span className="set-swatch" aria-hidden="true">
      {colors.map((color) => (
        <i key={color} style={{ background: color }} />
      ))}
    </span>
  );
}

function SettingsNavIcon({ name }: { name: SettingsNavIconName }) {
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
  const { snapshot, settingsTab, onDeleteProfile, onUpdateProfile, titleId } = props;
  const accountStatuses = useProfileStatuses(snapshot.profiles);
  const activeTab = normalizeSettingsTab(settingsTab);
  const prefs = snapshot.preferences;
  const [autoCollapse, setAutoCollapse] = useAutoCollapse();
  const [asciiBackground, setAsciiBackground] = useAsciiBackground();
  const [backgroundKind, setBackgroundKind] = useBackgroundKind();
  const bgIllustrationStatus = useBackgroundIllustrationStatus();
  const [appearance, setAppearance] = useAppearance();
  const [navQuery, setNavQuery] = useState("");
  const mainRef = useRef<HTMLElement>(null);
  // 切换分类时右栏回到顶部（右栏独立滚动）
  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [activeTab]);

  /** 添加 / 编辑账号对话框；edit 时提供方不可改 */
  const [accountDialog, setAccountDialog] = useState<
    null | { mode: "add" } | { mode: "edit"; profile: ProviderProfile }
  >(null);
  const [newProvider, setNewProvider] = useState<Provider>("codex");
  const [newLabel, setNewLabel] = useState("");
  const [newModels, setNewModels] = useState<string[]>([]);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [piConfig, setPiConfig] = useState<PiLocalConfig | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);
  const [loginGuideProfileId, setLoginGuideProfileId] = useState<string | null>(null);

  const [rules, setRules] = useState<ApprovalRule[]>([]);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [loadingRules, setLoadingRules] = useState(false);

  const [mcpList, setMcpList] = useState<McpServerInfo[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loadingTools, setLoadingTools] = useState(false);
  const [toolsScanNonce, setToolsScanNonce] = useState(0);
  const scanTaskId = props.task?.id ?? props.workspace?.tasks[0]?.id ?? null;

  useEffect(() => {
    if (activeTab !== "permissions" || !isTauriRuntime()) return;
    let current = true;
    setLoadingRules(true);
    setRulesError(null);
    desktop.approvalRules().then(
      (entries) => { if (current) setRules(entries); },
      (error) => { if (current) setRulesError(String(error)); },
    ).finally(() => { if (current) setLoadingRules(false); });
    return () => { current = false; };
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "mcp" || !isTauriRuntime() || !scanTaskId) {
      setMcpList([]);
      setSkills([]);
      return;
    }
    let current = true;
    setLoadingTools(true);
    Promise.all([
      desktop.mcpServers(scanTaskId).catch(() => []),
      desktop.listSkills(scanTaskId).catch(() => []),
    ])
      .then(([servers, foundSkills]) => {
        if (!current) return;
        setMcpList(servers);
        setSkills(foundSkills);
      })
      .finally(() => {
        if (current) setLoadingTools(false);
      });
    return () => {
      current = false;
    };
  }, [activeTab, scanTaskId, toolsScanNonce]);

  const removeRule = async (id: string) => {
    try {
      await desktop.removeApprovalRule(id);
      setRules((entries) => entries.filter((rule) => rule.id !== id));
    } catch (error) {
      props.reportError(error);
    }
  };

  // Esc 先收起「管理连接」面板，不直接关闭设置（添加账号对话框自己处理 Esc）
  useEffect(() => {
    if (!loginGuideProfileId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || hasOpenOverlay(".set-dialog")) return;
      event.preventDefault();
      event.stopPropagation();
      setLoginGuideProfileId(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [loginGuideProfileId]);

  const patchPrefs = async (patch: Partial<Preferences>): Promise<boolean> => {
    try {
      const result = (await props.updatePreferences(patch)) as boolean | void;
      return result !== false;
    } catch (error) {
      props.reportError(error);
      return false;
    }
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

  const openAddAccount = () => {
    setNewProvider("codex");
    setNewLabel("");
    setNewModels(isTauriRuntime() ? [] : [...DEFAULT_PROVIDER_MODELS.codex.models]);
    setAccountError(null);
    setAccountDialog({ mode: "add" });
  };

  const openEditAccount = (profile: ProviderProfile) => {
    setNewProvider(profile.provider);
    setNewLabel(profile.label);
    setNewModels([...profile.models]);
    setAccountError(null);
    setAccountDialog({ mode: "edit", profile });
  };

  const handleSaveAccount = async () => {
    if (!accountDialog || savingAccount) return;
    const label = newLabel.trim();
    if (!label) {
      setAccountError("请填写账号名称");
      return;
    }
    const editing = accountDialog.mode === "edit" ? accountDialog.profile : null;
    const duplicate = snapshot.profiles.some(
      (p) =>
        p.id !== editing?.id &&
        p.provider === newProvider &&
        p.label.trim().toLowerCase() === label.toLowerCase(),
    );
    if (duplicate) {
      setAccountError(`${providerNames[newProvider]} 下已经有名为「${label}」的账号`);
      return;
    }
    const models = Array.from(new Set(newModels.map((m) => m.trim()).filter(Boolean)));
    setAccountError(null);
    setSavingAccount(true);
    try {
      if (editing) {
        if (!onUpdateProfile) return;
        const ok = await onUpdateProfile({ ...editing, label, models });
        if (ok !== false) {
          props.notify(`已更新账号 ${providerNames[editing.provider]} · ${label}`);
          setAccountDialog(null);
        }
        return;
      }
      const fallback = DEFAULT_PROVIDER_MODELS[newProvider];
      const finalModels = models.length > 0 || isTauriRuntime() ? models : [...fallback.models];
      let created: ProviderProfile;
      if (newProvider === "pi") {
        created = isTauriRuntime()
          ? await piLocal.add(label, finalModels)
          : {
              id: crypto.randomUUID(),
              provider: "pi",
              label,
              models: finalModels,
              auth_strategy: "system_config",
              isolated_home: PREVIEW_PI_CONFIG.agent_dir ?? "",
              plan: fallback.plan,
            };
      } else if (isTauriRuntime()) {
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
      setAccountDialog(null);
      setLoginGuideProfileId(created.id);
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingAccount(false);
    }
  };

  const handleDeleteProfile = async (profile: ProviderProfile) => {
    if (!onDeleteProfile) return;
    const confirmed = await props.confirm(
      "移除账号",
      isSystemProfile(profile)
        ? `将从 Sonnet 取消登记「${providerNames[profile.provider]} · ${profile.label}」。${profile.isolated_home} 下的 pi 配置与凭据不会改动，终端里的 pi 照常可用。`
        : `将从配置中移除「${providerNames[profile.provider]} · ${profile.label}」。已有会话记录不会被删除。`,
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

  const themeOptions: Array<{ value: Theme; label: string }> = [
    { value: "light", label: "亮色" },
    { value: "dark", label: "暗色" },
    { value: "system", label: "跟随系统" },
  ];

  const renderAppearance = () => (
    <>
      <div className="scard-label">主题</div>
      <div className="scard">
        <SegRow
          title="主题亮暗"
          description="亮色、暗色，或跟随系统外观"
          value={prefs.theme}
          options={themeOptions}
          onChange={(theme) => void patchPrefs({ theme })}
        />
        <div className="scrow">
          <div className="scrow-l">
            <b>配色</b>
            <small>森林（墨绿）或羊皮纸（暖米 + 赭石），各有亮暗版本</small>
          </div>
          <div className="scrow-r">
            <Segmented label="配色" size="md">
              {(
                [
                  { value: "forest", label: "森林" },
                  { value: "parchment", label: "羊皮纸" },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={appearance.palette === option.value}
                  className={appearance.palette === option.value ? "on" : ""}
                  onClick={() => setAppearance({ palette: option.value })}
                >
                  <PaletteSwatch palette={option.value} />
                  {option.label}
                </button>
              ))}
            </Segmented>
          </div>
        </div>
        <SwitchRow
          title="玻璃外壳（透出动态背景）"
          description="侧栏与外壳半透明；系统支持时（Windows 11 Mica / Windows 10 Acrylic）还会透出桌面。关闭后外壳为实色、背景隐藏"
          checked={appearance.glass}
          onToggle={() => setAppearance({ glass: !appearance.glass })}
        />
        <SwitchRow
          title="背景"
          description={
            backgroundKind === "illustration"
              ? "正文背后显示今天的背景插画：新任务页和空页面完整显示，打开会话后淡成很浅的一层"
              : appearance.glass
                ? "外壳后方显示缓慢摆动的 ASCII 草地"
                : "需先打开「玻璃外壳」才能看到 ASCII 草地"
          }
          checked={asciiBackground}
          onToggle={() => setAsciiBackground(!asciiBackground)}
        />
        {asciiBackground && (
          <SegRow<BackgroundKind>
            title="背景内容"
            description={
              backgroundKind === "illustration"
                ? bgIllustrationStatus === "disabled"
                  ? "已停用 ASCII 草地；当前「插画」总开关已关闭，请在下方开启"
                  : bgIllustrationStatus === "empty"
                    ? "已停用 ASCII 草地；尚未导入标为「背景」的插画，请在下方导入或调整用途"
                    : bgIllustrationStatus === "tone-mismatch"
                      ? "已停用 ASCII 草地；当前浅色主题下没有浅色背景插画，请在下方导入或切换明暗"
                      : "已切换为插画背景，正文背后展示下方「插画」中标为「背景」的图片"
                : "选择「插画」后将立即停用 ASCII 草地，改用下方标为「背景」的插画"
            }
            value={backgroundKind}
            options={[
              { value: "ascii", label: "ASCII 草地" },
              { value: "illustration", label: "插画" },
            ]}
            onChange={setBackgroundKind}
          />
        )}
        <SwitchRow
          title="视觉效果"
          description="入场、扫光、呼吸点等装饰性动效。关闭后与「减少动效」效果相同，状态信息不受影响"
          checked={appearance.visualEffects}
          onToggle={() => setAppearance({ visualEffects: !appearance.visualEffects })}
        />
      </div>

      <IllustrationSettings />

      <div className="scard-label">对话</div>
      <div className="scard">
        <SegRow<ChatFont>
          title="对话字体"
          description="对话内容使用无衬线或衬线字体"
          value={appearance.chatFont}
          options={[
            { value: "sans", label: "无衬线" },
            { value: "serif", label: "衬线" },
          ]}
          onChange={(chatFont) => setAppearance({ chatFont })}
        />
        <SegRow<ChatSize>
          title="对话字号"
          description="调整对话中的文字大小（13 / 14 / 16）"
          value={appearance.chatSize}
          options={[
            { value: "sm", label: "小" },
            { value: "md", label: "中" },
            { value: "lg", label: "大" },
          ]}
          onChange={(chatSize) => setAppearance({ chatSize })}
        />
        <SegRow<ChatWidth>
          title="对话宽度"
          description="对话区与输入框的最大宽度（768 / 968）"
          value={appearance.chatWidth}
          options={[
            { value: "default", label: "默认" },
            { value: "wide", label: "加宽" },
          ]}
          onChange={(chatWidth) => setAppearance({ chatWidth })}
        />
        <div className={`set-chat-preview${appearance.chatFont === "serif" ? " serif" : ""}`}>
          <span className="set-chat-preview-label">预览</span>
          <p>把侧栏宽度改成 280，并让输入框跟随对话宽度居中。</p>
        </div>
      </div>
      <p className="hint">外观偏好只保存在这台设备上。</p>
    </>
  );

  const renderGeneral = () => {
    return (
      <>
        <div className="scard-label">界面</div>
        <div className="scard">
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
                          color: visible ? "var(--text)" : "var(--text-3)",
                        }}
                      >
                        {item.label}
                      </span>
                      <Switch
                        label={item.label}
                        checked={visible}
                        onToggle={() => handleToggleDetail(item.key)}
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

      </>
    );
  };

  const renderNotifications = () => (
      <>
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
            <div className="scrow-r wrap">
              <TimeField
                label="勿扰开始时间"
                placeholder="22:00"
                value={quietStart}
                onCommit={(next) => void patchPrefs({ quiet_start: next })}
              />
              <span className="tone-faint">–</span>
              <TimeField
                label="勿扰结束时间"
                placeholder="08:00"
                value={quietEnd}
                onCommit={(next) => void patchPrefs({ quiet_end: next })}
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

      </>
  );

  const renderMaintenance = () => {
    return (
      <>
        <DiagnosticsMaintenanceSection props={props} />
        <div className="scard-label">恢复默认</div>
        <div className="scard">
          <SetRow title="重新运行首次引导" description="再次查看账号检测、项目文件夹和默认审批配置">
            <button type="button" className="btn sec" onClick={() => void handleReopenOnboarding()}>
              打开引导
            </button>
          </SetRow>
          <SetRow title="重置所有偏好设置" description="恢复主题、编辑器、审批模式与通知为默认值；项目和账号不受影响">
            <button type="button" className="btn ghost danger" onClick={() => void handleResetPreferences()}>
              重置偏好…
            </button>
          </SetRow>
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
            <small>默认引导：新消息在本轮中途交给模型；排队则等本轮结束后再发送</small>
          </div>
          <div className="scrow-r">
            <Segmented label="执行中发送消息" size="md">
              {(
                [
                  { value: "steer", label: "引导" },
                  { value: "queue", label: "排队" },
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
            </Segmented>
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
            {prefs.default_mode === "FullAccess" && (
              <small className="mode-warn" role="note">{FULL_ACCESS_WARNING}</small>
            )}
          </div>
          <div className="scrow-r">
            <Segmented label="默认审批模式" size="md">
              {APPROVAL_MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.default_mode === option.value}
                  className={`${prefs.default_mode === option.value ? "on" : ""} ${option.value === "FullAccess" ? "mode-warn" : ""}`.trim()}
                  onClick={() => void patchPrefs({ default_mode: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </Segmented>
          </div>
        </div>
      </div>

      <div className="scard-label">上下文</div>
      <div className="scard">
        <div className="scrow">
          <div className="scrow-l">
            <b>自动压缩</b>
            <small>原生会话达到所选比例时，在下次发送前压缩。仅使用模型上报的用量。</small>
          </div>
          <div className="scrow-r">
            <Segmented label="自动压缩" size="md">
              {[0, 70, 85, 95].map((percent) => (
                <button
                  key={percent}
                  type="button"
                  role="radio"
                  aria-checked={prefs.compact_percent === percent}
                  className={prefs.compact_percent === percent ? "on" : ""}
                  onClick={() => void patchPrefs({ compact_percent: percent })}
                >
                  {percent ? percent + "%" : "关闭"}
                </button>
              ))}
            </Segmented>
          </div>
        </div>
        {prefs.compact_percent > 0 && (
          <SwitchRow
            title="空闲时压缩 Codex 会话"
            description="达到阈值后，主会话空闲 5 分钟且没有草稿或排队消息时提前压缩。会使用模型额度。"
            checked={prefs.compact_idle}
            onToggle={() => void patchPrefs({ compact_idle: !prefs.compact_idle })}
          />
        )}
      </div>

      <div className="scard-label">阅读与动效</div>
      <div className="scard">
        <SwitchRow
          title="滚动时自动收起输入框"
          description="向上浏览历史消息时折叠底部输入框"
          checked={autoCollapse}
          onToggle={() => setAutoCollapse(!autoCollapse)}
        />

        <SwitchRow
          title="减少动效"
          description="关闭界面过渡和动态效果，状态字形只显示静帧"
          checked={prefs.reduce_motion}
          onToggle={() =>
            void patchPrefs({ reduce_motion: !prefs.reduce_motion })
          }
        />
      </div>

      <p className="hint">
        Codex 与 Pi 支持原生轮次插话；Antigravity 默认排队，选择“中断并发送”才会停止当前轮次。推理力度按各模型实际支持的参数显示。
      </p>
    </>
  );

  const lastChecked = snapshot.limits
    .map((limit) => (limit.checked_at ? Date.parse(limit.checked_at) : NaN))
    .filter((t) => !Number.isNaN(t))
    .reduce((a, b) => Math.max(a, b), 0);

  const accountMenu = (anchor: HTMLElement, profile: ProviderProfile) =>
    props.menu(anchor, [
      { label: "管理连接", icon: <Icon name="globe" size={14} />, run: () => setLoginGuideProfileId(profile.id) },
      ...(onUpdateProfile
        ? [{ label: "编辑名称与模型…", icon: <Icon name="edit" size={14} />, run: () => openEditAccount(profile) }]
        : []),
      ...(onDeleteProfile
        ? [
            { label: "", separator: true },
            {
              label: "移除账号…",
              icon: <Icon name="trash" size={14} />,
              danger: true,
              run: () => void handleDeleteProfile(profile),
            },
          ]
        : []),
    ]);

  const addingPi = accountDialog?.mode === "add" && newProvider === "pi";
  const piAddable = piLocalReady(piConfig) && !piConfig?.profile_id;

  const renderAccounts = () => (
    <>
      <div className="scard-label">
        <span>已配置的账号 · {snapshot.profiles.length}</span>
        <span className="sp" />
        {isTauriRuntime() && props.onRefreshLimits && (
          <button
            type="button"
            className="btn ghost set-refresh"
            disabled={props.refreshingLimits}
            data-tip="重新读取各账号的剩余额度"
            onClick={() => void props.onRefreshLimits?.()}
          >
            <Icon name="retry" size={12} />
            {props.refreshingLimits
              ? "刷新中…"
              : lastChecked
                ? `额度更新于 ${formatAgo(lastChecked)}`
                : "刷新额度"}
          </button>
        )}
      </div>

      {loginProfile && (
        <AccountConnection
          key={loginProfile.id}
          profile={loginProfile}
          status={accountStatuses[loginProfile.id]}
          onStatusChange={props.onRefreshLimits}
          onClose={() => setLoginGuideProfileId(null)}
        />
      )}

      <div className="scard">
        {snapshot.profiles.length === 0 && (
          <div className="scard-pad txt-note">
            还没有账号。每个账号使用独立的 CLI 配置目录，互不影响。
          </div>
        )}
        {snapshot.profiles.map((profile) => {
          const limits = snapshot.limits.filter((limit) => limit.profile_id === profile.id);
          const models = profileModels(profile);
          const plan = profile.plan?.trim();
          const showPlan =
            plan && !["local", providerNames[profile.provider].toLowerCase()].includes(plan.toLowerCase());
          return (
            <div key={profile.id} className="set-account-row">
              <div className="shrink">
                <div className="row-wrap">
                  <ProviderLogo provider={profile.provider} size={15} />
                  <b className="set-account-name">
                    {providerNames[profile.provider]} · {profile.label}
                  </b>
                  <span className="tag t-queue">
                    {isTauriRuntime() ? accountStateLabel(accountStatuses[profile.id]) : "预览"}
                  </span>
                  {showPlan && <span className="tag t-queue">{plan}</span>}
                  {isSystemProfile(profile) && <span className="tag t-queue">本机配置</span>}
                </div>
                {accountStatuses[profile.id]?.identity && (
                  <div className="set-account-models">{accountStatuses[profile.id].identity}</div>
                )}
                <details className="set-account-models">
                  <summary>
                    {models.length} 个模型
                    {profile.models.length > 0 && ` · 含 ${profile.models.length} 个自定义`}
                  </summary>
                  {models.map((model) => (
                    <div key={model.id} data-tip={model.id}>
                      {model.label}
                    </div>
                  ))}
                  {profile.isolated_home && <code>{profile.isolated_home}</code>}
                </details>
              </div>
              <div className="set-account-acts">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setLoginGuideProfileId(profile.id)}
                >
                  管理连接
                </button>
                <button
                  type="button"
                  className="ib"
                  aria-label={`${providerNames[profile.provider]} · ${profile.label} 更多操作`}
                  aria-haspopup="menu"
                  onClick={(event) => accountMenu(event.currentTarget, profile)}
                >
                  <Icon name="more" size={14} />
                </button>
              </div>
              <div className="set-limits">
                {limits.length ? (
                  limits.map((limit, index) => (
                    <QuotaLine
                      key={`${limit.pool_id}:${index}`}
                      label={limit.label || (limit.kind === "weekly" ? "本周" : "5 小时")}
                      window={limit}
                    />
                  ))
                ) : (
                  <span>{profile.provider === "pi" ? "用量来自本地 Token 统计" : "尚未获取额度"}</span>
                )}
              </div>
            </div>
          );
        })}
        <button type="button" className="set-add-row" onClick={openAddAccount}>
          <Icon name="plus" size={13} />
          添加账号
        </button>
      </div>

      <div className="inline-acts set-after-card">
        <button type="button" className="btn ghost" onClick={() => props.navigate("usage")}>
          查看用量与限制
        </button>
      </div>

      <p className="hint">
        Codex 与 Antigravity 账号各用独立的配置目录；Pi 直接使用本机 pi 的配置。百分比表示提供方报告的剩余额度。
      </p>

      <FormDialog
        open={accountDialog !== null}
        title={accountDialog?.mode === "edit" ? "编辑账号" : "添加账号"}
        description={
          accountDialog?.mode === "edit"
            ? "提供方不能更改；登录状态不受影响。"
            : addingPi
              ? "直接使用本机 pi 的配置与登录，不需要再登录一次。"
              : "账号使用独立的配置目录，创建后再登录。"
        }
        onClose={() => {
          if (!savingAccount) setAccountDialog(null);
        }}
        onSubmit={() => void handleSaveAccount()}
        footer={
          <>
            <button
              type="button"
              className="btn ghost"
              disabled={savingAccount}
              onClick={() => setAccountDialog(null)}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn pri"
              disabled={savingAccount || !newLabel.trim() || (addingPi && !piAddable)}
            >
              {savingAccount && <Loader kind="coding" size={13} />}
              {accountDialog?.mode === "edit"
                ? savingAccount ? "保存中…" : "保存"
                : addingPi
                  ? savingAccount ? "添加中…" : "使用本机 Pi 配置"
                  : savingAccount ? "创建中…" : "创建并登录"}
            </button>
          </>
        }
      >
        <div className="set-form-field">
          <span className="set-form-label">提供方</span>
          <Segmented label="选择提供方" size="md">
            {(["codex", "antigravity", "pi"] as const).map((provider) => (
              <button
                key={provider}
                type="button"
                role="radio"
                aria-checked={newProvider === provider}
                className={newProvider === provider ? "on" : ""}
                disabled={accountDialog?.mode === "edit" && newProvider !== provider}
                onClick={() => {
                  if (accountDialog?.mode === "edit") return;
                  setNewProvider(provider);
                  if (provider === "pi" && !newLabel.trim()) setNewLabel("本机");
                  setNewModels(isTauriRuntime() ? [] : [...DEFAULT_PROVIDER_MODELS[provider].models]);
                  setAccountError(null);
                }}
              >
                <ProviderLogo provider={provider} size={13} />
                {providerNames[provider]}
              </button>
            ))}
          </Segmented>
        </div>
        {addingPi && (
          <div className="set-form-field">
            <span className="set-form-label">本机 Pi</span>
            <PiLocalSetup
              onDetected={setPiConfig}
              preview={isTauriRuntime() ? undefined : PREVIEW_PI_CONFIG}
            />
          </div>
        )}
        <label className="set-form-field">
          <span className="set-form-label">账号名称</span>
          <input
            className="tinput sm"
            placeholder="例如：工作号 / 个人号"
            value={newLabel}
            onChange={(event) => {
              setNewLabel(event.target.value);
              if (accountError) setAccountError(null);
            }}
          />
        </label>
        <div className="set-form-field">
          <span className="set-form-label">自定义模型</span>
          <TagInput
            label="自定义模型"
            tags={newModels}
            onChange={setNewModels}
            placeholder="可选。输入模型标识后按 Enter 或逗号"
          />
          <small className="set-form-hint">留空则使用 CLI 报告的模型列表；这里的模型会额外加到选择器里。</small>
        </div>
        {accountError && (
          <div className="set-field-err flush" role="alert">
            {accountError}
          </div>
        )}
      </FormDialog>
    </>
  );

  const renderWorkspace = () => (
    <ProjectsPage
      props={props}
      startInImport={settingsTab === "import"}
      globalDefaults={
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
      }
    />
  );

  const renderPermissions = () => (
    <>
      <div className="scard-label">权限规则</div>
      {loadingRules || rulesError || rules.length === 0 ? (
        <div className="scard scard-pad">
          {loadingRules && <p className="hint flush">正在读取权限规则…</p>}
          {rulesError && <p className="set-field-err flush" role="alert">{rulesError}</p>}
          {!loadingRules && !rulesError && (
            <p className="hint flush">审批时可保存项目规则或全局规则。同一账号请求相同操作时，规则自动生效。</p>
          )}
        </div>
      ) : (
        <div className="scard">
          {rules.map((rule) => {
            const profile = snapshot.profiles.find((p) => p.id === rule.profile_id);
            const scope = rule.workspace_id
              ? snapshot.workspaces.find((w) => w.id === rule.workspace_id)?.name ?? rule.cwd
              : "所有项目";
            return (
              <SetRow
                key={rule.id}
                title={rule.title}
                description={`${profile ? `${providerNames[profile.provider]} · ${profile.label}` : rule.profile_id} · ${scope}`}
              >
                <button type="button" className="btn ghost" onClick={() => void removeRule(rule.id)}>
                  移除
                </button>
              </SetRow>
            );
          })}
        </div>
      )}
    </>
  );

  const renderTools = () => (
    <>
      <div className="scard-label">
        <span>MCP 工具</span>
        <span className="sp" />
        {isTauriRuntime() && scanTaskId && (
          <button
            type="button"
            className="btn ghost"
            disabled={loadingTools}
            onClick={() => setToolsScanNonce((n) => n + 1)}
          >
            {loadingTools ? <Loader kind="searching" size={12} /> : <Icon name="retry" size={12} />}
            <span>重新扫描</span>
          </button>
        )}
      </div>
      <div className="scard scard-pad">
        {!isTauriRuntime() ? (
          <p className="txt-note">
            MCP 服务器自动扫描需要在桌面端运行，会自动读取工作区 <code>.mcp.json</code>、Codex <code>config.toml</code> 与 Pi <code>mcp.json</code>。
          </p>
        ) : !scanTaskId ? (
          <p className="txt-note">
            先打开或新建一个会话，以扫描当前工作区的 MCP 服务器与 Skills。
          </p>
        ) : loadingTools && mcpList.length === 0 ? (
          <div className="wb-code-note">
            <Loader kind="searching" size={13} />
            <span>正在扫描 MCP 配置…</span>
          </div>
        ) : mcpList.length === 0 ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", marginBottom: "var(--space-2)" }}>
              <Icon name="layers" size={16} />
              <b className="set-account-name">未发现已配置的 MCP 服务器</b>
            </div>
            <p className="txt-note">
              支持自动发现工作区 <code>.mcp.json</code>、<code>~/.codex/config.toml</code> 与 <code>~/.pi/agent/mcp.json</code>，且不会读取或展示任何环境变量密钥值。
            </p>
          </>
        ) : (
          <div className="set-tools-list">
            {mcpList.map((srv) => (
              <div key={`${srv.source}:${srv.name}`} className="set-tool-row">
                <span className={`st ${srv.enabled ? "run" : ""}`.trim()} />
                <div className="set-tool-body">
                  <div className="set-tool-head">
                    <b className="mono">{srv.name}</b>
                    <span className="tag t-queue">{srv.transport}</span>
                    {!srv.enabled && <span className="tag t-pause">已禁用</span>}
                  </div>
                  <div className="set-tool-meta">
                    <span>{srv.source}</span>
                    {srv.env_keys.length > 0 && (
                      <span className="mono">
                        env: {srv.env_keys.join(", ")}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="scard-label">已发现的 Skills</div>
      <div className="scard scard-pad">
        {!isTauriRuntime() ? (
          <p className="txt-note">
            Skills 扫描需要在桌面端运行，会自动汇总工作区与各提供方目录中的 <code>SKILL.md</code>。
          </p>
        ) : !scanTaskId ? (
          <p className="txt-note">
            先打开或新建一个会话以扫描 Skills。
          </p>
        ) : loadingTools && skills.length === 0 ? (
          <div className="wb-code-note">
            <Loader kind="searching" size={13} />
            <span>正在扫描 Skills…</span>
          </div>
        ) : skills.length === 0 ? (
          <p className="txt-note">
            未在工作区 <code>.agents/skills</code> 或本地提供方目录中发现 Skills。
          </p>
        ) : (
          <div className="set-tools-list">
            {skills.map((skill) => (
              <div
                key={`${skill.source}:${skill.path}`}
                className="set-tool-row"
                data-tip={skill.path}
              >
                <Icon name="spark" size={14} />
                <div className="set-tool-body">
                  <div className="set-tool-head">
                    <b className="mono">/{skill.name}</b>
                    <span className="tag t-queue">{skill.source}</span>
                  </div>
                  {skill.description && (
                    <div className="set-tool-meta">{skill.description}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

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
    <AboutVersion
      busyCount={snapshot.workspaces.reduce(
        (n, ws) => n + ws.tasks.filter((t) => live(t)).length,
        0,
      )}
      confirm={props.confirm}
    />
  );

  const renderBody = () => {
    switch (activeTab) {
      case "appearance":
        return renderAppearance();
      case "general":
        return renderGeneral();
      case "chat":
        return renderChat();
      case "accounts":
        return renderAccounts();
      case "workspace":
        return renderWorkspace();
      case "notifications":
        return renderNotifications();
      case "permissions":
        return renderPermissions();
      case "mcp":
        return renderTools();
      case "maintenance":
        return renderMaintenance();
      case "keys":
        return renderKeys();
      case "about":
        return renderAbout();
    }
  };

  const navMeta =
    SETTINGS_NAV.find((item) => item.id === activeTab) ?? SETTINGS_NAV[0];

  const navMatches = useMemo(() => {
    const q = navQuery.trim().toLowerCase();
    if (!q) return null;
    return new Set(
      SETTINGS_NAV.filter((item) =>
        [item.label, item.subtitle, ...item.keywords].some((text) =>
          text.toLowerCase().includes(q),
        ),
      ).map((item) => item.id),
    );
  }, [navQuery]);

  return (
      <div className="set-shell">
        <aside className="set-side">
          <h2 className="set-title" id={titleId}>
            设置
          </h2>
          <div className="set-search">
            <Icon name="search" size={13} />
            <input
              type="search"
              aria-label="搜索设置"
              placeholder="搜索设置"
              value={navQuery}
              onChange={(event) => setNavQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && navMatches && navMatches.size > 0) {
                  const first = SETTINGS_NAV.find((item) => navMatches.has(item.id));
                  if (first) props.navigate("settings", first.id);
                } else if (event.key === "Escape" && navQuery) {
                  event.stopPropagation();
                  setNavQuery("");
                }
              }}
            />
          </div>
          <TabList label="设置分类">
            {SETTINGS_GROUPS.map((group) => {
              const items = group.items.flatMap(id => SETTINGS_NAV.filter(item =>
                item.id === id && (!navMatches || navMatches.has(id)),
              ));
              if (items.length === 0) return null;
              return (
                <div key={group.label} className="set-nav-group">
                  <div className="set-nav-group-label">{group.label}</div>
                  {items.map((item) => (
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
              );
            })}
            {navMatches && navMatches.size === 0 && (
              <div className="set-nav-empty">没有匹配的设置</div>
            )}
          </TabList>
        </aside>
        <main ref={mainRef} className="set-main" role="tabpanel">
          <div className="set-inner">
            <div className="set-hdr">
              <h1>{navMeta.label}</h1>
              <p>{navMeta.subtitle}</p>
            </div>
            {renderBody()}
          </div>
        </main>
      </div>
  );
}

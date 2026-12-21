import { useEffect, useRef, useState } from "react";
import { BrandMark, Icon, ProviderLogo } from "../../components/visual";
import { desktop } from "../../ipc/desktop";
import type { ApprovalMode, Provider, ProviderProfile } from "../../ipc";
import { providerNames, type ViewProps } from "../context";

const PROVIDERS: Array<{ id: Provider; defaultModels: string[]; defaultPlan: string }> = [
  {
    id: "claude_code",
    defaultModels: ["Opus 4.6", "Sonnet 4.6"],
    defaultPlan: "Claude",
  },
  {
    id: "codex",
    defaultModels: ["GPT-5.4", "GPT-5.3 Codex"],
    defaultPlan: "ChatGPT",
  },
  {
    id: "antigravity",
    defaultModels: ["Gemini 2.5 Pro", "Gemini 2.5 Flash"],
    defaultPlan: "Google AI",
  },
];

const MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: "Ask", label: "逐项审批" },
  { value: "Auto", label: "自动" },
  { value: "ReadOnly", label: "只读" },
];

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function OnboardingView(props: ViewProps) {
  const { snapshot, workspace, preferences } = {
    snapshot: props.snapshot,
    workspace: props.workspace,
    preferences: props.snapshot.preferences,
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const [busyProvider, setBusyProvider] = useState<Provider | null>(null);
  const [picking, setPicking] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const finishOnboarding = async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      await props.updatePreferences({ onboarded: true });
      props.navigate("work");
    } catch (error) {
      props.reportError(error);
      setFinishing(false);
    }
  };

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName.toLowerCase();
      if (tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "a") {
        return;
      }
    }
    event.preventDefault();
    void finishOnboarding();
  };

  const handleQuickAdd = async (entry: (typeof PROVIDERS)[number]) => {
    const label = await props.prompt(
      `添加 ${providerNames[entry.id]} 账号`,
      "默认账号",
      "添加",
    );
    if (!label || !label.trim()) return;
    const cleanLabel = label.trim();
    setBusyProvider(entry.id);
    try {
      if (isTauriRuntime()) {
        const profile = await desktop.addProfile(
          entry.id,
          cleanLabel,
          entry.defaultModels,
        );
        props.addProfile(profile);
        props.notify(`已添加 ${providerNames[entry.id]} · ${profile.label}`);
      } else {
        const localProfile: ProviderProfile = {
          id: crypto.randomUUID(),
          provider: entry.id,
          label: cleanLabel,
          models: [...entry.defaultModels],
          auth_strategy: "isolated_home",
          isolated_home: "",
          plan: entry.defaultPlan,
        };
        props.addProfile(localProfile);
        props.notify(`已添加 ${providerNames[entry.id]} · ${cleanLabel}`);
      }
    } catch (error) {
      props.reportError(error);
    } finally {
      setBusyProvider(null);
    }
  };

  const handlePickWorkspace = async () => {
    setPicking(true);
    try {
      await props.pickWorkspace();
    } catch (error) {
      props.reportError(error);
    } finally {
      setPicking(false);
    }
  };

  const handleToggleWorktree = async () => {
    try {
      await props.updatePreferences({ worktree: !preferences.worktree });
    } catch (error) {
      props.reportError(error);
    }
  };

  const handleSelectMode = async (mode: ApprovalMode) => {
    try {
      await props.updatePreferences({ default_mode: mode });
    } catch (error) {
      props.reportError(error);
    }
  };

  return (
    <div
      ref={rootRef}
      className="onboard"
      id="onboard"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      style={{ display: "block", overflowY: "auto" }}
    >
      <div className="obl">
        <div className="obbrand">
          <BrandMark size={34} label="Sonnet" />
          <span>Sonnet</span>
        </div>
        <p className="obsub">面向 Windows 的多 Agent 工作台。三步完成初始配置。</p>

        <div className="obstep">
          <em>01</em>
          <div>
            <h3>连接 Agent</h3>
            <p>检测本机已安装的 CLI，可随时在设置中添加多账号隔离配置。</p>
            {PROVIDERS.map((entry) => {
              const detected = snapshot.detected.includes(entry.id);
              const count = snapshot.profiles.filter(
                (profile) => profile.provider === entry.id,
              ).length;
              return (
                <div className="obrow" key={entry.id}>
                  <ProviderLogo provider={entry.id} size={16} />
                  <b>{providerNames[entry.id]}</b>
                  <span className={detected ? "ok" : undefined}>
                    {detected ? "已检测到 CLI" : "未检测到"}
                    {count > 0 ? ` · ${count} 个账号` : ""}
                  </span>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busyProvider === entry.id}
                    onClick={() => void handleQuickAdd(entry)}
                  >
                    <Icon name="plus" size={13} />
                    {count > 0 ? "添加账号" : "连接"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="obstep">
          <em>02</em>
          <div>
            <h3>项目文件夹</h3>
            <p>选择一个本地 Git 仓库作为工作区。</p>
            <div className="obrow2">
              <div
                className="field"
                style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
                title={workspace?.path ?? undefined}
              >
                <Icon name="folder" size={14} />
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    color: workspace ? "var(--fg2)" : "var(--muted)",
                    fontFamily: workspace ? "var(--mono)" : undefined,
                    fontSize: workspace ? "12px" : undefined,
                  }}
                >
                  {workspace?.path ?? "尚未选择项目文件夹"}
                </span>
              </div>
              <button
                type="button"
                className="btn sec"
                disabled={picking}
                onClick={() => void handlePickWorkspace()}
              >
                浏览…
              </button>
            </div>
            <div
              className="obrow"
              style={{ marginTop: 8, height: 30, cursor: "pointer" }}
              onClick={() => void handleToggleWorktree()}
            >
              <span style={{ color: "var(--fg2)" }}>每个会话使用独立工作树</span>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.worktree}
                aria-label="每个会话使用独立工作树"
                className={`sw ${preferences.worktree ? "on" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleToggleWorktree();
                }}
              />
            </div>
          </div>
        </div>

        <div className="obstep">
          <em>03</em>
          <div>
            <h3>审批方式</h3>
            <p>控制 Agent 执行命令与修改文件前的确认策略，可在输入框随时切换。</p>
            <div className="seg2" role="radiogroup" aria-label="默认审批方式">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={preferences.default_mode === option.value}
                  className={preferences.default_mode === option.value ? "on" : ""}
                  onClick={() => void handleSelectMode(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="obfoot">
          <button
            type="button"
            className="btn pri"
            disabled={finishing}
            onClick={() => void finishOnboarding()}
          >
            开始 <kbd style={{ color: "inherit", opacity: 0.72 }}>Enter</kbd>
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={finishing}
            onClick={() => void finishOnboarding()}
          >
            稍后设置
          </button>
        </div>
      </div>
    </div>
  );
}

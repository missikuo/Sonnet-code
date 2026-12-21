import { useEffect, useRef, useState } from "react";
import { BrandMark, Icon, Loader, ProviderLogo } from "../../components/visual";
import { LOADER_META, type LoaderKind } from "../../components/visual/Loader";
import type { ApprovalMode, Provider, ProviderProfile, Workspace } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { providerNames, type ViewProps } from "../context";
import { DEFAULT_PROVIDER_MODELS, buildLoginGuide } from "../settings/constants";
import "./onboarding.css";

export interface OnboardingViewProps extends ViewProps {
  onOpenWorkspacePath?: (path: string) => Promise<Workspace | null>;
}

const PROVIDERS: Provider[] = ["claude_code", "codex", "antigravity"];

const SHOWCASE_KINDS: LoaderKind[] = [
  "sonnet",
  "thinking",
  "searching",
  "reading",
  "planning",
  "coding",
  "waiting",
  "delegating",
];

const MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = [
  { value: "Ask", label: "逐项审批" },
  { value: "Auto", label: "自动" },
  { value: "ReadOnly", label: "只读" },
];

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const hasOpenOverlay = () =>
  typeof document !== "undefined" &&
  Boolean(
    document.querySelector(
      '.scrim.show, [role="dialog"], [role="menu"], .pal.show, .pop.show',
    ),
  );

export function OnboardingView(props: OnboardingViewProps) {
  const { snapshot, workspace, onOpenWorkspacePath } = props;
  const preferences = snapshot.preferences;
  const rootRef = useRef<HTMLDivElement>(null);

  const [busyProvider, setBusyProvider] = useState<Provider | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [lastAddedProfile, setLastAddedProfile] = useState<ProviderProfile | null>(null);

  const [picking, setPicking] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);

  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [previewKind, setPreviewKind] = useState<LoaderKind>("thinking");

  const completeOnboarding = async (confirmWhenEmpty: boolean) => {
    if (finishing) return;
    if (confirmWhenEmpty && snapshot.profiles.length === 0 && !workspace) {
      const proceed = await props.confirm(
        "尚未完成初始配置",
        "还没有添加账号或选择项目文件夹。确定直接进入工作台吗？你随时可以在设置中补全。",
        "直接进入",
      );
      if (!proceed) return;
    }
    setFinishError(null);
    setFinishing(true);
    try {
      const result = (await props.updatePreferences({ onboarded: true })) as boolean | void;
      if (result === false) {
        setFinishError("保存引导状态失败，请重试");
        setFinishing(false);
        return;
      }
      props.navigate("work");
    } catch (error) {
      setFinishError("保存引导状态失败，请重试");
      props.reportError(error);
      setFinishing(false);
    }
  };

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (hasOpenOverlay()) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (hasOpenOverlay()) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName.toLowerCase();
      if (tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "a") {
        return;
      }
    }
    event.preventDefault();
    void completeOnboarding(true);
  };

  const copyCommand = (text: string, label: string) => {
    if (!navigator.clipboard?.writeText) {
      props.notify("当前环境不支持自动复制，请手动选择命令");
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => props.notify(`已复制${label}`))
      .catch(() => props.notify("复制失败，请手动选择命令"));
  };

  const handleQuickAdd = async (provider: Provider) => {
    setAddError(null);
    const label = await props.prompt(
      `添加 ${providerNames[provider]} 账号`,
      "默认账号",
      "添加",
    );
    if (label === null) return;
    const cleanLabel = label.trim();
    if (!cleanLabel) {
      setAddError("账号名称不能为空，请重新输入");
      props.notify("账号名称不能为空");
      return;
    }
    const defaults = DEFAULT_PROVIDER_MODELS[provider];
    setBusyProvider(provider);
    try {
      let profile: ProviderProfile;
      if (isTauriRuntime()) {
        profile = await desktop.addProfile(
          provider,
          cleanLabel,
          [...defaults.models],
        );
      } else {
        profile = {
          id: crypto.randomUUID(),
          provider,
          label: cleanLabel,
          models: [...defaults.models],
          auth_strategy: "isolated_home",
          isolated_home: "",
          plan: defaults.plan,
        };
      }
      props.addProfile(profile);
      setLastAddedProfile(profile);
      props.notify(`已添加 ${providerNames[provider]} · ${profile.label}`);
    } catch (error) {
      props.reportError(error);
    } finally {
      setBusyProvider(null);
    }
  };

  const handlePickWorkspace = async () => {
    setPathError(null);
    setPicking(true);
    try {
      await props.pickWorkspace();
    } catch (error) {
      props.reportError(error);
    } finally {
      setPicking(false);
    }
  };

  const handleManualOpen = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = manualPath.trim();
    if (!trimmed) {
      setPathError("请输入本地项目文件夹路径");
      return;
    }
    if (!onOpenWorkspacePath) {
      setPathError("请使用「浏览…」按钮选择项目文件夹");
      return;
    }
    setPathError(null);
    setPicking(true);
    try {
      const opened = await onOpenWorkspacePath(trimmed);
      if (opened) {
        setManualPath("");
        setManualOpen(false);
        props.notify(`已打开工作区 ${opened.name}`);
      }
    } catch (error) {
      setPathError("无法打开该路径，请确认文件夹存在");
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

  const guide = lastAddedProfile ? buildLoginGuide(lastAddedProfile) : null;

  return (
    <div
      ref={rootRef}
      className="onboard ob-root"
      id="onboard"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="obl ob-inner">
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
            {PROVIDERS.map((provider) => {
              const detected = snapshot.detected.includes(provider);
              const count = snapshot.profiles.filter(
                (profile) => profile.provider === provider,
              ).length;
              const statusText = `${detected ? "已检测到 CLI" : "未检测到"}${count > 0 ? ` · ${count} 个账号` : ""}`;
              return (
                <div className="obrow" key={provider}>
                  <ProviderLogo provider={provider} size={16} />
                  <b>{providerNames[provider]}</b>
                  <span
                    className={`ob-status-text${detected ? " ok" : ""}`}
                    title={statusText}
                  >
                    {statusText}
                  </span>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busyProvider === provider}
                    onClick={() => void handleQuickAdd(provider)}
                  >
                    {busyProvider === provider ? (
                      <Loader kind="waiting" size={13} />
                    ) : (
                      <Icon name="plus" size={13} />
                    )}
                    {count > 0 ? "添加账号" : "连接"}
                  </button>
                </div>
              );
            })}
            {addError && <div className="ob-inline-err">{addError}</div>}
            {lastAddedProfile && guide && (
              <div className="ob-login-hint" role="status">
                <div className="ob-login-hint-head">
                  <Icon name="info" size={13} />
                  <b>
                    在独立终端登录 {providerNames[lastAddedProfile.provider]} · {lastAddedProfile.label}
                  </b>
                  <span className="sp" />
                  <button
                    type="button"
                    className="ib"
                    aria-label="收起登录提示"
                    onClick={() => setLastAddedProfile(null)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </div>
                <div className="ob-login-cmd">
                  <code>{guide.command}</code>
                  <button
                    type="button"
                    className="btn sec"
                    onClick={() => copyCommand(guide.command, "登录命令")}
                  >
                    复制
                  </button>
                </div>
              </div>
            )}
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
                {picking && <Loader kind="searching" size={13} />}
                浏览…
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setPathError(null);
                  setManualOpen((open) => !open);
                }}
              >
                手动输入
              </button>
            </div>
            {manualOpen && (
              <form className="ob-manual-path" onSubmit={(e) => void handleManualOpen(e)}>
                <input
                  type="text"
                  className="tinput sm"
                  aria-label="项目文件夹路径"
                  placeholder="例如：C:\Projects\MyApp"
                  value={manualPath}
                  onChange={(e) => {
                    setManualPath(e.target.value);
                    if (pathError) setPathError(null);
                  }}
                />
                <button type="submit" className="btn sec" disabled={picking}>
                  打开
                </button>
              </form>
            )}
            {pathError && <div className="ob-inline-err">{pathError}</div>}
            <div className="obrow" style={{ marginTop: 8, height: 30 }}>
              <span style={{ color: "var(--fg2)" }}>每个会话使用独立工作树</span>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.worktree}
                aria-label="每个会话使用独立工作树"
                className={`sw ${preferences.worktree ? "on" : ""}`}
                onClick={() => void handleToggleWorktree()}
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

        <div className="ob-foot-meta">
          <div className="ob-foot-btns">
            <button
              type="button"
              className="btn pri"
              disabled={finishing}
              onClick={() => void completeOnboarding(true)}
            >
              {finishing && <Loader kind="sonnet" size={13} />}
              {finishing ? "保存中…" : "开始"}{" "}
              <kbd style={{ color: "inherit", opacity: 0.72 }}>Enter</kbd>
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={finishing}
              onClick={() => void completeOnboarding(false)}
            >
              稍后设置
            </button>
          </div>
          {finishError && <div className="ob-inline-err">{finishError}</div>}
        </div>
      </div>

      <aside className="obr" aria-label="状态动效预览">
        <Loader kind={previewKind} size={128} />
        <div className="obr-cap">
          「{LOADER_META[previewKind].name}」 · 十四行诗笔画动态语汇
        </div>
        <div className="px-showcase" role="group" aria-label="切换预览动效">
          {SHOWCASE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`px-sc-item${previewKind === kind ? " act" : ""}`}
              aria-pressed={previewKind === kind}
              onClick={() => setPreviewKind(kind)}
            >
              <Loader kind={kind} size={22} />
              <span>{LOADER_META[kind].name}</span>
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
}

import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { Switch, Segmented, hasOpenOverlay } from "../../components/ui";
import { AsciiBackground } from "../../components/background/AsciiBackground";
import {
  IllustrationBackground,
  useIllustrationBackground,
} from "../../components/illustrations/Illustrations";
import { useEffect, useRef, useState } from "react";
import { BrandMark, Icon, Loader, ProviderLogo } from "../../components/visual";
import { LOADER_META, type LoaderKind } from "../../components/visual/Loader";
import type { ApprovalMode, Provider, ProviderProfile, Workspace } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { providerNames, type ViewProps } from "../context";
import { DEFAULT_PROVIDER_MODELS } from "../settings/constants";
import { AccountConnection } from "../settings/AccountConnection";
import { piLocal, useProfileStatuses } from "../../ipc/accounts";
import "./onboarding.css";
import { FULL_ACCESS_WARNING } from "../settings/constants";
import { approvalModeOptions } from "../../state/approvalModes";

export interface OnboardingViewProps extends ViewProps {
  onOpenWorkspacePath?: (path: string) => Promise<Workspace | null>;
}

const PROVIDERS: Provider[] = ["codex", "antigravity", "pi"];

const SHOWCASE_KINDS: LoaderKind[] = [
  "thinking",
  "searching",
  "reading",
  "planning",
  "coding",
  "waiting",
  "done",
  "failed",
];

// 与输入框权限开关同名（这里不提供计划）
const MODE_OPTIONS: Array<{ value: ApprovalMode; label: string }> = approvalModeOptions(["ReadOnly", "Ask", "Auto", "FullAccess"]);

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;


export function OnboardingView(props: OnboardingViewProps) {
  const { snapshot, workspace, onOpenWorkspacePath } = props;
  const preferences = snapshot.preferences;
  const accountStatuses = useProfileStatuses(snapshot.profiles);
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

  const handleQuickAdd = async (provider: Provider) => {
    setAddError(null);
    const label = await props.prompt(
      provider === "pi" ? "使用本机 Pi 配置" : `添加 ${providerNames[provider]} 账号`,
      provider === "pi" ? "本机" : "默认账号",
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
        // Pi 直接登记本机配置（与终端里的 pi 共用登录），其余提供方创建独立目录后再登录。
        profile =
          provider === "pi"
            ? await piLocal.add(cleanLabel, [])
            : await desktop.addProfile(provider, cleanLabel, []);
      } else {
        profile = {
          id: crypto.randomUUID(),
          provider,
          label: cleanLabel,
          models: [...defaults.models],
          auth_strategy: provider === "pi" ? "system_config" : "isolated_home",
          isolated_home: "",
          plan: defaults.plan,
        };
      }
      props.addProfile(profile);
      setLastAddedProfile(profile);
      props.notify(`已添加 ${providerNames[provider]} · ${profile.label}`);
    } catch (error) {
      if (provider === "pi") setAddError(String(error));
      else props.reportError(error);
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


  const illustrationBg = useIllustrationBackground();
  return (
    <div
      ref={rootRef}
      className="onboard ob-root"
      id="onboard"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {/* 首次引导是第一印象：随用户选择的背景类型展示纸感插画或 ASCII 草地 */}
      {illustrationBg ? (
        <IllustrationBackground art={illustrationBg} />
      ) : (
        <AsciiBackground reduceMotion={preferences.reduce_motion} />
      )}
      <div className="obl ob-inner">
        <div className="obbrand">
          <BrandMark size={34} label="Sonnet" />
          <span>Sonnet</span>
        </div>
        <p className="obsub">三步完成初始配置。</p>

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
                    data-tip={statusText}
                  >
                    {statusText}
                  </span>
                  <TButton
                    type="button"
                    variant="ghost" size="compact"
                    disabled={busyProvider === provider}
                    onClick={() => void handleQuickAdd(provider)}
                  >
                    {busyProvider === provider ? (
                      <Loader kind="waiting" size={13} />
                    ) : (
                      <Icon name="plus" size={13} />
                    )}
                    {count > 0 ? "添加账号" : "连接"}
                  </TButton>
                </div>
              );
            })}
            {addError && <div className="ob-inline-err">{addError}</div>}
            {lastAddedProfile && (
              <AccountConnection
                key={lastAddedProfile.id}
                profile={lastAddedProfile}
                status={accountStatuses[lastAddedProfile.id]}
                onClose={() => setLastAddedProfile(null)}
              />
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
                data-tip={workspace?.path ?? undefined}
              >
                <Icon name="folder" size={14} />
                <span className={`ob-path${workspace ? " set" : ""}`}>
                  {workspace?.path ?? "尚未选择项目文件夹"}
                </span>
              </div>
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={picking}
                onClick={() => void handlePickWorkspace()}
              >
                {picking && <Loader kind="searching" size={13} />}
                浏览…
              </TButton>
              <TButton
                type="button"
                variant="ghost" size="compact"
                onClick={() => {
                  setPathError(null);
                  setManualOpen((open) => !open);
                }}
              >
                手动输入
              </TButton>
            </div>
            {manualOpen && (
              <form className="ob-manual-path" onSubmit={(e) => void handleManualOpen(e)}>
                <TInput
                  type="text"
                  className="sm"
                  aria-label="项目文件夹路径"
                  placeholder="例如：C:\Projects\MyApp"
                  value={manualPath}
                  onChange={(e) => {
                    setManualPath(e.target.value);
                    if (pathError) setPathError(null);
                  }}
                />
                <TButton type="submit" variant="secondary" size="compact" disabled={picking}>
                  打开
                </TButton>
              </form>
            )}
            {pathError && <div className="ob-inline-err">{pathError}</div>}
            <div className="obrow" style={{ marginTop: "var(--space-3)", height: 30 }}>
              <span className="tone-2">每个会话使用独立工作树</span>
              <Switch
                checked={preferences.worktree}
                label="每个会话使用独立工作树"
                onToggle={() => void handleToggleWorktree()}
              />
            </div>
          </div>
        </div>

        <div className="obstep">
          <em>03</em>
          <div>
            <h3>审批方式</h3>
            <p>控制 Agent 执行命令与修改文件前的确认策略，可在输入框随时切换。</p>
            <Segmented label="默认审批方式">
              {MODE_OPTIONS.map((option) => (
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={preferences.default_mode === option.value}
                  className={`${preferences.default_mode === option.value ? "on" : ""} ${option.value === "FullAccess" ? "mode-warn" : ""}`.trim()}
                  onClick={() => void handleSelectMode(option.value)}
                >
                  {option.label}
                </TButton>
              ))}
            </Segmented>
            {preferences.default_mode === "FullAccess" && (
              <p className="mode-warn" role="note">{FULL_ACCESS_WARNING}</p>
            )}
          </div>
        </div>

        <div className="ob-foot-meta">
          <div className="ob-foot-btns">
            <TButton
              type="button"
              variant="primary" size="compact"
              disabled={finishing}
              onClick={() => void completeOnboarding(true)}
            >
              {finishing && <Loader kind="sonnet" size={13} />}
              {finishing ? "保存中…" : "开始"}{" "}
              <kbd className="kbd-hint">Enter</kbd>
            </TButton>
            <TButton
              type="button"
              variant="ghost" size="compact"
              disabled={finishing}
              onClick={() => void completeOnboarding(false)}
            >
              稍后设置
            </TButton>
          </div>
          {finishError && <div className="ob-inline-err">{finishError}</div>}
        </div>
      </div>

      <aside className="obr" aria-label="状态动效预览">
        <Loader kind={previewKind} size={128} />
        <div className="obr-cap">
          「{LOADER_META[previewKind].name}」
        </div>
        <div className="px-showcase" role="group" aria-label="切换预览动效">
          {SHOWCASE_KINDS.map((kind) => (
            <TButton variant="ghost" size="compact" data-layout="sonnet"
              key={kind}
              type="button"
              className={`px-sc-item${previewKind === kind ? " act" : ""}`}
              aria-pressed={previewKind === kind}
              onClick={() => setPreviewKind(kind)}
            >
              <Loader kind={kind} size={22} />
              <span>{LOADER_META[kind].name}</span>
            </TButton>
          ))}
        </div>
      </aside>
    </div>
  );
}

import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { durationMs } from "../../styles/tokens";
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ProviderProfile } from "../../ipc";
import {
  accounts,
  accountStateLabel,
  isLoginUrl,
  isSystemProfile,
  refreshAccount,
  type AccountStatus,
  type LoginPrompt,
} from "../../ipc/accounts";
import { Icon } from "../../components/visual";
import { providerNames } from "../context";
import { PiLocalSetup, PREVIEW_PI_CONFIG } from "./PiLocalSetup";

interface Props {
  profile: ProviderProfile;
  status: AccountStatus | undefined;
  onClose: () => void;
  onStatusChange?: () => Promise<void>;
}

export function AccountConnection({ profile, status, onClose, onStatusChange }: Props) {
  const [busy, setBusy] = useState<"login" | "logout" | "refresh" | null>(null);
  const [prompt, setPrompt] = useState<LoginPrompt | null>(null);
  const [code, setCode] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [detections, setDetections] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const pi = profile.provider === "pi";
  const systemPi = isSystemProfile(profile);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (isTauri()) void accounts.cancel(profile.id).catch(() => {});
    };
  }, [profile.id]);

  useEffect(() => {
    if (busy !== "login" || profile.provider === "pi") return;
    const timer = window.setInterval(() => {
      void accounts
        .loginUrl(profile.id)
        .then((next) => {
          if (mounted.current) setPrompt(next);
        })
        .catch(() => {});
    }, durationMs.loginPoll);
    return () => window.clearInterval(timer);
  }, [busy, profile.id, profile.provider]);

  const reopen = () => {
    if (!prompt || !isLoginUrl(prompt.url)) return;
    void openUrl(prompt.url).catch(() => setError("无法打开系统浏览器，请复制授权地址手动打开"));
  };

  const copy = () => {
    if (!prompt) return;
    void navigator.clipboard
      .writeText(prompt.url)
      .then(() => setCopied(true))
      .catch(() => setError("无法复制授权地址"));
  };

  const run = async (operation: NonNullable<typeof busy>) => {
    setBusy(operation);
    setError(null);
    setCode("");
    setSubmitted(false);
    try {
      if (operation === "refresh") {
        setDetections((count) => count + 1);
        await refreshAccount(profile.id);
      }
      else await accounts[operation](profile.id);
      void onStatusChange?.();
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      if (mounted.current) {
        setBusy(null);
        setPrompt(null);
        setCopied(false);
      }
    }
  };

  const submit = async () => {
    setSubmitted(true);
    try {
      await accounts.submit(profile.id, code);
      setCode("");
    } catch (cause) {
      setError(String(cause));
      setSubmitted(false);
    }
  };

  return (
    <div className="set-panel" role="region" aria-label="账号连接">
      <div className="set-login-head">
        <b>
          {providerNames[profile.provider]} · {profile.label}
        </b>
        <span className="sp" />
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          aria-label="关闭账号连接"
          disabled={busy !== null}
          onClick={onClose}
        >
          <Icon name="x" size={13} />
        </TButton>
      </div>
      <p role="status">
        {accountStateLabel(status)}
        {status?.identity && ` · ${status.identity}`}
        {status?.version && ` · ${status.version}`}
      </p>
      <div className="set-account-path" data-tip={profile.isolated_home}>
        {systemPi ? "本机 Pi 配置 · " : ""}
        {profile.isolated_home}
      </div>
      {status?.message && <p className="hint">{status.message}</p>}
      {systemPi && (
        <PiLocalSetup
          key={detections}
          compact
          preview={isTauri() ? undefined : PREVIEW_PI_CONFIG}
        />
      )}
      {pi && !systemPi && (
        <p className="hint">
          这个 Pi 账号使用独立目录。Pi 没有单独的登录命令：在终端设置
          PI_CODING_AGENT_DIR 为上面的目录后运行 <code>pi</code> 并输入 <code>/login</code>。
          更简单的做法是改用「添加账号 → Pi → 使用本机 Pi 配置」。
        </p>
      )}
      {busy === "login" && !prompt && <p className="hint">正在启动登录流程…</p>}
      {busy === "login" && prompt && (
        <>
          <div className="set-login-open" role="status">
            {prompt.opened && <Icon name="check" size={13} />}
            <span>{prompt.opened ? "已在浏览器中打开授权页" : "无法自动打开浏览器"}</span>
            <TButton type="button" variant="secondary" size="compact" onClick={reopen}>
              <Icon name="external" size={12} />
              {prompt.opened ? "重新打开" : "在浏览器中打开"}
            </TButton>
            <TButton variant="ghost" size="compact" data-layout="sonnet" type="button" className="set-linkish" onClick={copy}>
              {copied ? "已复制授权地址" : "复制授权地址"}
            </TButton>
          </div>
          <p className="hint">
            {prompt.needs_code
              ? "在浏览器完成 Google 授权后，把页面显示的授权码（或完整回调地址）粘贴到这里。"
              : "在浏览器完成授权后会自动回到这里。"}
          </p>
          {prompt.needs_code && (
            <div className="inline-acts">
              <TInput
                className="sm"
                type="password"
                aria-label="授权码或回调地址"
                placeholder="授权码或回调地址"
                value={code}
                autoComplete="off"
                onChange={(event) => setCode(event.target.value)}
              />
              <TButton
                type="button"
                variant="primary" size="compact"
                disabled={!code.trim() || submitted}
                onClick={() => void submit()}
              >
                {submitted ? "正在验证…" : "提交授权"}
              </TButton>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="set-field-err" role="alert">
          {error}
        </p>
      )}
      <div className="inline-acts">
        {busy === "login" ? (
          <TButton
            type="button"
            variant="secondary" size="compact"
            onClick={() => {
              void accounts
                .cancel(profile.id)
                .catch((cause) => setError(String(cause)));
            }}
          >
            取消登录
          </TButton>
        ) : systemPi ? null : status?.state === "connected" ? (
          <TButton
            type="button"
            variant="secondary" size="compact"
            disabled={!isTauri() || busy !== null}
            onClick={() => void run("logout")}
          >
            {busy === "logout" ? "正在退出…" : "退出登录"}
          </TButton>
        ) : pi ? null : (
          <TButton
            type="button"
            variant="primary" size="compact"
            disabled={
              !isTauri() || busy !== null || status?.state === "missing_cli"
            }
            onClick={() => void run("login")}
          >
            {status?.state === "expired" || status?.state === "unavailable"
              ? "重新连接"
              : "登录"}
          </TButton>
        )}
        <TButton
          type="button"
          variant="ghost" size="compact"
          disabled={!isTauri() || busy !== null}
          onClick={() => void run("refresh")}
        >
          {busy === "refresh" ? "正在检测…" : pi ? "重新检测" : "刷新状态"}
        </TButton>
      </div>
    </div>
  );
}

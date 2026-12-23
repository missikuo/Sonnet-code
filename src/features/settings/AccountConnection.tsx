import { durationMs } from "../../styles/tokens";
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { ProviderProfile } from "../../ipc";
import {
  accounts,
  accountStateLabel,
  refreshAccount,
  type AccountStatus,
} from "../../ipc/accounts";
import { Icon } from "../../components/visual";
import { providerNames } from "../context";

interface Props {
  profile: ProviderProfile;
  status: AccountStatus | undefined;
  onClose: () => void;
  onStatusChange?: () => Promise<void>;
}

export function AccountConnection({ profile, status, onClose, onStatusChange }: Props) {
  const [busy, setBusy] = useState<"login" | "logout" | "refresh" | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (isTauri()) void accounts.cancel(profile.id).catch(() => {});
    };
  }, [profile.id]);

  useEffect(() => {
    if (busy !== "login" || profile.provider !== "antigravity") return;
    const timer = window.setInterval(() => {
      void accounts
        .loginUrl(profile.id)
        .then((link) => {
          if (mounted.current) setUrl(link);
        })
        .catch(() => {});
    }, durationMs.loginPoll);
    return () => window.clearInterval(timer);
  }, [busy, profile.id, profile.provider]);

  const run = async (operation: NonNullable<typeof busy>) => {
    setBusy(operation);
    setError(null);
    setCode("");
    setSubmitted(false);
    try {
      if (operation === "refresh") await refreshAccount(profile.id);
      else await accounts[operation](profile.id);
      void onStatusChange?.();
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      if (mounted.current) {
        setBusy(null);
        setUrl(null);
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
        <button
          type="button"
          className="ib"
          aria-label="关闭账号连接"
          disabled={busy !== null}
          onClick={onClose}
        >
          <Icon name="x" size={13} />
        </button>
      </div>
      <p role="status">
        {accountStateLabel(status)}
        {status?.identity && ` · ${status.identity}`}
        {status?.version && ` · ${status.version}`}
      </p>
      <div className="set-account-path" data-tip={profile.isolated_home}>
        {profile.isolated_home}
      </div>
      {status?.message && <p className="hint">{status.message}</p>}
      {busy === "login" && (
        <p className="hint">
          {profile.provider === "antigravity"
            ? "在 Google 完成授权后，提交授权码或回调地址。"
            : "请在浏览器中完成授权。"}
        </p>
      )}
      {busy === "login" && url && (
        <div className="inline-acts">
          <button
            type="button"
            className="btn sec"
            onClick={() => {
              void navigator.clipboard
                .writeText(url)
                .catch(() => setError("无法复制授权地址"));
            }}
          >
            复制 Google 授权地址
          </button>
          <input
            className="tinput sm"
            type="password"
            aria-label="授权码或回调地址"
            placeholder="授权码或回调地址"
            value={code}
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
          />
          <button
            type="button"
            className="btn sec"
            disabled={!code.trim() || submitted}
            onClick={() => void submit()}
          >
            {submitted ? "正在验证…" : "提交授权"}
          </button>
        </div>
      )}
      {error && (
        <p className="set-field-err" role="alert">
          {error}
        </p>
      )}
      <div className="inline-acts">
        {busy === "login" ? (
          <button
            type="button"
            className="btn sec"
            onClick={() => {
              void accounts
                .cancel(profile.id)
                .catch((cause) => setError(String(cause)));
            }}
          >
            取消登录
          </button>
        ) : status?.state === "connected" ? (
          <button
            type="button"
            className="btn sec"
            disabled={!isTauri() || busy !== null}
            onClick={() => void run("logout")}
          >
            {busy === "logout" ? "正在退出…" : "退出登录"}
          </button>
        ) : (
          <button
            type="button"
            className="btn pri"
            disabled={
              !isTauri() || busy !== null || status?.state === "missing_cli"
            }
            onClick={() => void run("login")}
          >
            {status?.state === "expired" || status?.state === "unavailable"
              ? "重新连接"
              : "登录"}
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          disabled={!isTauri() || busy !== null}
          onClick={() => void run("refresh")}
        >
          {busy === "refresh" ? "正在检测…" : "刷新状态"}
        </button>
      </div>
    </div>
  );
}

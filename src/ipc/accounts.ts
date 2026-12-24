import { durationMs } from "../styles/tokens";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import type { ProviderProfile } from "./generated";

export interface ModelCapability {
  id: string;
  label: string;
  efforts: string[];
  input_types: string[];
  service_tiers: string[];
  default_effort: string | null;
  context_window: number | null;
}

export interface LoginPrompt {
  url: string;
  opened: boolean;
  needs_code: boolean;
}

export interface PiCredential {
  provider: string;
  kind: "oauth" | "api_key" | "other";
}

export interface PiLocalConfig {
  agent_dir: string | null;
  from_env: boolean;
  exists: boolean;
  cli_installed: boolean;
  credentials: PiCredential[];
  custom_providers: string[];
  env_keys: string[];
  default_model: string | null;
  profile_id: string | null;
}

/** 与后端、capability 白名单一致：只允许提供方自己的 https 授权页。 */
const LOGIN_HOSTS = ["accounts.google.com", "auth.openai.com"];

export function isLoginUrl(url: string) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password &&
      LOGIN_HOSTS.includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export const isSystemProfile = (profile: ProviderProfile) =>
  profile.auth_strategy === "system_config";

export const piLocalReady = (config: PiLocalConfig | null) =>
  !!config?.exists &&
  config.credentials.length + config.custom_providers.length + config.env_keys.length > 0;

export const piLocal = {
  detect: () => invoke<PiLocalConfig>("detect_pi_config"),
  add: (label: string, models: string[]) =>
    invoke<ProviderProfile>("add_pi_system_profile", { label, models }),
};

export interface AccountStatus {
  state: "missing_cli" | "signed_out" | "connected" | "expired" | "unavailable";
  version: string | null;
  identity: string | null;
  models: ModelCapability[] | null;
  message: string | null;
}

let statuses: Readonly<Record<string, AccountStatus>> = {};
const pending = new Map<string, Promise<AccountStatus>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getStatuses = () => statuses;

function publish(profileId: string, status: AccountStatus) {
  statuses = { ...statuses, [profileId]: status };
  listeners.forEach((listener) => listener());
  return status;
}

export const accountStatus = (profileId: string) => statuses[profileId];

export function profileModels(profile: ProviderProfile) {
  const discovered = accountStatus(profile.id)?.models;
  if (!discovered) {
    return profile.models.map((id) => ({ id, label: id }));
  }
  const models: { id: string; label: string }[] = discovered;
  const ids = new Set(models.map((model) => model.id));
  return [
    ...models,
    ...profile.models
      .filter((id) => !ids.has(id))
      .map((id) => ({ id, label: id })),
  ];
}

export function refreshAccount(profileId: string) {
  const prior = pending.get(profileId);
  if (prior) return prior;
  const request = invoke<AccountStatus>("profile_status", { profileId })
    .catch((error: unknown): AccountStatus => ({
      state: "unavailable",
      version: null,
      identity: null,
      models: null,
      message: String(error),
    }))
    .then((status) => publish(profileId, status))
    .finally(() => pending.delete(profileId));
  pending.set(profileId, request);
  return request;
}

export function useProfileStatuses(profiles: readonly ProviderProfile[]) {
  const value = useSyncExternalStore(subscribe, getStatuses);
  const ids = profiles.map((profile) => profile.id).join(",");
  useEffect(() => {
    if (!isTauri() || !ids) return;
    const refresh = () =>
      ids.split(",").forEach((id) => void refreshAccount(id));
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, durationMs.accountRefresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [ids]);
  return value;
}

export const accounts = {
  login: async (profileId: string) => {
    return publish(
      profileId,
      await invoke<AccountStatus>("login_profile", { profileId }),
    );
  },
  cancel: (profileId: string) =>
    invoke<void>("cancel_profile_login", { profileId }),
  loginUrl: (profileId: string) =>
    invoke<LoginPrompt | null>("profile_login_url", { profileId }),
  submit: (profileId: string, code: string) =>
    invoke<void>("submit_profile_login", { profileId, code }),
  logout: async (profileId: string) => {
    return publish(
      profileId,
      await invoke<AccountStatus>("logout_profile", { profileId }),
    );
  },
};

export function accountStateLabel(status: AccountStatus | undefined) {
  switch (status?.state) {
    case "missing_cli":
      return "未检测到 CLI";
    case "signed_out":
      return "未登录";
    case "connected":
      return "已登录";
    case "expired":
      return "登录已失效";
    case "unavailable":
      return "无法验证";
    default:
      return "检测中";
  }
}

import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { piLocal, piLocalReady, type PiLocalConfig } from "../../ipc/accounts";
import { Icon, Loader } from "../../components/visual";

/** 浏览器预览（无 Tauri）用的示例数据。 */
export const PREVIEW_PI_CONFIG: PiLocalConfig = {
  agent_dir: "C:\\Users\\demo\\.pi\\agent",
  from_env: false,
  exists: true,
  cli_installed: true,
  credentials: [
    { provider: "anthropic", kind: "oauth" },
    { provider: "openai-codex", kind: "oauth" },
    { provider: "deepseek", kind: "api_key" },
  ],
  custom_providers: [],
  env_keys: [],
  default_model: "anthropic/claude-sonnet-4-5",
  profile_id: null,
};

const credentialLabel = {
  oauth: "已登录",
  api_key: "API Key",
  other: "已配置",
} as const;

interface Props {
  /** 每次检测完成都会回报，供外层决定「使用本机 Pi 配置」能否点击。 */
  onDetected?: (config: PiLocalConfig | null) => void;
  /** 账号已存在时只读展示：不提示「已添加」，重新检测交给外层按钮。 */
  compact?: boolean;
  /** 预览环境没有 Tauri，用这份数据代替检测。 */
  preview?: PiLocalConfig;
}

export function PiLocalSetup({ onDetected, compact, preview }: Props) {
  const [config, setConfig] = useState<PiLocalConfig | null>(preview ?? null);
  const [error, setError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(!preview);
  const report = useRef(onDetected);
  report.current = onDetected;

  const detect = useCallback(async () => {
    if (preview || !isTauri()) {
      setDetecting(false);
      report.current?.(preview ?? null);
      return;
    }
    setDetecting(true);
    setError(null);
    try {
      const next = await piLocal.detect();
      setConfig(next);
      report.current?.(next);
    } catch (cause) {
      setError(String(cause));
      report.current?.(null);
    } finally {
      setDetecting(false);
    }
  }, [preview]);

  useEffect(() => {
    void detect();
  }, [detect]);

  const redetect = (
    <TButton type="button" variant="ghost" size="compact" disabled={detecting} onClick={() => void detect()}>
      {detecting ? <Loader kind="searching" size={12} /> : <Icon name="retry" size={12} />}
      {detecting ? "正在检测…" : "重新检测"}
    </TButton>
  );

  if (detecting && !config) {
    return (
      <div className="set-pi" role="status">
        <p className="set-pi-note">正在检测本机 Pi 配置…</p>
      </div>
    );
  }

  if (error || !config) {
    return (
      <div className="set-pi">
        <p className="set-field-err flush" role="alert">
          {error ?? "无法检测本机 Pi 配置"}
        </p>
        <div className="inline-acts">{redetect}</div>
      </div>
    );
  }

  const ready = piLocalReady(config);
  const sources = [
    ...config.credentials.map((item) => ({
      key: `auth:${item.provider}`,
      name: item.provider,
      tag: credentialLabel[item.kind],
      from: "auth.json",
    })),
    ...config.custom_providers.map((name) => ({
      key: `models:${name}`,
      name,
      tag: "自定义",
      from: "models.json",
    })),
    ...config.env_keys.map((name) => ({
      key: `env:${name}`,
      name,
      tag: "环境变量",
      from: "API Key",
    })),
  ];

  return (
    <div className="set-pi">
      {!config.exists || !ready ? (
        <div className="set-pi-empty">
          <b>{config.exists ? "Pi 还没有登录任何提供方" : "没有找到本机 Pi 配置"}</b>
          <p>
            在终端运行 <code>pi</code>，输入 <code>/login</code> 登录一次（或配置提供方 API Key），
            然后回到这里重新检测。
          </p>
          {!config.cli_installed && (
            <p>
              也没有检测到 <code>pi</code> 命令，请先安装：
              <code>npm install -g @earendil-works/pi-coding-agent</code>
            </p>
          )}
        </div>
      ) : (
        <ul className="set-pi-list" aria-label="本机 Pi 可用的提供方">
          {sources.map((source) => (
            <li key={source.key}>
              <Icon name="check" size={12} />
              <span className="set-pi-name">{source.name}</span>
              <span className="tag t-done">{source.tag}</span>
              <span className="set-pi-from">{source.from}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="set-pi-meta">
        {config.default_model && <span>默认模型 {config.default_model}</span>}
        {config.agent_dir && !compact && (
          <span className="set-pi-dir" data-tip={config.agent_dir}>
            {config.from_env ? "PI_CODING_AGENT_DIR · " : ""}
            {config.agent_dir}
          </span>
        )}
      </div>
      {!compact && config.profile_id && (
        <p className="set-pi-note">本机 Pi 配置已经添加过，可在账号列表里管理。</p>
      )}
      {!compact && <div className="inline-acts">{redetect}</div>}
    </div>
  );
}

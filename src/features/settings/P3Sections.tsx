import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type {
  ApprovalMode,
  CleanupResult,
  DatabaseMaintenanceResult,
  ExternalSessionDetail,
  ExternalSessionSummary,
  HostDiagnostics,
  StorageReport,
  TaskDir,
  UpdateCheckReport,
  WorkspaceConfig,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { profileModels } from "../../ipc/accounts";
import { providerNames, type ViewProps } from "../context";
import { APPROVAL_MODE_OPTIONS, EDITOR_OPTIONS, FULL_ACCESS_WARNING } from "./constants";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatIso(iso: string | null | undefined): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function installSourceLabel(src: string): string {
  switch (src) {
    case "managed":
      return "托管安装";
    case "npm_global":
      return "npm 全局";
    case "system":
      return "系统 PATH";
    case "missing":
      return "未安装";
    default:
      return src;
  }
}

export function ProjectConfigCard({ props }: { props: ViewProps }) {
  const workspaces = props.snapshot.workspaces;
  const profiles = props.snapshot.profiles;
  const [wsId, setWsId] = useState<string>(
    () => props.workspace?.id ?? workspaces[0]?.id ?? "",
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<WorkspaceConfig | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [defaultProfileId, setDefaultProfileId] = useState<string>("");
  const [defaultModel, setDefaultModel] = useState("");
  const [defaultEffort, setDefaultEffort] = useState("");
  const [defaultMode, setDefaultMode] = useState<"" | ApprovalMode>("");
  const [defaultDir, setDefaultDir] = useState<"" | TaskDir>("");
  const [defaultBaseBranch, setDefaultBaseBranch] = useState("");
  const [editor, setEditor] = useState("");
  const [gitName, setGitName] = useState("");
  const [gitEmail, setGitEmail] = useState("");
  const [initScript, setInitScript] = useState("");
  const [newEnvKey, setNewEnvKey] = useState("");
  const [newEnvValue, setNewEnvValue] = useState("");
  const [pendingEnv, setPendingEnv] = useState<Record<string, string>>({});
  const [removedEnvKeys, setRemovedEnvKeys] = useState<string[]>([]);

  useEffect(() => {
    if (!wsId && workspaces[0]?.id) {
      setWsId(workspaces[0].id);
    }
  }, [wsId, workspaces]);

  const hydrate = useCallback((cfg: WorkspaceConfig) => {
    setConfig(cfg);
    setDisplayName(cfg.display_name ?? "");
    setDefaultProfileId(cfg.default_profile_id ?? "");
    setDefaultModel(cfg.default_model ?? "");
    setDefaultEffort(cfg.default_effort ?? "");
    setDefaultMode(cfg.default_mode ?? "");
    setDefaultDir(cfg.default_dir ?? "");
    setDefaultBaseBranch(cfg.default_base_branch ?? "");
    setEditor(cfg.editor ?? "");
    setGitName(cfg.git_identity_name ?? "");
    setGitEmail(cfg.git_identity_email ?? "");
    setInitScript(cfg.worktree_init_script ?? "");
    setPendingEnv({});
    setRemovedEnvKeys([]);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime() || !wsId) return;
    let alive = true;
    setLoading(true);
    setError(null);
    desktop.workspaceConfig(wsId).then(
      (cfg) => {
        if (!alive) return;
        hydrate(cfg);
        setLoading(false);
      },
      (err) => {
        if (!alive) return;
        setError(String(err));
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [wsId, hydrate]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === defaultProfileId) ?? null,
    [profiles, defaultProfileId],
  );

  const modelChoices = useMemo(
    () => (selectedProfile ? profileModels(selectedProfile) : []),
    [selectedProfile],
  );

  const existingEnvKeys = useMemo(
    () =>
      (config?.env_keys ?? []).filter((k) => !removedEnvKeys.includes(k)),
    [config, removedEnvKeys],
  );

  const addEnvPair = () => {
    const k = newEnvKey.trim();
    if (!k) return;
    setPendingEnv((prev) => ({ ...prev, [k]: newEnvValue }));
    setRemovedEnvKeys((prev) => prev.filter((item) => item !== k));
    setNewEnvKey("");
    setNewEnvValue("");
  };

  const handleSave = async () => {
    if (!wsId) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await desktop.saveWorkspaceConfig(wsId, {
        display_name: displayName.trim() || null,
        icon: config?.icon ?? null,
        default_profile_id: defaultProfileId || null,
        default_model: defaultModel.trim() || null,
        default_effort: defaultEffort.trim() || null,
        default_mode: defaultMode || null,
        default_dir: defaultDir || null,
        default_base_branch: defaultBaseBranch.trim() || null,
        worktree_init_script: initScript.trim() || null,
        editor: editor.trim() || null,
        git_identity_name: gitName.trim() || null,
        git_identity_email: gitEmail.trim() || null,
        allowed_mcp_servers: config?.allowed_mcp_servers ?? null,
        allowed_skills: config?.allowed_skills ?? null,
        extra_repos: config?.extra_repos ?? [],
        env_vars: Object.keys(pendingEnv).length > 0 ? pendingEnv : null,
        remove_env_keys: removedEnvKeys,
      });
      hydrate(saved);
      props.notify("已保存项目级默认配置");
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!isTauriRuntime()) {
    return (
      <>
        <div className="scard-label">项目级默认配置</div>
        <div className="scard scard-pad">
          <p className="hint">
            项目级默认账号、模型、分支、初始化脚本与环境变量配置需要在桌面端使用。
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="scard-label">
        <span>项目级默认配置</span>
        <span className="sp" />
        {workspaces.length > 0 && (
          <select
            className="set-p3-select"
            aria-label="选择配置的工作区"
            value={wsId}
            onChange={(e) => setWsId(e.target.value)}
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="scard scard-pad">
        {workspaces.length === 0 ? (
          <p className="hint">请先打开一个工作区以配置项目级默认值。</p>
        ) : loading ? (
          <div className="wb-code-note">
            <Loader kind="reading" size={13} />
            <span>正在读取项目配置…</span>
          </div>
        ) : (
          <div className="set-p3-form">
            <div className="set-p3-grid">
              <label className="set-p3-field">
                <span>显示名称</span>
                <input
                  value={displayName}
                  placeholder="留空则使用目录名"
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
              <label className="set-p3-field">
                <span>默认基准分支</span>
                <input
                  value={defaultBaseBranch}
                  placeholder="例如 main / develop"
                  onChange={(e) => setDefaultBaseBranch(e.target.value)}
                />
              </label>
              <label className="set-p3-field">
                <span>默认账号</span>
                <select
                  value={defaultProfileId}
                  onChange={(e) => {
                    setDefaultProfileId(e.target.value);
                    setDefaultModel("");
                  }}
                >
                  <option value="">跟随应用默认</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {providerNames[p.provider]} · {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="set-p3-field">
                <span>默认模型</span>
                {modelChoices.length > 0 ? (
                  <select
                    value={defaultModel}
                    onChange={(e) => setDefaultModel(e.target.value)}
                  >
                    <option value="">跟随账号默认</option>
                    {modelChoices.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={defaultModel}
                    placeholder="留空跟随默认"
                    onChange={(e) => setDefaultModel(e.target.value)}
                  />
                )}
              </label>
              <label className="set-p3-field">
                <span>默认审批模式</span>
                <select
                  value={defaultMode}
                  onChange={(e) => setDefaultMode(e.target.value as "" | ApprovalMode)}
                >
                  <option value="">跟随应用默认</option>
                  {APPROVAL_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {defaultMode === "FullAccess" && (
                  <small className="mode-warn" role="note">{FULL_ACCESS_WARNING}</small>
                )}
              </label>
              <label className="set-p3-field">
                <span>默认工作目录</span>
                <select
                  value={defaultDir}
                  onChange={(e) => setDefaultDir(e.target.value as "" | TaskDir)}
                >
                  <option value="">跟随应用默认</option>
                  <option value="tree">独立工作树</option>
                  <option value="current">当前目录</option>
                </select>
              </label>
              <label className="set-p3-field">
                <span>默认推理力度</span>
                <select
                  value={defaultEffort}
                  onChange={(e) => setDefaultEffort(e.target.value)}
                >
                  <option value="">跟随模型默认</option>
                  {["none", "minimal", "low", "medium", "high", "xhigh", "max"].map(
                    (lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label className="set-p3-field">
                <span>项目编辑器覆盖</span>
                <select
                  value={editor}
                  onChange={(e) => setEditor(e.target.value)}
                >
                  <option value="">跟随应用默认</option>
                  {EDITOR_OPTIONS.map((ed) => (
                    <option key={ed} value={ed}>
                      {ed}
                    </option>
                  ))}
                </select>
              </label>
              <label className="set-p3-field">
                <span>Git 用户名</span>
                <input
                  value={gitName}
                  placeholder="可选"
                  onChange={(e) => setGitName(e.target.value)}
                />
              </label>
              <label className="set-p3-field">
                <span>Git 邮箱</span>
                <input
                  value={gitEmail}
                  placeholder="可选"
                  onChange={(e) => setGitEmail(e.target.value)}
                />
              </label>
            </div>

            <label className="set-p3-field">
              <span>工作树初始化脚本</span>
              <textarea
                rows={2}
                value={initScript}
                placeholder="例如 pnpm install --frozen-lockfile"
                onChange={(e) => setInitScript(e.target.value)}
              />
            </label>

            <div className="set-p3-env">
              <div className="set-p3-env-head">
                <b>环境变量键名</b>
                <small>仅展示键名，保存新值会覆盖同名变量，不会明文回显历史值</small>
              </div>
              {(existingEnvKeys.length > 0 || Object.keys(pendingEnv).length > 0) && (
                <div className="set-p3-tags">
                  {existingEnvKeys.map((k) => (
                    <span className="tag t-queue set-p3-tag" key={k}>
                      <span className="mono">{k}</span>
                      <button
                        type="button"
                        aria-label={`移除环境变量 ${k}`}
                        onClick={() =>
                          setRemovedEnvKeys((prev) =>
                            prev.includes(k) ? prev : [...prev, k],
                          )
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {Object.keys(pendingEnv).map((k) => (
                    <span className="tag t-done set-p3-tag" key={`new:${k}`}>
                      <span className="mono">{k} (待保存)</span>
                      <button
                        type="button"
                        aria-label={`取消添加 ${k}`}
                        onClick={() =>
                          setPendingEnv((prev) => {
                            const next = { ...prev };
                            delete next[k];
                            return next;
                          })
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="set-p3-env-add">
                <input
                  value={newEnvKey}
                  placeholder="KEY_NAME"
                  onChange={(e) => setNewEnvKey(e.target.value)}
                />
                <input
                  type="password"
                  value={newEnvValue}
                  placeholder="变量值"
                  onChange={(e) => setNewEnvValue(e.target.value)}
                />
                <button type="button" className="btn sec" onClick={addEnvPair}>
                  添加
                </button>
              </div>
            </div>

            {error && (
              <div className="set-field-err" style={{ padding: 0 }} role="alert">
                {error}
              </div>
            )}

            <div className="inline-acts" style={{ justifyContent: "space-between" }}>
              <span className="hint" style={{ margin: 0 }}>
                优先级：应用默认 &lt; 项目配置 &lt; 会话配置 &lt; 本次发送选择
              </span>
              <button
                type="button"
                className="btn pri"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving && <Loader kind="coding" size={12} />}
                {saving ? "保存中…" : "保存项目配置"}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export function ExternalSessionImportCard({ props }: { props: ViewProps }) {
  const workspaces = props.snapshot.workspaces;
  const profiles = props.snapshot.profiles;
  const [sessions, setSessions] = useState<ExternalSessionSummary[]>([]);
  const [scanning, setScanning] = useState(false);
  const [onlyWorkspace, setOnlyWorkspace] = useState(false);
  const [targetWsId, setTargetWsId] = useState(
    () => props.workspace?.id ?? workspaces[0]?.id ?? "",
  );
  const [targetProfileId, setTargetProfileId] = useState(
    () => profiles[0]?.id ?? "",
  );
  const [preview, setPreview] = useState<ExternalSessionDetail | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!targetWsId && workspaces[0]?.id) setTargetWsId(workspaces[0].id);
  }, [targetWsId, workspaces]);

  useEffect(() => {
    if (!targetProfileId && profiles[0]?.id) setTargetProfileId(profiles[0].id);
  }, [targetProfileId, profiles]);

  const handleScan = async () => {
    if (!isTauriRuntime()) return;
    setScanning(true);
    setError(null);
    setPreview(null);
    try {
      const items = await desktop.scanExternalSessions(
        onlyWorkspace && targetWsId ? targetWsId : undefined,
        60,
      );
      setSessions(items);
    } catch (err) {
      setError(String(err));
    } finally {
      setScanning(false);
    }
  };

  const handlePreview = async (item: ExternalSessionSummary) => {
    setLoadingPreview(true);
    setError(null);
    try {
      const detail = await desktop.previewExternalSession(item.path);
      setPreview(detail);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleImport = async (item: ExternalSessionSummary) => {
    const profile = profiles.find((p) => p.id === (item.profile_id ?? targetProfileId)) ?? profiles[0];
    if (!targetWsId || !profile) {
      setError("请先确保已打开工作区并至少添加一个账号");
      return;
    }
    const model =
      item.model ??
      profileModels(profile)[0]?.id ??
      profile.models[0] ??
      "default";
    setImportingPath(item.path);
    setError(null);
    try {
      const task = await desktop.importExternalSession(
        targetWsId,
        item.path,
        profile.id,
        model,
      );
      setSessions((prev) =>
        prev.map((s) =>
          s.source_id === item.source_id ? { ...s, already_imported: true } : s,
        ),
      );
      props.notify(`已导入会话「${task.title}」`);
    } catch (err) {
      setError(String(err));
    } finally {
      setImportingPath(null);
    }
  };

  return (
    <>
      <div className="scard-label" style={{ marginTop: "var(--space-7)" }}>
        <span>导入外部历史会话</span>
        <span className="sp" />
        {isTauriRuntime() && (
          <button
            type="button"
            className="btn sec"
            disabled={scanning}
            onClick={() => void handleScan()}
          >
            {scanning ? <Loader kind="searching" size={12} /> : <Icon name="search" size={12} />}
            <span>{scanning ? "扫描中…" : "扫描本机会话"}</span>
          </button>
        )}
      </div>
      <div className="scard scard-pad">
        {!isTauriRuntime() ? (
          <p className="hint">
            历史会话扫描与导入需要在桌面端运行，支持读取本机 Codex 与 Pi 的 JSONL 转录文件。
          </p>
        ) : (
          <div className="set-p3-form">
            <div className="set-p3-toolbar">
              <label className="set-p3-inline">
                <input
                  type="checkbox"
                  checked={onlyWorkspace}
                  onChange={(e) => setOnlyWorkspace(e.target.checked)}
                />
                <span>仅筛选当前工作区</span>
              </label>
              <select
                className="set-p3-select"
                aria-label="导入目标工作区"
                value={targetWsId}
                onChange={(e) => setTargetWsId(e.target.value)}
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    目标：{ws.name}
                  </option>
                ))}
              </select>
              <select
                className="set-p3-select"
                aria-label="导入绑定账号"
                value={targetProfileId}
                onChange={(e) => setTargetProfileId(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    账号：{providerNames[p.provider]} · {p.label}
                  </option>
                ))}
              </select>
            </div>
            {error && (
              <div className="set-field-err" style={{ padding: 0 }} role="alert">
                {error}
              </div>
            )}
            {sessions.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>
                点击「扫描本机会话」发现 Codex / Pi 的历史对话。已导入记录会去重且不重复计入用量；Antigravity 二进制会话库暂不支持解析。
              </p>
            ) : (
              <div className="set-tools-list">
                {sessions.map((item) => (
                  <div key={item.source_id} className="set-tool-row">
                    <ProviderLogo provider={item.provider} size={15} />
                    <div className="set-tool-body">
                      <div className="set-tool-head">
                        <b>{item.title}</b>
                        <span className="tag t-queue">{item.message_count} 条</span>
                        {item.already_imported && (
                          <span className="tag t-done">已导入</span>
                        )}
                        {item.can_resume_native && (
                          <span className="tag t-queue">可原生续聊</span>
                        )}
                      </div>
                      <div className="set-tool-meta">
                        <span>{formatIso(item.updated_at)}</span>
                        {item.model && <span className="mono">{item.model}</span>}
                        {item.cwd && <span className="mono">{item.cwd}</span>}
                      </div>
                    </div>
                    <div className="set-account-acts">
                      <button
                        type="button"
                        className="btn ghost"
                        disabled={loadingPreview}
                        onClick={() => void handlePreview(item)}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        className="btn sec"
                        disabled={
                          item.already_imported || importingPath === item.path
                        }
                        onClick={() => void handleImport(item)}
                      >
                        {importingPath === item.path ? "导入中…" : "导入"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {preview && (
              <div className="set-p3-preview">
                <div className="set-p3-preview-head">
                  <b>预览 · {preview.summary.title}</b>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => setPreview(null)}
                  >
                    收起
                  </button>
                </div>
                <div className="set-p3-preview-list">
                  {preview.messages.slice(-12).map((m, idx) => (
                    <div className="set-p3-msg" key={`${idx}-${m.role}`}>
                      <span className="tag t-queue">
                        {m.role === "user" ? "用户" : "助手"}
                      </span>
                      <span>{m.text.slice(0, 400)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

export function DiagnosticsMaintenanceSection({ props }: { props: ViewProps }) {
  const [host, setHost] = useState<HostDiagnostics | null>(null);
  const [storage, setStorage] = useState<StorageReport | null>(null);
  const [updates, setUpdates] = useState<UpdateCheckReport | null>(null);
  const [cleanupResult, setCleanupResult] = useState<CleanupResult | null>(null);
  const [maintResult, setMaintResult] =
    useState<DatabaseMaintenanceResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    setError(null);
    try {
      const [h, s, u] = await Promise.all([
        desktop.hostDiagnostics(),
        desktop.storageReport(),
        desktop.checkUpdates(),
      ]);
      setHost(h);
      setStorage(s);
      setUpdates(u);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCleanup = async (dryRun: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await desktop.cleanupStorage({
        dry_run: dryRun,
        remove_orphan_checkpoints: true,
        remove_orphan_worktrees: true,
        remove_orphan_attachments: true,
      });
      setCleanupResult(res);
      if (!dryRun) {
        props.notify("已完成孤立数据清理");
        await loadAll();
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleVacuum = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await desktop.vacuumDatabase();
      setMaintResult(res);
      props.notify(res.integrity_ok ? "数据库检查通过并已完成压缩" : "数据库完整性异常");
      await loadAll();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await desktop.exportDiagnosticsReport();
      await navigator.clipboard.writeText(res.report_json);
      props.notify("已复制脱敏诊断报告到剪贴板");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!isTauriRuntime()) {
    return (
      <>
        <div className="scard-label" style={{ marginTop: "var(--space-7)" }}>
          诊断与数据维护
        </div>
        <div className="scard scard-pad">
          <p className="hint">
            CLI 版本探测、宿主机资源、存储报告、安全清理、数据库压缩与脱敏报告导出需要在桌面端运行。
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="scard-label" style={{ marginTop: "var(--space-7)" }}>
        <span>诊断、资源与更新</span>
        <span className="sp" />
        <button
          type="button"
          className="btn ghost"
          disabled={loading || busy}
          onClick={() => void loadAll()}
        >
          {loading ? <Loader kind="searching" size={12} /> : <Icon name="retry" size={12} />}
          <span>刷新</span>
        </button>
        <button
          type="button"
          className="btn sec"
          disabled={busy}
          onClick={() => void handleExport()}
        >
          复制脱敏诊断报告
        </button>
      </div>

      {error && (
        <div className="set-field-err" style={{ padding: "0 0 var(--space-3)" }} role="alert">
          {error}
        </div>
      )}

      {host && (
        <div className="scard">
          <div className="scrow">
            <div className="scrow-l">
              <b>宿主资源</b>
              <small>
                PID {host.pid} · {host.logical_cpus} 逻辑核心 · 运行轮次{" "}
                {host.running_turns} · 活跃终端 {host.active_terminals}
              </small>
            </div>
            <div className="scrow-r mono txt-xs">
              内存 {host.memory_load_pct}%
            </div>
          </div>
          <div className="scrow">
            <div className="scrow-l">
              <b>内存与磁盘</b>
              <small>
                可用内存 {formatBytes(host.memory_available_bytes)} /{" "}
                {formatBytes(host.memory_total_bytes)} · 数据盘可用{" "}
                {formatBytes(host.data_disk_free_bytes)} /{" "}
                {formatBytes(host.data_disk_total_bytes)}
              </small>
            </div>
            <div className="scrow-r mono txt-xs">
              进程 {formatBytes(host.process_working_set_bytes)}
            </div>
          </div>
        </div>
      )}

      {updates && (
        <>
          <div className="scard-label">提供方 CLI 与更新状态</div>
          <div className="scard">
            <div className="scrow">
              <div className="scrow-l">
                <b>更新渠道：{updates.update_channel}</b>
                <small>{updates.note}</small>
              </div>
              <div className="scrow-r">
                <span className="skey">v{updates.app_version}</span>
              </div>
            </div>
            {updates.providers.map((p) => (
              <div className="scrow" key={p.provider}>
                <div className="scrow-l">
                  <b style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                    <ProviderLogo provider={p.provider} size={14} />
                    <span>{providerNames[p.provider]}</span>
                    <span className="tag t-queue">
                      {installSourceLabel(p.install_source)}
                    </span>
                  </b>
                  <small className="mono">{p.path ?? p.error ?? "未找到可执行文件"}</small>
                </div>
                <div className="scrow-r mono txt-xs">
                  {p.version ?? (p.available ? "未知版本" : "不可用")}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {storage && (
        <>
          <div className="scard-label">
            <span>存储占用与维护</span>
            <span className="sp" />
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => void handleCleanup(true)}
            >
              预览清理
            </button>
            <button
              type="button"
              className="btn sec"
              disabled={busy}
              onClick={() => void handleCleanup(false)}
            >
              清理孤立项
            </button>
            <button
              type="button"
              className="btn sec"
              disabled={busy}
              onClick={() => void handleVacuum()}
            >
              检查并压缩数据库
            </button>
          </div>
          <div className="scard">
            <div className="scrow">
              <div className="scrow-l">
                <b>会话数据库</b>
                <small>
                  会话 {storage.task_count}（进行中 {storage.live_task_count} · 已归档{" "}
                  {storage.closed_task_count}） · 附件 {storage.attachment_count}（孤立{" "}
                  {storage.orphan_attachments}）
                </small>
              </div>
              <div className="scrow-r mono txt-xs">
                {formatBytes(storage.db_bytes)} + WAL {formatBytes(storage.wal_bytes)}
              </div>
            </div>
            {storage.workspaces.map((ws) => (
              <div className="scrow" key={ws.workspace_id}>
                <div className="scrow-l">
                  <b>{ws.name}</b>
                  <small>
                    工作树 {ws.tracked_worktrees} 跟踪 / {ws.orphan_worktrees.length}{" "}
                    孤立 · 快照 {ws.total_checkpoints}（孤立{" "}
                    {ws.orphan_checkpoints.length}）
                  </small>
                </div>
                <div className="scrow-r mono txt-xs">
                  {formatBytes(ws.worktrees_bytes)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {cleanupResult && (
        <div className="scard scard-pad">
          <div className="set-p3-note">
            <b>{cleanupResult.dry_run ? "清理预览结果" : "清理执行结果"}</b>：
            快照 {cleanupResult.removed_checkpoints} 项，工作树{" "}
            {cleanupResult.removed_worktrees} 项，附件{" "}
            {cleanupResult.removed_attachments} 项，预计释放{" "}
            <span className="mono">
              {formatBytes(cleanupResult.reclaimed_bytes_estimate)}
            </span>
            {cleanupResult.warnings.length > 0 && (
              <div className="set-field-err" style={{ padding: "var(--space-2) 0 0" }}>
                {cleanupResult.warnings.join("；")}
              </div>
            )}
          </div>
        </div>
      )}

      {maintResult && (
        <div className="scard scard-pad">
          <div className="set-p3-note">
            <b>数据库维护</b>：完整性检查{" "}
            <span className="mono">{maintResult.integrity_message}</span> · 体积{" "}
            <span className="mono">
              {formatBytes(maintResult.db_bytes_before)} →{" "}
              {formatBytes(maintResult.db_bytes_after)}
            </span>
          </div>
        </div>
      )}
    </>
  );
}

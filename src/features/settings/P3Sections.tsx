import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useState } from "react";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type {
  CleanupResult,
  DatabaseMaintenanceResult,
  HostDiagnostics,
  StorageReport,
  UpdateCheckReport,
} from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { providerNames, type ViewProps } from "../context";
import { SetRow } from "./rows";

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
        <div className="scard-label spaced">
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
      <div className="scard-label spaced">诊断、资源与更新</div>
      <div className="scard">
        <SetRow
          title="诊断报告"
          description="复制一份去掉路径、账号与密钥的诊断信息，反馈问题时附上"
        >
          <TButton
            type="button"
            variant="ghost" size="compact"
            disabled={loading || busy}
            onClick={() => void loadAll()}
          >
            {loading ? <Loader kind="searching" size={12} /> : <Icon name="retry" size={12} />}
            <span>刷新</span>
          </TButton>
          <TButton
            type="button"
            variant="secondary" size="compact"
            disabled={busy}
            onClick={() => void handleExport()}
          >
            复制报告
          </TButton>
        </SetRow>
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
                  <b className="row-wrap">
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
          <div className="scard-label">存储占用与维护</div>
          <div className="scard">
            <SetRow
              title="清理孤立数据"
              description="删除不再被任何会话引用的快照、工作树与附件；先预览会列出数量，不会删除"
            >
              <TButton
                type="button"
                variant="ghost" size="compact"
                disabled={busy}
                onClick={() => void handleCleanup(true)}
              >
                预览
              </TButton>
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={busy}
                onClick={() => void handleCleanup(false)}
              >
                清理
              </TButton>
            </SetRow>
            <SetRow title="会话数据库" description="检查完整性并压缩数据库文件">
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={busy}
                onClick={() => void handleVacuum()}
              >
                检查并压缩
              </TButton>
            </SetRow>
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

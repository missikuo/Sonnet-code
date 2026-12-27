import { TButton } from "../../components/tahoeui/sonnet/controls";
import type { ReactNode } from "react";
import { Icon } from "../../components/visual";
import {
  dismissUpdateNotice,
  installUpdate,
  retryUpdate,
  setInstallWhenIdle,
  updateAndRestart,
  useUpdater,
} from "../../state/updater";
import "./updater.css";

export function progressPercent(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((downloaded / total) * 100));
}

/**
 * 侧栏底部的更新提示：只在有新版本（或下载 / 安装失败）时出现，一行文字 + 一个按钮，不打断工作。
 * busyCount：正在运行 / 待审批 / 排队的会话数；大于 0 时下载完不自动重启。
 */
export function UpdateNotice({
  busyCount,
  confirm,
}: {
  busyCount: number;
  confirm: (title: string, body: string, action: string, danger?: boolean) => Promise<boolean>;
}) {
  const state = useUpdater();
  const { phase, version, dismissedVersion, installWhenIdle } = state;
  const busy = () => busyCount > 0;
  const showError =
    phase === "error" && (state.failedStep === "download" || state.failedStep === "install");
  const visible =
    showError ||
    phase === "downloading" ||
    phase === "ready" ||
    phase === "installing" ||
    (phase === "available" && version !== dismissedVersion);
  if (!visible) return null;

  const pct = progressPercent(state.downloaded, state.total);
  const restartNow = async () => {
    if (
      busy() &&
      !(await confirm(
        "立即重启并更新？",
        `还有 ${busyCount} 个会话在运行或等待处理，重启会中断它们。`,
        "立即重启",
        true,
      ))
    )
      return;
    await installUpdate();
  };

  let text: string;
  let actions: ReactNode = null;
  if (showError) {
    text = `更新失败：${state.error ?? "未知错误"}`;
    actions = (
      <>
        <TButton type="button" variant="secondary" size="compact" onClick={() => void retryUpdate(busy)}>
          重试
        </TButton>
        <TButton
          type="button"
          variant="ghost" size="icon-compact" className="upd-x"
          aria-label="收起更新提示"
          data-tip="收起"
          onClick={() => {
            dismissUpdateNotice();
            useUpdater.setState({ phase: "available", error: null, failedStep: null });
          }}
        >
          <Icon name="x" size={12} />
        </TButton>
      </>
    );
  } else if (phase === "available") {
    text = `新版本 v${version}`;
    actions = (
      <>
        <TButton type="button" variant="primary" size="compact" onClick={() => void updateAndRestart(busy)}>
          更新并重启
        </TButton>
        <TButton
          type="button"
          variant="ghost" size="icon-compact" className="upd-x"
          aria-label="稍后再说"
          data-tip="稍后再说"
          onClick={dismissUpdateNotice}
        >
          <Icon name="x" size={12} />
        </TButton>
      </>
    );
  } else if (phase === "downloading") {
    text = pct === null ? `正在下载 v${version}…` : `正在下载 v${version} · ${pct}%`;
  } else if (phase === "installing") {
    text = `正在安装 v${version}…`;
  } else if (installWhenIdle && busyCount > 0) {
    text = `v${version} 已下载，任务结束后重启`;
    actions = (
      <TButton type="button" variant="ghost" size="compact" onClick={() => setInstallWhenIdle(false)}>
        取消
      </TButton>
    );
  } else if (busyCount > 0) {
    text = `v${version} 已下载 · ${busyCount} 个会话进行中`;
    actions = (
      <>
        <TButton type="button" variant="primary" size="compact" onClick={() => setInstallWhenIdle(true)}>
          任务结束后重启
        </TButton>
        <TButton type="button" variant="ghost" size="compact" onClick={() => void restartNow()}>
          立即重启
        </TButton>
      </>
    );
  } else {
    text = `v${version} 已下载`;
    actions = (
      <TButton type="button" variant="primary" size="compact" onClick={() => void installUpdate()}>
        重启以更新
      </TButton>
    );
  }

  return (
    <div
      className={`upd-note${showError ? " bad" : ""}`}
      role="status"
      aria-live="polite"
    >
      <div className="upd-row">
        <Icon name={showError ? "info" : "download"} size={13} className="upd-ic" />
        <span className="upd-t" data-tip={text}>
          {text}
        </span>
      </div>
      {phase === "downloading" && (
        <div
          className={`upd-bar${pct === null ? " indet" : ""}`}
          role="progressbar"
          aria-label="下载进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
        >
          <i style={{ width: pct === null ? undefined : `${pct}%` }} />
        </div>
      )}
      {actions && <div className="upd-acts">{actions}</div>}
    </div>
  );
}

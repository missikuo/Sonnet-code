import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useEffect } from "react";
import { BrandMark } from "../../components/visual";
import {
  checkForUpdate,
  installUpdate,
  loadCurrentVersion,
  retryUpdate,
  setInstallWhenIdle,
  updateAndRestart,
  updaterSupported,
  useUpdater,
} from "../../state/updater";
import { SetRow } from "../settings/rows";
import { progressPercent } from "./UpdateNotice";
import "./updater.css";

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/** 设置 → 关于：当前版本 + 「检查更新」（检查中 / 已是最新 / 有新版本 / 失败原因） */
export function AboutVersion({
  busyCount,
  confirm,
}: {
  busyCount: number;
  confirm: (title: string, body: string, action: string, danger?: boolean) => Promise<boolean>;
}) {
  const state = useUpdater();
  const supported = updaterSupported();
  const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  useEffect(() => {
    void loadCurrentVersion();
  }, []);
  const busy = () => busyCount > 0;
  const { phase, version, currentVersion } = state;
  const pct = progressPercent(state.downloaded, state.total);

  let status: { text: string; tone: "" | "ok" | "bad" | "new" } | null = null;
  if (!desktop) status = { text: "浏览器预览不检查更新", tone: "" };
  else if (!supported) status = { text: "开发构建不检查更新", tone: "" };
  else if (phase === "checking") status = { text: "检查中…", tone: "" };
  else if (phase === "latest")
    status = {
      text: state.checkedAt ? `已是最新 · ${formatTime(state.checkedAt)} 检查` : "已是最新",
      tone: "ok",
    };
  else if (phase === "available") status = { text: `有新版本 v${version}`, tone: "new" };
  else if (phase === "downloading")
    status = { text: pct === null ? "下载中…" : `下载中 ${pct}%`, tone: "new" };
  else if (phase === "ready")
    status = {
      text: state.installWhenIdle ? `v${version} 已下载，任务结束后重启` : `v${version} 已下载`,
      tone: "new",
    };
  else if (phase === "installing") status = { text: "正在安装…", tone: "new" };
  else if (phase === "error") status = { text: `失败：${state.error ?? "未知错误"}`, tone: "bad" };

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

  let action = null;
  if (supported) {
    if (phase === "available") {
      action = (
        <TButton type="button" variant="primary" size="compact" onClick={() => void updateAndRestart(busy)}>
          更新并重启
        </TButton>
      );
    } else if (phase === "ready" && busyCount > 0 && !state.installWhenIdle) {
      action = (
        <>
          <TButton type="button" variant="secondary" size="compact" onClick={() => setInstallWhenIdle(true)}>
            任务结束后重启
          </TButton>
          <TButton type="button" variant="ghost" size="compact" onClick={() => void restartNow()}>
            立即重启
          </TButton>
        </>
      );
    } else if (phase === "ready" && busyCount === 0) {
      action = (
        <TButton type="button" variant="primary" size="compact" onClick={() => void installUpdate()}>
          重启以更新
        </TButton>
      );
    } else if (phase === "error" && state.failedStep !== "check") {
      action = (
        <TButton type="button" variant="secondary" size="compact" onClick={() => void retryUpdate(busy)}>
          重试
        </TButton>
      );
    } else if (phase !== "ready") {
      action = (
        <TButton
          type="button"
          variant="secondary" size="compact"
          disabled={phase === "checking" || phase === "downloading" || phase === "installing"}
          onClick={() => void checkForUpdate()}
        >
          检查更新
        </TButton>
      );
    }
  }

  return (
    <div className="scard">
      <div className="scrow">
        <div className="scrow-l set-about-brand">
          <BrandMark size={32} label="Sonnet" />
          <div>
            <b>版本</b>
            <small>Sonnet 桌面工作台</small>
          </div>
        </div>
        <div className="scrow-r">
          <span className="skey">{currentVersion ? `v${currentVersion}` : "—"}</span>
        </div>
      </div>
      <SetRow
        title="应用更新"
        description={
          status ? (
            <span className={`set-upd-status${status.tone ? ` ${status.tone}` : ""}`}>
              {status.text}
            </span>
          ) : (
            "从 GitHub Release 获取新版本，下载后经签名校验再安装"
          )
        }
      >
        {action}
      </SetRow>
    </div>
  );
}

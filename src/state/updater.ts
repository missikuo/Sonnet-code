import { create } from "zustand";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

/**
 * 应用自动更新（tauri-plugin-updater，更新源为 GitHub Release 的 latest.json）。
 *
 * - 启动后静默检查一次（仅打包后的桌面端；浏览器预览与 `pnpm tauri dev` 跳过）；
 * - 有新版本时侧栏底部出现提示，点「更新并重启」先下载，再安装；
 * - 有会话在运行时不自动重启：下载完停在「已就绪」，由用户选「任务结束后重启」或确认立即重启。
 *   Windows 上安装会直接退出应用并以 passive 模式运行安装包，装完自动重新打开。
 */
export type UpdatePhase =
  | "idle"
  | "checking"
  | "latest"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export interface UpdaterState {
  phase: UpdatePhase;
  /** 当前运行的版本（桌面端从 Tauri 读取） */
  currentVersion: string | null;
  /** 更新源公布的新版本 */
  version: string | null;
  notes: string | null;
  /** 下载进度：已下载 / 总大小（字节，总大小未知时为 null） */
  downloaded: number;
  total: number | null;
  error: string | null;
  /** 失败发生在哪一步，决定「重试」做什么 */
  failedStep: "check" | "download" | "install" | null;
  /** 用户选了「任务结束后重启」：所有会话空闲后自动安装 */
  installWhenIdle: boolean;
  /** 侧栏提示被用户收起（只收起这一个版本） */
  dismissedVersion: string | null;
  checkedAt: number | null;
}

let pending: Update | null = null;

export const useUpdater = create<UpdaterState>(() => ({
  phase: "idle",
  currentVersion: null,
  version: null,
  notes: null,
  downloaded: 0,
  total: null,
  error: null,
  failedStep: null,
  installWhenIdle: false,
  dismissedVersion: null,
  checkedAt: null,
}));

const set = useUpdater.setState;
const get = useUpdater.getState;

/** 只有打包后的桌面端才检查更新：浏览器预览没有 Tauri，dev 构建没有更新包可比 */
export const updaterSupported = (): boolean => isTauri() && !import.meta.env.DEV;

function describeError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/signature/i.test(text)) return "更新包签名校验失败";
  if (/404|not\s*found/i.test(text)) return "还没有可用的发布版本";
  if (/timed?\s*out|timeout/i.test(text)) return "连接更新服务器超时";
  if (/network|dns|connect|request/i.test(text)) return `网络错误：${text}`;
  return text || "未知错误";
}

export async function loadCurrentVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  const known = get().currentVersion;
  if (known) return known;
  try {
    const version = await getVersion();
    set({ currentVersion: version });
    return version;
  } catch {
    return null;
  }
}

/** 检查更新。silent：启动时的静默检查，失败不改变界面状态 */
export async function checkForUpdate({ silent = false } = {}): Promise<void> {
  if (!updaterSupported()) return;
  const { phase } = get();
  if (phase === "checking" || phase === "downloading" || phase === "installing") return;
  // 已经下载好的更新不再重复检查
  if (phase === "ready" && pending) return;
  void loadCurrentVersion();
  if (!silent) set({ phase: "checking", error: null, failedStep: null });
  try {
    const update = await check();
    if (pending && pending !== update) void pending.close().catch(() => undefined);
    pending = update;
    if (update) {
      set({
        phase: "available",
        version: update.version,
        currentVersion: update.currentVersion,
        notes: update.body ?? null,
        downloaded: 0,
        total: null,
        error: null,
        failedStep: null,
        checkedAt: Date.now(),
      });
    } else {
      set({ phase: "latest", version: null, notes: null, error: null, failedStep: null, checkedAt: Date.now() });
    }
  } catch (err) {
    if (silent) {
      if (get().phase === "checking") set({ phase: "idle" });
      return;
    }
    set({ phase: "error", error: describeError(err), failedStep: "check", checkedAt: Date.now() });
  }
}

/** 下载更新包（不安装）。返回是否下载成功 */
export async function downloadUpdate(): Promise<boolean> {
  const update = pending;
  if (!update) return false;
  const { phase } = get();
  if (phase === "ready") return true;
  if (phase === "downloading" || phase === "installing") return false;
  set({ phase: "downloading", downloaded: 0, total: null, error: null, failedStep: null });
  try {
    await update.download((event) => {
      if (event.event === "Started") {
        set({ total: event.data.contentLength ?? null, downloaded: 0 });
      } else if (event.event === "Progress") {
        set((s) => ({ downloaded: s.downloaded + event.data.chunkLength }));
      }
    });
    set({ phase: "ready" });
    return true;
  } catch (err) {
    set({ phase: "error", error: describeError(err), failedStep: "download" });
    return false;
  }
}

/** 安装已下载的更新并重启。Windows 上安装包接管后应用会直接退出 */
export async function installUpdate(): Promise<void> {
  const update = pending;
  if (!update || get().phase !== "ready") return;
  set({ phase: "installing", installWhenIdle: false });
  try {
    await update.install();
    await relaunch();
  } catch (err) {
    set({ phase: "error", error: describeError(err), failedStep: "install" });
  }
}

/** 侧栏按钮「更新并重启」：先下载；没有会话在运行就直接安装，否则停在「已就绪」等用户决定 */
export async function updateAndRestart(busy: () => boolean): Promise<void> {
  const ok = await downloadUpdate();
  if (!ok) return;
  if (!busy()) await installUpdate();
}

/** 重试失败的那一步 */
export async function retryUpdate(busy: () => boolean): Promise<void> {
  const step = get().failedStep;
  if (step === "check" || !pending) {
    await checkForUpdate();
    return;
  }
  if (step === "install") {
    set({ phase: "ready", error: null, failedStep: null });
    if (!busy()) await installUpdate();
    return;
  }
  set({ phase: "available", error: null, failedStep: null });
  await updateAndRestart(busy);
}

export const setInstallWhenIdle = (value: boolean) => set({ installWhenIdle: value });
export const dismissUpdateNotice = () => set((s) => ({ dismissedVersion: s.version }));

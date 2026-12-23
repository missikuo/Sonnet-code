// 「ASCII 草地」动态背景开关，仅保存在本机（localStorage），默认开启。
import { useEffect, useState } from "react";

const STORAGE_KEY = "sonnet:ascii-background";
const CHANGE_EVENT = "sonnet:ascii-background-change";

export function readAsciiBackground(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function writeAsciiBackground(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota or restricted context errors.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: enabled }));
  }
}

export function useAsciiBackground(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(readAsciiBackground);

  useEffect(() => {
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      setEnabled(typeof detail === "boolean" ? detail : readAsciiBackground());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setEnabled(readAsciiBackground());
      }
    };
    window.addEventListener(CHANGE_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const update = (next: boolean) => {
    setEnabled(next);
    writeAsciiBackground(next);
  };

  return [enabled, update];
}

/* ───────── 背景内容：ASCII 草地 / 插画 ─────────
 * 上面的开关管「要不要背景」，这里管「背景放什么」。
 * 选了「插画」但还没导入图片（或插画总开关关着）时，App 会退回显示 ASCII 草地，不会变成空白。 */
export type BackgroundKind = "ascii" | "illustration";

const KIND_KEY = "sonnet:background-kind";
const KIND_EVENT = "sonnet:background-kind-change";

export function readBackgroundKind(): BackgroundKind {
  try {
    return localStorage.getItem(KIND_KEY) === "illustration"
      ? "illustration"
      : "ascii";
  } catch {
    return "ascii";
  }
}

export function useBackgroundKind(): [
  BackgroundKind,
  (next: BackgroundKind) => void,
] {
  const [kind, setKind] = useState<BackgroundKind>(readBackgroundKind);

  useEffect(() => {
    const sync = () => setKind(readBackgroundKind());
    const onStorage = (event: StorageEvent) => {
      if (event.key === KIND_KEY) sync();
    };
    window.addEventListener(KIND_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(KIND_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const update = (next: BackgroundKind) => {
    setKind(next);
    try {
      localStorage.setItem(KIND_KEY, next);
    } catch {
      // Ignore storage quota or restricted context errors.
    }
    window.dispatchEvent(new CustomEvent(KIND_EVENT));
  };

  return [kind, update];
}

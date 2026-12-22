// 「ASCII 草地」动态背景开关，仅保存在本机（localStorage），默认关闭。
import { useEffect, useState } from "react";

const STORAGE_KEY = "sonnet:ascii-background";
const CHANGE_EVENT = "sonnet:ascii-background-change";

export function readAsciiBackground(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return false;
    return raw !== "0" && raw !== "false";
  } catch {
    return false;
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

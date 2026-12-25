// 「ASCII 草地」动态背景开关，仅保存在本机（localStorage），默认开启。
import { useSyncExternalStore } from "react";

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

let asciiCached: boolean | null = null;
const asciiListeners = new Set<() => void>();
let asciiBound = false;

function getAsciiSnapshot(): boolean {
  if (asciiCached === null) asciiCached = readAsciiBackground();
  return asciiCached;
}

function setAsciiSnapshot(next: boolean): void {
  if (asciiCached === next) return;
  asciiCached = next;
  for (const listener of asciiListeners) listener();
}

function bindAsciiEvents(): void {
  if (asciiBound || typeof window === "undefined") return;
  asciiBound = true;
  window.addEventListener(CHANGE_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<boolean>).detail;
    setAsciiSnapshot(typeof detail === "boolean" ? detail : readAsciiBackground());
  });
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) setAsciiSnapshot(readAsciiBackground());
  });
}

function subscribeAscii(listener: () => void): () => void {
  bindAsciiEvents();
  asciiListeners.add(listener);
  return () => asciiListeners.delete(listener);
}

export function writeAsciiBackground(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota or restricted context errors.
  }
  setAsciiSnapshot(enabled);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: enabled }));
  }
}

export function useAsciiBackground(): [boolean, (next: boolean) => void] {
  const enabled = useSyncExternalStore(subscribeAscii, getAsciiSnapshot, () => true);
  return [enabled, writeAsciiBackground];
}

/* ───────── 背景内容：ASCII 草地 / 插画 ─────────
 * 上面的开关管「要不要背景」，这里管「背景放什么」。
 * 选了「插画」后立即停用 ASCII 草地，不再静默回退到视频背景。 */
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

let kindCached: BackgroundKind | null = null;
const kindListeners = new Set<() => void>();
let kindBound = false;

function getKindSnapshot(): BackgroundKind {
  if (kindCached === null) kindCached = readBackgroundKind();
  return kindCached;
}

function setKindSnapshot(next: BackgroundKind): void {
  if (kindCached === next) return;
  kindCached = next;
  for (const listener of kindListeners) listener();
}

function bindKindEvents(): void {
  if (kindBound || typeof window === "undefined") return;
  kindBound = true;
  window.addEventListener(KIND_EVENT, () => setKindSnapshot(readBackgroundKind()));
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === KIND_KEY) setKindSnapshot(readBackgroundKind());
  });
}

function subscribeKind(listener: () => void): () => void {
  bindKindEvents();
  kindListeners.add(listener);
  return () => kindListeners.delete(listener);
}

export function writeBackgroundKind(next: BackgroundKind): void {
  try {
    localStorage.setItem(KIND_KEY, next);
  } catch {
    // Ignore storage quota or restricted context errors.
  }
  setKindSnapshot(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(KIND_EVENT));
  }
}

export function useBackgroundKind(): [
  BackgroundKind,
  (next: BackgroundKind) => void,
] {
  const kind = useSyncExternalStore<BackgroundKind>(
    subscribeKind,
    getKindSnapshot,
    () => "ascii",
  );
  return [kind, writeBackgroundKind];
}

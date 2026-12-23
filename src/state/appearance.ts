// 外观偏好：配色、玻璃外壳、对话字体/字号/宽度、视觉效果。
// 后端 Preferences 没有这些字段（不改 Rust），所以只保存在本机 localStorage，
// 并以 data-* 属性写到 <html> 上，由 tokens.css 读取。index.html 里有一段同步脚本做首帧预设，避免闪烁。
import { useEffect, useState } from "react";

export type Palette = "forest" | "parchment";
export type ChatFont = "sans" | "serif";
export type ChatSize = "sm" | "md" | "lg";
export type ChatWidth = "default" | "wide";

export interface Appearance {
  palette: Palette;
  glass: boolean;
  chatFont: ChatFont;
  chatSize: ChatSize;
  chatWidth: ChatWidth;
  /** 关闭后停掉装饰性动效（与「减少动效」合并为 .nomotion） */
  visualEffects: boolean;
}

export const APPEARANCE_STORAGE_KEY = "sonnet:appearance";
const CHANGE_EVENT = "sonnet:appearance-change";

export const defaultAppearance: Appearance = {
  palette: "forest",
  // 默认开：保持原先「侧栏透出 ASCII 背景」的观感
  glass: true,
  chatFont: "sans",
  chatSize: "md",
  chatWidth: "default",
  visualEffects: true,
};

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function readAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return { ...defaultAppearance };
    const data = JSON.parse(raw) as Partial<Record<keyof Appearance, unknown>>;
    return {
      palette: pick(data.palette, ["forest", "parchment"] as const, defaultAppearance.palette),
      glass: typeof data.glass === "boolean" ? data.glass : defaultAppearance.glass,
      chatFont: pick(data.chatFont, ["sans", "serif"] as const, defaultAppearance.chatFont),
      chatSize: pick(data.chatSize, ["sm", "md", "lg"] as const, defaultAppearance.chatSize),
      chatWidth: pick(data.chatWidth, ["default", "wide"] as const, defaultAppearance.chatWidth),
      visualEffects:
        typeof data.visualEffects === "boolean"
          ? data.visualEffects
          : defaultAppearance.visualEffects,
    };
  } catch {
    return { ...defaultAppearance };
  }
}

export function writeAppearance(next: Appearance): void {
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
  }
}

/** 把外观写到根元素的 data-* 属性上（tokens.css 据此切换变量）。 */
export function applyAppearance(root: HTMLElement, appearance: Appearance): void {
  root.dataset.palette = appearance.palette;
  root.dataset.glass = appearance.glass ? "on" : "off";
  root.dataset.chatFont = appearance.chatFont;
  root.dataset.chatSize = appearance.chatSize;
  root.dataset.chatWidth = appearance.chatWidth;
  root.dataset.visualEffects = appearance.visualEffects ? "on" : "off";
}

export function useAppearance(): [Appearance, (patch: Partial<Appearance>) => void] {
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);

  useEffect(() => {
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<Appearance>).detail;
      setAppearance(detail ?? readAppearance());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === APPEARANCE_STORAGE_KEY) setAppearance(readAppearance());
    };
    window.addEventListener(CHANGE_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const update = (patch: Partial<Appearance>) => {
    const next = { ...readAppearance(), ...patch };
    setAppearance(next);
    writeAppearance(next);
  };

  return [appearance, update];
}

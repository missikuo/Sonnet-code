// 「导入插画」：用户自己导入的插画，只存在这台电脑的浏览器数据库（IndexedDB）里。
//
// 为什么不打包进应用：这些画通常是别人授权「仅个人使用」的作品，而仓库是公开的，
// 所以图片绝不能进仓库、也不能进安装包。应用只提供「导入」入口，图片由用户自己放进来。
//
// 这个模块负责四件事：
// 1. 导入：把图片缩到长边最多 1600px，转成 webp（质量约 0.82），再生成一张小缩略图，按平均亮度猜明暗，一起存进 IndexedDB；
// 2. 读取：启动后只在需要时（开关打开、或打开了设置）才去读数据库；
// 3. 图片地址：每张图的 object URL 只创建一次、反复复用，删除图片时立刻回收，避免内存泄漏；
// 4. 选图：每张图有一个「用途」（侧栏 / 背景 / 装裱）和一个「明暗」（浅色 / 深色）。
//    三个位置各自只在「用途相同、明暗和当前主题一致」的那一组里按日期每天轮换一张
//    （同一天里不管刷新多少次都是同一张），可选「打乱顺序」。
//    深色主题下某个用途还没有深色图时，退回用浅色图并整体压暗（不再反相）；浅色主题从不用深色图。
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

/* ───────────────────────── 设置（localStorage） ───────────────────────── */

export interface IllustrationSettings {
  /** 总开关：关掉后所有位置都不显示插画 */
  enabled: boolean;
  /** 打乱轮换顺序（仍然是每天一张，只是不按导入顺序） */
  shuffle: boolean;
  /** 侧栏底部的插画 */
  sidebar: boolean;
  /** 新任务页旁边的装裱插画 */
  home: boolean;
  /** 空状态与空白详情页的小型插画 */
  empty: boolean;
}

const SETTINGS_KEY = "sonnet:illustrations";
const SETTINGS_EVENT = "sonnet:illustrations-change";

export const defaultIllustrationSettings: IllustrationSettings = {
  enabled: true,
  shuffle: false,
  sidebar: true,
  home: true,
  empty: true,
};

export function readIllustrationSettings(): IllustrationSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...defaultIllustrationSettings };
    const data = JSON.parse(raw) as Partial<
      Record<keyof IllustrationSettings, unknown>
    >;
    const bool = (key: keyof IllustrationSettings) =>
      typeof data[key] === "boolean"
        ? (data[key] as boolean)
        : defaultIllustrationSettings[key];
    return {
      enabled: bool("enabled"),
      shuffle: bool("shuffle"),
      sidebar: bool("sidebar"),
      home: bool("home"),
      empty: bool("empty"),
    };
  } catch {
    return { ...defaultIllustrationSettings };
  }
}

function writeIllustrationSettings(next: IllustrationSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // 存储满了或受限时忽略，本次会话内仍然生效。
  }
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: next }));
}

let settingsCached: IllustrationSettings | null = null;
const settingsListeners = new Set<() => void>();
let settingsBound = false;

function getSettingsSnapshot(): IllustrationSettings {
  if (settingsCached === null) settingsCached = readIllustrationSettings();
  return settingsCached;
}

function setSettingsSnapshot(next: IllustrationSettings): void {
  settingsCached = next;
  for (const listener of settingsListeners) listener();
}

function bindSettingsEvents(): void {
  if (settingsBound || typeof window === "undefined") return;
  settingsBound = true;
  window.addEventListener(SETTINGS_EVENT, (event: Event) => {
    setSettingsSnapshot(
      (event as CustomEvent<IllustrationSettings>).detail ??
        readIllustrationSettings(),
    );
  });
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === SETTINGS_KEY) {
      setSettingsSnapshot(readIllustrationSettings());
    }
  });
}

function subscribeSettings(listener: () => void): () => void {
  bindSettingsEvents();
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
}

function updateIllustrationSettings(patch: Partial<IllustrationSettings>): void {
  const next = { ...getSettingsSnapshot(), ...patch };
  setSettingsSnapshot(next);
  writeIllustrationSettings(next);
}

export function useIllustrationSettings(): [
  IllustrationSettings,
  (patch: Partial<IllustrationSettings>) => void,
] {
  const settings = useSyncExternalStore(
    subscribeSettings,
    getSettingsSnapshot,
    () => defaultIllustrationSettings,
  );
  return [settings, updateIllustrationSettings];
}

/* ───────────────────────── 数据库（IndexedDB） ───────────────────────── */

/** 一张图用在哪个位置：侧栏底部、正文背景、新任务页的装裱画。每张图只属于一个位置。 */
export type IllustrationRole = "sidebar" | "background" | "print";

export const ILLUSTRATION_ROLES: readonly {
  value: IllustrationRole;
  label: string;
}[] = [
  { value: "sidebar", label: "侧栏" },
  { value: "background", label: "背景" },
  { value: "print", label: "装裱" },
];

/** 新导入的图、以及旧版本（还没有用途字段）存下来的图，默认都当作背景。 */
export const DEFAULT_ROLE: IllustrationRole = "background";

function asRole(value: unknown): IllustrationRole {
  return value === "sidebar" || value === "background" || value === "print"
    ? value
    : DEFAULT_ROLE;
}

/** 一张图是给浅色主题还是深色主题用的：浅色 = 米白画纸，深色 = 夜景（深青色画纸）。 */
export type IllustrationTone = "light" | "dark";

export const ILLUSTRATION_TONES: readonly {
  value: IllustrationTone;
  label: string;
}[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

function asTone(value: unknown): IllustrationTone {
  return value === "dark" ? "dark" : "light";
}

/**
 * 导入时按平均亮度猜明暗：平均亮度（0–255）低于这个值的当作深色图。
 * 米白画纸的图平均亮度在 160 以上，夜景图在 50 以下，取中间偏下的值留足余量。
 */
export const DARK_LUMA_THRESHOLD = 100;

export interface IllustrationMeta {
  id: string;
  name: string;
  addedAt: number;
  width: number;
  height: number;
  role: IllustrationRole;
  tone: IllustrationTone;
  isDefault?: boolean;
  plateIndex?: string;
}

export const DEFAULT_BACKGROUND_ART: Record<
  IllustrationTone,
  { meta: IllustrationMeta; url: string }
> = {
  light: {
    meta: {
      id: "default-background-light",
      name: "层林白枝",
      addedAt: 0,
      width: 1600,
      height: 900,
      role: "background",
      tone: "light",
      isDefault: true,
    },
    url: "/backgrounds/default-illus-light.webp",
  },
  dark: {
    meta: {
      id: "default-background-dark",
      name: "夜林星线",
      addedAt: 0,
      width: 1600,
      height: 900,
      role: "background",
      tone: "dark",
      isDefault: true,
    },
    url: "/backgrounds/default-illus-dark.webp",
  },
};

export const DEFAULT_SIDEBAR_ART: Record<
  IllustrationTone,
  { meta: IllustrationMeta; url: string }
> = {
  light: {
    meta: {
      id: "default-sidebar-light",
      name: "幽枝朱蕾",
      addedAt: 0,
      width: 864,
      height: 1152,
      role: "sidebar",
      tone: "light",
      isDefault: true,
    },
    url: "/backgrounds/default-illus-sidebar-light.webp",
  },
  dark: {
    meta: {
      id: "default-sidebar-dark",
      name: "幽枝朱蕾",
      addedAt: 0,
      width: 864,
      height: 1152,
      role: "sidebar",
      tone: "dark",
      isDefault: true,
    },
    url: "/backgrounds/default-illus-sidebar-dark.webp",
  },
};

export const DEFAULT_PRINT_PLATES: readonly {
  meta: IllustrationMeta;
  lightUrl: string;
  darkUrl: string;
}[] = [
  {
    meta: {
      id: "default-plate-1",
      name: "绿波与奔马",
      plateIndex: "I",
      addedAt: 0,
      width: 746,
      height: 1105,
      role: "print",
      tone: "light",
      isDefault: true,
    },
    lightUrl: "/backgrounds/default-plate-1-light.webp",
    darkUrl: "/backgrounds/default-plate-1-dark.webp",
  },
  {
    meta: {
      id: "default-plate-2",
      name: "沙洲与苇草",
      plateIndex: "II",
      addedAt: 1,
      width: 760,
      height: 1130,
      role: "print",
      tone: "light",
      isDefault: true,
    },
    lightUrl: "/backgrounds/default-plate-2-light.webp",
    darkUrl: "/backgrounds/default-plate-2-dark.webp",
  },
  {
    meta: {
      id: "default-plate-3",
      name: "月夜繁枝",
      plateIndex: "III",
      addedAt: 2,
      width: 760,
      height: 1211,
      role: "print",
      tone: "light",
      isDefault: true,
    },
    lightUrl: "/backgrounds/default-plate-3-light.webp",
    darkUrl: "/backgrounds/default-plate-3-dark.webp",
  },
  {
    meta: {
      id: "default-plate-4",
      name: "红日落瓣",
      plateIndex: "IV",
      addedAt: 3,
      width: 760,
      height: 1211,
      role: "print",
      tone: "light",
      isDefault: true,
    },
    lightUrl: "/backgrounds/default-plate-4-light.webp",
    darkUrl: "/backgrounds/default-plate-4-dark.webp",
  },
];

export type EmptyArtSlot = "inbox" | "board" | "notes" | "auto" | "review";

const EMPTY_SLOT_PLATE: Record<EmptyArtSlot, number> = {
  board: 0, // 绿波与奔马
  inbox: 1, // 沙洲与苇草
  notes: 2, // 月夜繁枝
  auto: 3, // 红日落瓣
  review: 2, // 月夜繁枝
};

interface IllustrationRecord extends IllustrationMeta {
  full: Blob;
  thumb: Blob;
}

const DB_NAME = "sonnet-illustrations";
// 版本 2：每条记录加了 role（用途）。升级时把旧记录补成「背景」。
// 版本 3：每条记录加了 tone（明暗）。升级时把旧记录补成「浅色」（之前导入的都是米白画纸）。
const DB_VERSION = 3;
const STORE = "images";

/** 导入时的尺寸与压缩参数：长边 1600 足够铺满侧栏和新任务页，又能把每张图控制在几百 KB。 */
export const IMPORT_LIMITS = {
  maxEdge: 1600,
  quality: 0.82,
  thumbEdge: 320,
  thumbQuality: 0.8,
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
          return;
        }
        // 从旧版本升级：在同一个升级事务里给每条旧记录补上缺的字段
        // （版本 1 → 补用途「背景」；版本 1 / 2 → 补明暗「浅色」）
        if (event.oldVersion < 3 && request.transaction) {
          const cursorRequest = request.transaction
            .objectStore(STORE)
            .openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const record = cursor.value as Partial<IllustrationRecord>;
            if (!record.role || !record.tone)
              cursor.update({
                ...record,
                role: record.role ?? DEFAULT_ROLE,
                tone: record.tone ?? "light",
              });
            cursor.continue();
          };
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    // 打开失败时允许下次重试
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error ?? request.error);
        tx.onabort = () => reject(tx.error ?? request.error);
      }),
  );
}

/* ───────────────────────── 内存里的列表 + 订阅 ───────────────────────── */

// 列表只放元数据；Blob 本身单独放一张表。IndexedDB 读出来的 Blob 只是引用，不会一次性把图片读进内存。
let items: readonly IllustrationMeta[] = [];
let loadState: "idle" | "loading" | "ready" | "error" = "idle";
const blobs = new Map<string, { full: Blob; thumb: Blob }>();
/** object URL 缓存：键为 `id:full` / `id:thumb`，同一张图只创建一次 */
const urls = new Map<string, string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setItems(next: IllustrationMeta[]) {
  // 按导入时间排序；时间相同时按 id 兜底，保证顺序稳定——浅色 / 深色两组靠这个顺序一一配对
  items = [...next].sort(
    (a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  emit();
}

/** 第一次需要时才读数据库；之后的调用直接复用。 */
export function loadIllustrations(): void {
  if (loadState === "loading" || loadState === "ready") return;
  if (typeof indexedDB === "undefined") {
    loadState = "error";
    return;
  }
  loadState = "loading";
  run<IllustrationRecord[]>("readonly", (store) => store.getAll()).then(
    (records) => {
      for (const record of records)
        blobs.set(record.id, { full: record.full, thumb: record.thumb });
      loadState = "ready";
      setItems(records.map(toMeta));
    },
    () => {
      loadState = "error";
      emit();
    },
  );
}

function toMeta(record: IllustrationRecord): IllustrationMeta {
  return {
    id: record.id,
    name: record.name,
    addedAt: record.addedAt,
    width: record.width,
    height: record.height,
    // 升级迁移之外再兜一次底：读到没有用途的记录也按「背景」处理
    role: asRole(record.role),
    // 同上：没有明暗的记录按「浅色」处理
    tone: asTone(record.tone),
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getItems = () => items;
const getLoaded = () => loadState === "ready" || loadState === "error";

/** 已导入的插画（按导入顺序）。active 为 false 时不触发读库，返回空列表的快照。 */
export function useIllustrations(active = true): {
  items: readonly IllustrationMeta[];
  loaded: boolean;
} {
  useEffect(() => {
    if (active) loadIllustrations();
  }, [active]);
  const list = useSyncExternalStore(subscribe, getItems, getItems);
  const loaded = useSyncExternalStore(subscribe, getLoaded, getLoaded);
  return { items: active ? list : EMPTY, loaded };
}
const EMPTY: readonly IllustrationMeta[] = [];

/** 取图片地址（object URL）。只创建一次，删除图片时统一回收。 */
export function illustrationUrl(
  id: string,
  kind: "full" | "thumb",
): string | null {
  const key = `${id}:${kind}`;
  const cached = urls.get(key);
  if (cached) return cached;
  const entry = blobs.get(id);
  if (!entry) return null;
  const url = URL.createObjectURL(entry[kind]);
  urls.set(key, url);
  return url;
}

function revoke(id: string) {
  for (const kind of ["full", "thumb"] as const) {
    const key = `${id}:${kind}`;
    const url = urls.get(key);
    if (url) URL.revokeObjectURL(url);
    urls.delete(key);
  }
}

/* ───────────────────────── 导入与删除 ───────────────────────── */

/** 把一张图缩到长边不超过 maxEdge，编码成 webp（不支持 webp 编码时退回 jpeg）。 */
async function encode(
  bitmap: ImageBitmap,
  maxEdge: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  const toBlob = (type: string) =>
    new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, quality),
    );
  let blob = await toBlob("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg");
  if (!blob) throw new Error("图片编码失败");
  // 释放画布占用的显存
  canvas.width = 0;
  canvas.height = 0;
  return { blob, width, height };
}

/** 图片的平均亮度（0–255，按 Rec. 709 加权）：缩到 32×32 再取平均，足够区分米白纸和夜景。 */
function averageLuma(bitmap: ImageBitmap): number {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 255;
  ctx.drawImage(bitmap, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4)
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  canvas.width = 0;
  canvas.height = 0;
  return sum / (data.length / 4);
}

/** 按平均亮度猜一张图是浅色还是深色。读不出像素时当作浅色。 */
export function guessTone(bitmap: ImageBitmap): IllustrationTone {
  try {
    return averageLuma(bitmap) < DARK_LUMA_THRESHOLD ? "dark" : "light";
  } catch {
    return "light";
  }
}

/**
 * 导入一批图片。明暗按平均亮度自动猜（暗图 → 深色），之后可以在设置里改。逐张处理（不并发），避免一次解码 8 张大图把内存顶上去。
 * 返回成功和失败的数量；失败的通常是不支持的格式或损坏的文件。
 */
export async function importIllustrations(
  files: Iterable<File>,
): Promise<{ added: number; failed: number }> {
  let added = 0;
  let failed = 0;
  const base = Date.now();
  const fresh: IllustrationMeta[] = [];
  for (const file of files) {
    if (!file.type.startsWith("image/")) {
      failed += 1;
      continue;
    }
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const full = await encode(
          bitmap,
          IMPORT_LIMITS.maxEdge,
          IMPORT_LIMITS.quality,
        );
        const thumb = await encode(
          bitmap,
          IMPORT_LIMITS.thumbEdge,
          IMPORT_LIMITS.thumbQuality,
        );
        const record: IllustrationRecord = {
          id: crypto.randomUUID(),
          name: file.name,
          addedAt: base + added,
          width: full.width,
          height: full.height,
          role: DEFAULT_ROLE,
          tone: guessTone(bitmap),
          full: full.blob,
          thumb: thumb.blob,
        };
        await run("readwrite", (store) => store.put(record));
        blobs.set(record.id, { full: record.full, thumb: record.thumb });
        fresh.push(toMeta(record));
        added += 1;
      } finally {
        bitmap.close();
      }
    } catch {
      failed += 1;
    }
  }
  if (fresh.length) {
    if (loadState !== "ready") loadState = "ready";
    setItems([
      ...items.filter((item) => !fresh.some((f) => f.id === item.id)),
      ...fresh,
    ]);
  }
  return { added, failed };
}

export async function deleteIllustration(id: string): Promise<void> {
  await run("readwrite", (store) => store.delete(id));
  blobs.delete(id);
  revoke(id);
  setItems(items.filter((item) => item.id !== id));
}

/** 改一张图的用途。只改元数据，图片本身不动。 */
export async function setIllustrationRole(
  id: string,
  role: IllustrationRole,
): Promise<void> {
  const current = items.find((item) => item.id === id);
  if (!current || current.role === role) return;
  const entry = blobs.get(id);
  if (!entry) return;
  const record: IllustrationRecord = { ...current, role, ...entry };
  await run("readwrite", (store) => store.put(record));
  setItems(items.map((item) => (item.id === id ? { ...item, role } : item)));
}

/** 改一张图的明暗（浅色 / 深色）。只改元数据，图片本身不动。 */
export async function setIllustrationTone(
  id: string,
  tone: IllustrationTone,
): Promise<void> {
  const current = items.find((item) => item.id === id);
  if (!current || current.tone === tone) return;
  const entry = blobs.get(id);
  if (!entry) return;
  const record: IllustrationRecord = { ...current, tone, ...entry };
  await run("readwrite", (store) => store.put(record));
  setItems(items.map((item) => (item.id === id ? { ...item, tone } : item)));
}

/* ───────────────────────── 当前主题 ───────────────────────── */

// 应用把实际生效的主题写在 <html data-theme="light|dark">（跟随系统时也是解析后的值）。
function readTheme(): IllustrationTone {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

/** 当前实际生效的明暗主题（data-theme 变化时更新）。 */
export function useThemeTone(): IllustrationTone {
  return useSyncExternalStore(subscribeTheme, readTheme, () => "light");
}

/* ───────────────────────── 每日轮换 ───────────────────────── */

/** 本地日期的「第几天」（从 1970-01-01 起），按本地时区算，过了零点就换下一天。 */
export function localDayNumber(date = new Date()): number {
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
}

/** 当前日期；窗口重新获得焦点或回到前台时检查一次是否跨天（不常驻计时器）。 */
export function useToday(): number {
  const [day, setDay] = useState(localDayNumber);
  useEffect(() => {
    const sync = () => setDay(localDayNumber());
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return day;
}

/** 简单的可复现伪随机数（mulberry32）：同一个种子永远得到同一串数。 */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 今天该显示第几张。
 * - 默认：按导入顺序，一天一张，轮完一圈再从头开始；
 * - 打乱：每一圈（n 天）用一个固定种子洗一次牌，所以同一天结果不变，一圈内也不会重复。
 */
export function pickIndex(
  count: number,
  day: number,
  shuffle: boolean,
  salt = 0,
): number {
  if (count <= 0) return -1;
  const position = ((day % count) + count) % count;
  if (!shuffle) return position;
  const cycle = Math.floor(day / count);
  const order = Array.from({ length: count }, (_, i) => i);
  const random = seeded(cycle * 2654435761 + salt * 40503);
  for (let i = count - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order[position];
}

/** 某个用途、某种明暗的图（按导入顺序）。 */
export function illustrationsFor(
  list: readonly IllustrationMeta[],
  role: IllustrationRole,
  tone: IllustrationTone,
): IllustrationMeta[] {
  return list.filter((item) => item.role === role && item.tone === tone);
}

/** 打乱时每个用途用不同的种子，三个位置不会「同步」换图；种子与明暗无关，浅色 / 深色两组洗出同样的顺序。 */
function roleSalt(role: IllustrationRole): number {
  return ILLUSTRATION_ROLES.findIndex((r) => r.value === role) + 1;
}

/**
 * 某个用途在当前主题下今天该显示的那张。
 * - 先在「同用途 + 同明暗」的图里选；
 * - 深色主题下这一组没有图时，退回浅色图，并标记 dimmed（由 CSS 整体压暗，不反相）；
 * - 浅色主题从不用深色图。都没有时返回 null。
 * - 浅色、深色两组用同一个「今天第几张」（同样的日期、同样的种子），所以两组按相同顺序导入、
 *   张数相同时，切换主题就换成同一幅画的另一版本。
 */
export function pickToday(
  list: readonly IllustrationMeta[],
  role: IllustrationRole,
  theme: IllustrationTone,
  day: number,
  shuffle: boolean,
): { meta: IllustrationMeta; dimmed: boolean } | null {
  let set = illustrationsFor(list, role, theme);
  let dimmed = false;
  if (set.length === 0 && theme === "dark") {
    set = illustrationsFor(list, role, "light");
    dimmed = true;
  }
  const index = pickIndex(set.length, day, shuffle, roleSalt(role));
  return index >= 0 ? { meta: set[index], dimmed } : null;
}

export type BackgroundIllustrationStatus =
  | "ready"
  | "default"
  | "disabled";

/** 诊断「背景内容 = 插画」当前展示用户导入图、内置默认图，还是已关闭总开关。 */
export function useBackgroundIllustrationStatus(): BackgroundIllustrationStatus {
  const [settings] = useIllustrationSettings();
  const { items: list } = useIllustrations(settings.enabled);
  const theme = useThemeTone();
  return useMemo(() => {
    if (!settings.enabled) return "disabled";
    const bgItems = list.filter((item) => item.role === "background");
    if (bgItems.some((item) => item.tone === theme)) return "ready";
    if (theme === "dark" && bgItems.some((item) => item.tone === "light")) {
      return "ready";
    }
    return "default";
  }, [list, settings.enabled, theme]);
}

/**
 * 某个位置今天的插画（已考虑总开关）。
 * 用户导入的图片永远优先；某个用途还没有匹配的用户图时，自动使用内置默认纸感插画。
 */
export function useTodayIllustration(
  role: IllustrationRole,
  offset = 0,
): {
  meta: IllustrationMeta;
  url: string;
  /** 深色主题下没有深色图、借用浅色图时为 true：调用方据此整体压暗 */
  dimmed: boolean;
  /** 当前池子里共有几张可选（用来决定是否显示「换一幅」按钮） */
  poolSize: number;
} | null {
  const [settings] = useIllustrationSettings();
  const { items: list } = useIllustrations(settings.enabled);
  const day = useToday();
  const theme = useThemeTone();
  return useMemo(() => {
    if (!settings.enabled) return null;
    const effectiveDay = day + offset;
    let userSet = illustrationsFor(list, role, theme);
    let userDimmed = false;
    if (userSet.length === 0 && theme === "dark") {
      userSet = illustrationsFor(list, role, "light");
      userDimmed = true;
    }
    if (userSet.length > 0) {
      const idx = pickIndex(
        userSet.length,
        effectiveDay,
        settings.shuffle,
        roleSalt(role),
      );
      const meta = idx >= 0 ? userSet[idx] : null;
      const url = meta ? illustrationUrl(meta.id, "full") : null;
      if (meta && url) {
        return { meta, url, dimmed: userDimmed, poolSize: userSet.length };
      }
    }
    if (role === "background") {
      const fallback = DEFAULT_BACKGROUND_ART[theme];
      return { meta: fallback.meta, url: fallback.url, dimmed: false, poolSize: 1 };
    }
    if (role === "sidebar") {
      const fallback = DEFAULT_SIDEBAR_ART[theme];
      return { meta: fallback.meta, url: fallback.url, dimmed: false, poolSize: 1 };
    }
    const idx = pickIndex(
      DEFAULT_PRINT_PLATES.length,
      effectiveDay,
      settings.shuffle,
      roleSalt("print"),
    );
    const plate = DEFAULT_PRINT_PLATES[idx >= 0 ? idx : 0];
    return {
      meta: plate.meta,
      url: theme === "dark" ? plate.darkUrl : plate.lightUrl,
      dimmed: false,
      poolSize: DEFAULT_PRINT_PLATES.length,
    };
  }, [day, list, offset, role, settings.enabled, settings.shuffle, theme]);
}

/** 空状态与空白详情页用的小型插画（优先复用用户「装裱」图，否则取内置透明底纯画面）。 */
export function useEmptyIllustration(slot: EmptyArtSlot): {
  meta: IllustrationMeta;
  url: string;
  dimmed: boolean;
} | null {
  const [settings] = useIllustrationSettings();
  const { items: list } = useIllustrations(settings.enabled && settings.empty);
  const theme = useThemeTone();
  return useMemo(() => {
    if (!settings.enabled || !settings.empty) return null;
    let userSet = illustrationsFor(list, "print", theme);
    let dimmed = false;
    if (userSet.length === 0 && theme === "dark") {
      userSet = illustrationsFor(list, "print", "light");
      dimmed = true;
    }
    if (userSet.length > 0) {
      const pick = userSet[EMPTY_SLOT_PLATE[slot] % userSet.length];
      const url = illustrationUrl(pick.id, "full");
      if (url) return { meta: pick, url, dimmed };
    }
    const plate = DEFAULT_PRINT_PLATES[EMPTY_SLOT_PLATE[slot]];
    return {
      meta: plate.meta,
      url: theme === "dark" ? plate.darkUrl : plate.lightUrl,
      dimmed: false,
    };
  }, [list, settings.empty, settings.enabled, slot, theme]);
}

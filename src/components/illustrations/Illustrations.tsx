// 导入插画的三个展示位置：侧栏底部、新任务页的装裱画、正文背景。
// 图片来自用户自己导入的本地数据库（见 state/illustrations.ts）。每个位置只用标了对应用途、
// 且明暗和当前主题一致的图；深色主题下没有深色图时借用浅色图并压暗（data-dim）。
// 某个位置一张能用的图都没有、或总开关关闭时，这个位置不渲染。
import { useState } from "react";
import {
  useAsciiBackground,
  useBackgroundKind,
} from "../../state/asciiBackground";
import {
  useIllustrationSettings,
  useTodayIllustration,
  type IllustrationMeta,
} from "../../state/illustrations";
import "../../styles/illustrations.css";

export type TodayArt = { meta: IllustrationMeta; url: string; dimmed: boolean };

/** 容器上的公共属性：data-dim 让 CSS 换成「压暗、不混合」的处理；data-shape 区分横图 / 竖图。 */
function artAttrs(art: TodayArt) {
  return {
    "data-dim": art.dimmed ? "" : undefined,
    "data-shape": art.meta.width > art.meta.height ? "landscape" : "portrait",
  };
}

/**
 * 图片解码完成后再淡入，避免先出现一块空白再「啪」地跳出来。
 * decoding="async" 让解码不卡主线程。
 */
function ArtImage({ url }: { url: string }) {
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  return (
    <img
      className={`illus-img${loadedUrl === url ? " on" : ""}`}
      src={url}
      alt=""
      decoding="async"
      loading="lazy"
      draggable={false}
      onLoad={() => setLoadedUrl(url)}
    />
  );
}

/** 背景是否正在用插画（背景开着、选了「插画」、而且今天确实有图）。 */
export function useIllustrationBackground(): TodayArt | null {
  const [backgroundOn] = useAsciiBackground();
  const [kind] = useBackgroundKind();
  const art = useTodayIllustration("background");
  return backgroundOn && kind === "illustration" ? art : null;
}

/**
 * 侧栏底部插画：贴着侧栏底边，向上渐隐到侧栏底色里。
 * 放在侧栏层叠的最底层、不接收鼠标，所以不会挡住会话列表的点击。
 */
export function SidebarArt() {
  const [settings] = useIllustrationSettings();
  const art = useTodayIllustration("sidebar");
  if (!art || !settings.sidebar) return null;
  return (
    <div className="side-art" aria-hidden="true" {...artAttrs(art)}>
      <ArtImage url={art.url} />
    </div>
  );
}

/**
 * 新任务页旁边的装裱插画：像画廊里带卡纸的版画，有一圈细纸边和柔和投影。
 * 只从标为「装裱」的图里选，和背景用的是两组不同的图，所以背景用插画时也照常显示。
 * 窗口太窄时由 CSS 隐藏。
 */
export function HomePrint() {
  const [settings] = useIllustrationSettings();
  const art = useTodayIllustration("print");
  if (!art || !settings.home) return null;
  return (
    <figure
      className="home-print"
      aria-hidden="true"
      {...artAttrs(art)}
      style={{ aspectRatio: `${art.meta.width} / ${art.meta.height}` }}
    >
      <ArtImage url={art.url} />
    </figure>
  );
}

/**
 * 正文背景（「背景内容 → 插画」）：画贴在正文卡右下角，左侧和上方渐隐。
 * 竖图按原比例、高度占满；横图（3:2）铺满正文卡（cover），锚在右下角，画块落在右侧、左边留给文字。
 * 空页面（新任务页、空状态）全强度显示；打开会话后淡成很浅的一层，不干扰阅读。
 * 「全强度 / 浅底」由 CSS 根据当前页面自动切换（见 illustrations.css）。
 */
export function IllustrationBackground({ art }: { art: TodayArt }) {
  return (
    <div className="illus-bg" aria-hidden="true" {...artAttrs(art)}>
      <ArtImage url={art.url} />
    </div>
  );
}

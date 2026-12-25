// 导入插画的展示位置：侧栏底部、新任务页的装裱画、全窗背景、空状态微型插画。
// 图片优先取用户自己导入的本地数据库（见 state/illustrations.ts）；
// 某个用途还没有匹配的用户图时，自动展示内置默认纸感插画。
// 总开关关闭或对应位置关闭时，该位置不渲染。
import { useState, type ReactNode } from "react";
import { Icon } from "../visual";
import {
  useAsciiBackground,
  useBackgroundKind,
} from "../../state/asciiBackground";
import {
  useEmptyIllustration,
  useIllustrationSettings,
  useTodayIllustration,
  type EmptyArtSlot,
  type IllustrationMeta,
} from "../../state/illustrations";
import "../../styles/illustrations.css";

export type TodayArt = {
  meta: IllustrationMeta;
  url: string;
  dimmed: boolean;
  poolSize?: number;
};

/** 容器上的公共属性：data-dim 让 CSS 换成「压暗、不混合」的处理；data-shape 区分横图 / 竖图；data-default 标记内置默认图。 */
function artAttrs(art: TodayArt) {
  return {
    "data-dim": art.dimmed ? "" : undefined,
    "data-default": art.meta.isDefault ? "" : undefined,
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
 * 底部带极克制的图版题签，悬停时可点按「换一幅」在图版之间切换；
 * 窗口太窄或矮时由 CSS 隐藏。
 */
export function HomePrint() {
  const [settings] = useIllustrationSettings();
  const [offset, setOffset] = useState(0);
  const art = useTodayIllustration("print", offset);
  if (!art || !settings.home) return null;
  const canCycle = (art.poolSize ?? 1) > 1;
  const caption = art.meta.isDefault
    ? `图版 ${art.meta.plateIndex ?? "I"} · ${art.meta.name}`
    : art.meta.name.replace(/\.[^.]+$/, "");
  return (
    <figure className="home-print" {...artAttrs(art)}>
      <div
        className="home-print-frame"
        aria-hidden="true"
        style={{ aspectRatio: `${art.meta.width} / ${art.meta.height}` }}
      >
        <ArtImage url={art.url} />
      </div>
      <figcaption className="home-print-cap">
        <span title={art.meta.name}>{caption}</span>
        {canCycle && (
          <button
            type="button"
            className="home-print-next"
            aria-label="切换下一幅插画"
            onClick={() => setOffset((n) => n + 1)}
          >
            <Icon name="retry" size={11} />
            换一幅
          </button>
        )}
      </figcaption>
    </figure>
  );
}

/**
 * 空状态与空白详情页的微型插画：羽化四边、浅色模式正片叠底融掉画纸，
 * 关闭「插画」或「空状态与空白详情」时平滑回退到 fallback（通常是字形 Loader）。
 */
export function EmptyArt({
  slot,
  fallback = null,
}: {
  slot: EmptyArtSlot;
  fallback?: ReactNode;
}) {
  const art = useEmptyIllustration(slot);
  if (!art) return <>{fallback}</>;
  return (
    <div className="empty-art" aria-hidden="true" {...artAttrs(art)}>
      <ArtImage url={art.url} />
    </div>
  );
}

/**
 * 全窗背景（「背景内容 → 插画」）：位于 .app 层叠最底层，贯穿侧栏与对话区主卡。
 */
export function IllustrationBackground({ art }: { art: TodayArt }) {
  return (
    <div
      className="illus-bg"
      aria-hidden="true"
      {...artAttrs(art)}
    >
      <ArtImage url={art.url} />
    </div>
  );
}

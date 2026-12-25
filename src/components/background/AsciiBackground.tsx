import { useEffect, useRef, useState } from "react";

/**
 * ASCII 草地动态背景：播放预先渲染好的 12 秒无缝循环视频（来自 living-ascii）。
 * 不在应用里实时跑 WebGL，只做视频解码，开销与播放一段网页视频相当。
 * - 窗口隐藏或失去焦点时暂停，回到前台再播放
 * - 开启「减少动效」时只显示静态首帧
 */
export function AsciiBackground({ reduceMotion }: { reduceMotion: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [active, setActive] = useState(
    () => !document.hidden && document.hasFocus(),
  );

  useEffect(() => {
    const sync = () => setActive(!document.hidden && document.hasFocus());
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) return;
    const video = ref.current;
    if (!video) return;
    if (active) {
      void video.play().catch(() => {
        // 自动播放被拒绝时保持静态首帧即可。
      });
    } else {
      video.pause();
    }
  }, [active, reduceMotion]);

  return (
    <div className="ascii-bg" aria-hidden="true">
      {reduceMotion ? (
        <img
          src="/backgrounds/ascii-grass.jpg"
          alt=""
          decoding="async"
          draggable={false}
        />
      ) : (
        <video
          ref={ref}
          src="/backgrounds/ascii-grass.mp4"
          poster="/backgrounds/ascii-grass.jpg"
          muted
          loop
          playsInline
          preload="auto"
          disablePictureInPicture
        />
      )}
    </div>
  );
}

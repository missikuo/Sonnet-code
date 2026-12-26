import { useEffect, useRef, useState } from "react";
import type { LivingAsciiHandle } from "./livingAsciiEngine";

/**
 * ASCII 草地实时渲染背景：基于 yusen-dev/living-ascii（MIT）Three.js + 自定义着色器实时运行。
 * - 按需动态加载 Three.js，不拖慢首屏启动；初始化期间先显示静态兜底图避免黑闪
 * - 窗口隐藏或失去焦点时暂停 rAF 循环，回到前台继续
 * - WebGL 不可用或上下文丢失时静默回退到静态首帧图
 * - 开启「减少动效」时仅显示静态图，不创建 WebGL 上下文
 */
export function AsciiBackground({ reduceMotion }: { reduceMotion: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<LivingAsciiHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(
    () => !document.hidden && document.hasFocus(),
  );
  const activeRef = useRef(active);
  activeRef.current = active;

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
    handleRef.current?.setActive(active);
  }, [active]);

  useEffect(() => {
    if (reduceMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setFailed(false);
    setReady(false);

    void import("./livingAsciiEngine")
      .then(({ mountLivingAscii }) => {
        if (cancelled) return;
        return mountLivingAscii(canvas, {
          initialActive: activeRef.current,
          onReady: () => {
            if (!cancelled) setReady(true);
          },
          onFail: () => {
            if (!cancelled) {
              setReady(false);
              setFailed(true);
            }
          },
        });
      })
      .then((handle) => {
        if (!handle) return;
        if (cancelled) {
          handle.dispose();
          return;
        }
        handleRef.current = handle;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [reduceMotion]);

  return (
    <div className="ascii-bg" aria-hidden="true">
      {(!ready || failed || reduceMotion) && (
        <img
          src="/backgrounds/ascii-grass.jpg"
          alt=""
          decoding="async"
          draggable={false}
        />
      )}
      {!reduceMotion && !failed && (
        <canvas
          ref={canvasRef}
          style={{
            opacity: ready ? undefined : 0,
            transition: "opacity var(--dur-3) var(--ease-out)",
          }}
        />
      )}
    </div>
  );
}

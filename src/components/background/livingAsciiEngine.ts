import * as THREE from "three";
import { buildField, type FieldInstance } from "./living-ascii/field.js";
import { deriveMaps, loadImage, type DerivedMaps } from "./living-ascii/maps.js";
import { makePost, type PostInstance } from "./living-ascii/post.js";

const SOURCE_URL = "/backgrounds/grass-source.png";
const LOOP_SECONDS = 12;
const MAX_WIDTH = 720;
const DENSITY = 0.45;
const TARGET_FPS = 18;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const LIGHT_RAD = (130 * Math.PI) / 180;
const AMP = 1;

function even(v: number): number {
  return Math.max(2, Math.round(v / 2) * 2);
}

function cropTo(img: HTMLImageElement, aspect: number): HTMLCanvasElement {
  let w = img.width;
  let h = img.height;
  if (w / h > aspect) w = Math.round(h * aspect);
  else h = Math.round(w / aspect);
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  cv.getContext("2d")?.drawImage(
    img,
    (img.width - w) * 0.5,
    (img.height - h) * 0.5,
    w,
    h,
    0,
    0,
    w,
    h,
  );
  return cv;
}

export interface LivingAsciiHandle {
  setActive: (active: boolean) => void;
  dispose: () => void;
}

export async function mountLivingAscii(
  canvas: HTMLCanvasElement,
  options: {
    initialActive: boolean;
    onReady?: () => void;
    onFail?: () => void;
  },
): Promise<LivingAsciiHandle> {
  const image = await loadImage(SOURCE_URL);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  });
  renderer.setPixelRatio(1);

  let field: FieldInstance | null = null;
  let post: PostInstance | null = null;
  let maps: DerivedMaps | null = null;
  let disposed = false;
  let active = options.initialActive;
  let rafId = 0;
  let resizeTimer = 0;
  let frame = 0;
  let lastRenderMs = -Infinity;
  let lastW = 0;
  let lastH = 0;
  let readyFired = false;
  const startMs = performance.now();

  const teardownScene = () => {
    post?.dispose();
    field?.dispose();
    maps?.tex.dispose();
    post = null;
    field = null;
    maps = null;
  };

  const build = (force = false) => {
    if (disposed) return false;
    const vw = Math.max(2, window.innerWidth);
    const vh = Math.max(2, window.innerHeight);
    const scale = Math.min(1, MAX_WIDTH / vw);
    const W = even(vw * scale);
    const H = even(vh * scale);
    if (!force && W === lastW && H === lastH && field && post) return false;
    teardownScene();
    lastW = W;
    lastH = H;
    const cropped = cropTo(image, W / H);
    maps = deriveMaps(cropped);
    renderer.setSize(W, H, false);
    field = buildField(renderer, {
      image: cropped,
      maps,
      width: W,
      height: H,
      wind: maps.dominant,
      light: LIGHT_RAD,
      amp: AMP,
      density: DENSITY,
    });
    post = makePost(renderer, W, H, field);
    return true;
  };

  const renderOnce = (now = performance.now()) => {
    if (disposed || !field || !post) return;
    lastRenderMs = now;
    const t = (((now - startMs) / 1000) % LOOP_SECONDS) / LOOP_SECONDS;
    field.update(t);
    post.renderScene(frame++);
    post.output("ascii");
    if (!readyFired) {
      readyFired = true;
      options.onReady?.();
    }
  };

  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const startLoop = () => {
    if (disposed || !active || rafId) return;
    const tick = (now: number) => {
      if (disposed || !active) {
        rafId = 0;
        return;
      }
      if (now - lastRenderMs >= FRAME_INTERVAL_MS) {
        renderOnce(now);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  const onResize = () => {
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      if (disposed) return;
      try {
        if (build()) renderOnce();
      } catch {
        options.onFail?.();
      }
    }, 240);
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    stopLoop();
    options.onFail?.();
  };

  canvas.addEventListener("webglcontextlost", onContextLost);
  window.addEventListener("resize", onResize);

  try {
    build();
    renderOnce();
    if (active) startLoop();
  } catch (err) {
    window.removeEventListener("resize", onResize);
    canvas.removeEventListener("webglcontextlost", onContextLost);
    teardownScene();
    renderer.dispose();
    throw err;
  }

  return {
    setActive(next: boolean) {
      active = next;
      if (active) startLoop();
      else stopLoop();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      teardownScene();
      renderer.dispose();
    },
  };
}

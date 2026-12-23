const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const { checkSource } = require("./tokens.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "test-results/ui-loader");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

function serveDist() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      let filePath = path.join(DIST, urlPath === "/" ? "index.html" : urlPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const BRAND_FRAMES = path.join(ROOT, "assets/brand/components/frames.json");
const KINDS = ["sonnet", "thinking", "searching", "reading", "planning", "coding", "waiting", "delegating", "settle", "done", "failed"];
const EXPECTED_GLYPH = {
  sonnet: "writing",
  thinking: "thinking",
  searching: "searching",
  reading: "reading",
  planning: "planning",
  coding: "writing",
  delegating: "planning",
  waiting: "waiting",
  settle: "complete",
  done: "complete",
  failed: "error",
};

function checkStyleContract() {
  const tokensCss = fs.readFileSync(path.join(ROOT, "src/styles/tokens.css"), "utf8");
  const protoCss = fs.readFileSync(path.join(ROOT, "src/styles/prototype.css"), "utf8");
  const frames = JSON.parse(fs.readFileSync(BRAND_FRAMES, "utf8"));
  assert.match(tokensCss, new RegExp(`--duration-glyph-frame:\\s*${frames.thinking.frameMs}ms;`));
  assert.match(tokensCss, new RegExp(`--duration-glyph-frame-slow:\\s*${frames.waiting.frameMs}ms;`));
  assert.match(protoCss, /body\.doc-hidden \.gl\.sg \.sgf\{animation-play-state:paused\}/);
  assert.match(protoCss, /\.nomotion \.gl\.sg \.sgf\.rm\{visibility:visible\}/);
  // 旧笔触 Loader 已整体移除
  assert.doesNotMatch(protoCss, /\.gl\.ks|ks-ghost|@keyframes ksW|@keyframes ksO|\.meter\b|@keyframes iamb/);
  assert.doesNotMatch(tokensCss, /--duration-loader-|--ease-loader-/);
}

/** 把 frames.json 的 SVG 片段解析成与 glyphFrames.ts 相同的结构 */
function parseBrandFrames() {
  const frames = JSON.parse(fs.readFileSync(BRAND_FRAMES, "utf8"));
  const tempo = { 180: "normal", 540: "slow", 0: "static" };
  return Object.fromEntries(
    Object.entries(frames).map(([state, spec]) => [
      state,
      {
        label: spec.label,
        tempo: tempo[spec.frameMs],
        reducedMotionFrame: spec.reducedMotionFrame,
        frames: spec.frames.map((frame) =>
          [...frame.matchAll(/<(path|circle)([^>]*)\/>/g)].map(([, tag, attrs]) => {
            const a = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
            return tag === "path" ? { d: a.d } : { cx: Number(a.cx), cy: Number(a.cy), r: Number(a.r) };
          }),
        ),
      },
    ]),
  );
}

async function createGalleryServer() {
  const { createServer } = await import("vite");
  const virtualId = "virtual:loader-gallery";
  const resolvedId = "\0" + virtualId;
  const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head><meta charset="utf-8"><title>Poetic Glyphs Gallery</title></head>
<body><div id="root"></div><script type="module" src="/__loader_gallery_entry.ts"></script></body>
</html>`;
  const entry = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '/src/styles/tokens.css';
import '/src/styles/prototype.css';
import '/src/styles/index.css';
import '/src/features/workbench/workbench.css';
import { Loader, LOADER_META, LOADER_GLYPH } from '/src/components/visual/Loader.tsx';
import { GLYPH_FRAMES } from '/src/components/visual/glyphFrames.ts';
import { BrandMark } from '/src/components/visual/Marks.tsx';

window.__GLYPH_FRAMES = GLYPH_FRAMES;
window.__LOADER_GLYPH = LOADER_GLYPH;
const KINDS = ${JSON.stringify(KINDS)};
const SIZES = [14, 20, 32];

function Gallery() {
  const [late, setLate] = useState(false);
  const [tick, setTick] = useState(0);
  const [override, setOverride] = useState(undefined);
  return React.createElement('div', { style: { padding: '24px', background: 'var(--content)', color: 'var(--text)', minHeight: '100vh', fontFamily: 'var(--font)' } },
    React.createElement('div', { style: { display: 'flex', gap: '8px', marginBottom: '16px', alignItems: 'center' } },
      React.createElement(BrandMark, { size: 32, label: 'Sonnet' }),
      React.createElement('button', { id: 'mount-late', className: 'btn sec', onClick: () => setLate(true) }, 'mount-late'),
      React.createElement('button', { id: 'rerender', className: 'btn sec', onClick: () => setTick(t => t + 1) }, 'rerender ' + tick),
      React.createElement('button', { id: 'color-warn', className: 'btn sec', onClick: () => setOverride('var(--warning-text)') }, 'color-warn')
    ),
    React.createElement('div', { id: 'grid', style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '12px', maxWidth: '820px' } },
      KINDS.map((k) => React.createElement('div', { key: k, 'data-kind': k, style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', background: 'var(--elevated)', border: '1px solid var(--border-3)', borderRadius: 'var(--rl)' } },
        SIZES.map((s) => React.createElement(Loader, { key: s, kind: k, size: s, color: k === 'thinking' && s === 20 ? override : undefined })),
        React.createElement('span', { style: { fontSize: '13px' } }, LOADER_META[k].name)
      ))
    ),
    late ? React.createElement('div', { id: 'late-host', style: { marginTop: '16px', display: 'flex', gap: '12px' } },
      React.createElement(Loader, { kind: 'thinking', size: 22 }),
      React.createElement(Loader, { kind: 'waiting', size: 22 })
    ) : null
  );
}
createRoot(document.getElementById('root')).render(React.createElement(Gallery));
`;
  const server = await createServer({
    root: ROOT,
    logLevel: "error",
    server: { port: 0, host: "127.0.0.1" },
    plugins: [
      {
        name: "loader-gallery",
        resolveId(id) {
          if (id === "/__loader_gallery_entry.ts" || id === virtualId) return resolvedId;
        },
        load(id) {
          if (id === resolvedId) return entry;
        },
        configureServer(srv) {
          srv.middlewares.use(async (req, res, next) => {
            const urlPath = (req.url || "").split("?")[0];
            if (urlPath === "/favicon.ico") {
              res.statusCode = 204;
              res.end();
              return;
            }
            if (urlPath === "/__loader_gallery") {
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.end(await srv.transformIndexHtml(urlPath, html));
              return;
            }
            next();
          });
        },
      },
    ],
  });
  await server.listen();
  const addr = server.httpServer.address();
  return { server, url: `http://127.0.0.1:${addr.port}/__loader_gallery` };
}

/** 读字形的共享时钟相位：第 0 帧的 (currentTime - delay) mod 周期 */
async function readPhases(page, selectors) {
  return page.evaluate((map) => {
    const read = (selector) => {
      const el = document.querySelector(selector);
      const frame = el?.querySelector(".sgf0");
      if (!frame) return null;
      const a = frame.getAnimations().find((x) => String(x.animationName).startsWith("sgF"));
      if (!a) return null;
      const t = a.effect.getComputedTiming();
      const period = t.duration;
      const elapsed = a.currentTime - t.delay;
      return { playState: a.playState, period, phase: ((elapsed % period) + period) % period };
    };
    return Object.fromEntries(Object.entries(map).map(([k, sel]) => [k, read(sel)]));
  }, selectors);
}

function phaseDiff(a, b) {
  const raw = Math.abs(a.phase - b.phase);
  return Math.min(raw, a.period - raw);
}

/** 当前可见的帧序号（visibility:visible 的 .sgf） */
async function visibleFrames(page, selector) {
  return page.evaluate(
    (sel) =>
      [...document.querySelectorAll(sel)].map((el) =>
        [...el.querySelectorAll(".sgf")]
          .map((g, i) => (getComputedStyle(g).visibility === "visible" ? i : -1))
          .filter((i) => i >= 0),
      ),
    selector,
  );
}

async function main() {
  checkSource();
  checkStyleContract();
  const brandFrames = parseBrandFrames();
  fs.mkdirSync(OUT, { recursive: true });

  const dist = await serveDist();
  const gallery = await createGalleryServer();
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "msedge", headless: true });
  const errors = [];

  try {
    // 1. 真实应用：侧栏 / 轮次头部字形、共享时钟、后台暂停、减少动效
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
      locale: "zh-CN",
    });
    context.setDefaultTimeout(6000);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`app pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`app console.error: ${m.text()}`);
    });

    await page.goto(dist.url, { waitUntil: "networkidle" });
    await page.locator(".app").waitFor();

    const initial = await page.evaluate(() => {
      const resolve = (expr) => {
        const probe = document.createElement("span");
        probe.style.color = expr;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      const waitGlyph = document.querySelector('.sess:not(.child) .gl.sg[data-loader-kind="waiting"]');
      const doneGlyph = document.querySelector('.ahead .gl.sg[data-loader-kind="done"]');
      return {
        oldLoaders: document.querySelectorAll(".gl.ks, .meter, .ks-ghost").length,
        waitBox: waitGlyph?.getBoundingClientRect().width,
        waitGlyph: waitGlyph?.dataset.glyph,
        waitColor: waitGlyph && getComputedStyle(waitGlyph).color,
        warn: resolve("var(--warning-text)"),
        doneBox: doneGlyph?.getBoundingClientRect().width,
        doneStatic: doneGlyph?.classList.contains("static"),
        doneAnims: doneGlyph ? doneGlyph.getAnimations({ subtree: true }).length : -1,
        doneColor: doneGlyph && getComputedStyle(doneGlyph).color,
        ok: resolve("var(--success)"),
      };
    });
    assert.equal(initial.oldLoaders, 0, "旧笔触 Loader / Meter 不应再出现");
    assert.equal(initial.waitBox, 14);
    assert.equal(initial.waitGlyph, "waiting");
    assert.equal(initial.waitColor, initial.warn, "待确认字形应使用 --warn");
    assert.equal(initial.doneBox, 15);
    assert.equal(initial.doneStatic, true, "完成字形是静帧");
    assert.equal(initial.doneAnims, 0, "完成字形不应播放动画");
    assert.equal(initial.doneColor, initial.ok, "完成字形应使用 --ok");

    // 晚挂载同步：命令面板里再挂一个 waiting 字形
    await page.keyboard.press("Control+k");
    await page.locator('.pal .gl.sg[data-loader-kind="waiting"]').waitFor({ state: "visible" });
    const appSync = await readPhases(page, {
      side: '.sess:not(.child) .gl.sg[data-loader-kind="waiting"]',
      pal: '.pal .gl.sg[data-loader-kind="waiting"]',
    });
    const appPhaseDiff = phaseDiff(appSync.side, appSync.pal);
    assert.ok(appPhaseDiff < 50, `侧栏与晚挂载命令面板字形应共用时钟，实测差值 ${appPhaseDiff}ms`);
    await page.keyboard.press("Escape");

    // 后台标签页：全部暂停且相位不漂移
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hiddenCheck = await page.evaluate(() => {
      const frames = [...document.querySelectorAll(".gl.sg:not(.static) .sgf")];
      return {
        bodyHidden: document.body.classList.contains("doc-hidden"),
        cssStates: [...new Set(frames.map((g) => getComputedStyle(g).animationPlayState))],
        animStates: [...new Set(frames.flatMap((g) => g.getAnimations()).map((a) => a.playState))],
      };
    });
    assert.equal(hiddenCheck.bodyHidden, true);
    assert.deepEqual(hiddenCheck.cssStates, ["paused"]);
    assert.deepEqual(hiddenCheck.animStates, ["paused"]);
    // 等 Chromium compositor 提交 pause，再采样并确认隐藏期间完全静止
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const sideSel = { side: '.sess:not(.child) .gl.sg[data-loader-kind="waiting"]' };
    const pausedPhase = (await readPhases(page, sideSel)).side;
    await page.waitForTimeout(450);
    const stillPaused = (await readPhases(page, sideSel)).side;
    assert.ok(phaseDiff(pausedPhase, stillPaused) < 5, "隐藏期间字形应完全静止");

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(120);
    await page.keyboard.press("Control+k");
    await page.locator('.pal .gl.sg[data-loader-kind="waiting"]').waitFor({ state: "visible" });
    const resumeSync = await readPhases(page, {
      side: '.sess:not(.child) .gl.sg[data-loader-kind="waiting"]',
      pal: '.pal .gl.sg[data-loader-kind="waiting"]',
    });
    const resumeDiff = phaseDiff(resumeSync.side, resumeSync.pal);
    assert.ok(resumeDiff < 50, `从后台恢复后晚挂载字形仍应同步，实测差值 ${resumeDiff}ms`);
    await page.keyboard.press("Escape");

    // 应用内「减少动效」：只显示 reducedMotionFrame
    await page.locator('button[aria-label="设置"]').click();
    await page.getByRole("tab", { name: "对话与交互" }).click();
    await page.getByRole("switch", { name: "减少动效" }).click();
    await page.waitForFunction(() => document.documentElement.classList.contains("nomotion"));
    const reducedCheck = async () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".gl.sg")].map((el) => {
          const shown = [...el.querySelectorAll(".sgf")].filter((g) => getComputedStyle(g).visibility === "visible");
          return {
            shown: shown.length,
            isRm: shown.every((g) => g.classList.contains("rm")),
            anims: el.getAnimations({ subtree: true }).length,
          };
        }),
      );
    const appReduced = await reducedCheck();
    assert.ok(appReduced.length > 0);
    assert.ok(appReduced.every((r) => r.shown === 1 && r.isRm && r.anims === 0), "nomotion 下每个字形只显示代表静帧");
    await page.getByRole("switch", { name: "减少动效" }).click();
    await page.waitForFunction(() => !document.documentElement.classList.contains("nomotion"));
    await page.keyboard.press("Escape");

    await page.emulateMedia({ reducedMotion: "reduce" });
    const osReduced = await reducedCheck();
    assert.ok(osReduced.every((r) => r.shown === 1 && r.isRm && r.anims === 0), "系统减少动态效果下只显示代表静帧");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // 新会话页 78px 思考字形
    await page.keyboard.press("Control+n");
    await page.locator('#v-new .nmark .gl.sg[data-loader-kind="thinking"]').waitFor({ state: "visible" });
    const newMarkSize = await page.locator("#v-new .nmark .gl.sg").boundingBox();
    assert.equal(newMarkSize.width, 78);
    assert.equal(newMarkSize.height, 78);

    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => localStorage.setItem("sonnet-theme", t), theme);
      await page.goto(dist.url, { waitUntil: "networkidle" });
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(OUT, `app-${theme}.png`) });
    }

    // 2. 字形画廊：帧数据与资源包一致、映射、尺寸、颜色覆盖、晚挂载同步、静帧不重播
    const gPage = await context.newPage();
    gPage.on("pageerror", (e) => errors.push(`gallery pageerror: ${e.message}`));
    gPage.on("console", (m) => {
      if (m.type() === "error") errors.push(`gallery console.error: ${m.text()}`);
    });
    await gPage.setViewportSize({ width: 900, height: 620 });
    await gPage.goto(gallery.url, { waitUntil: "networkidle" });
    await gPage.waitForFunction(() => Boolean(window.__GLYPH_FRAMES));

    const appFrames = await gPage.evaluate(() => JSON.parse(JSON.stringify(window.__GLYPH_FRAMES)));
    assert.deepEqual(appFrames, brandFrames, "glyphFrames.ts 必须与 assets/brand/components/frames.json 逐帧一致");
    const mapping = await gPage.evaluate(() => ({ ...window.__LOADER_GLYPH }));
    assert.deepEqual(mapping, EXPECTED_GLYPH);

    // 每个 kind × 尺寸：盒子固定、任一时刻恰好一帧可见
    for (const kind of KINDS) {
      const boxes = await gPage.evaluate(
        (k) => [...document.querySelectorAll(`[data-kind="${k}"] .gl.sg`)].map((el) => el.getBoundingClientRect().width),
        kind,
      );
      assert.deepEqual(boxes, [14, 20, 32], `${kind} 字形尺寸应固定`);
      const shown = await visibleFrames(gPage, `[data-kind="${kind}"] .gl.sg`);
      assert.ok(shown.every((f) => f.length === 1), `${kind} 任一时刻只显示一帧，实测 ${JSON.stringify(shown)}`);
    }

    // 12–14px 单点帧：圆点直径 ≥ 2px
    const dotPx = await gPage.evaluate(() =>
      [...document.querySelectorAll('[data-kind="searching"] .gl.sg, [data-kind="waiting"] .gl.sg')]
        .filter((el) => el.getBoundingClientRect().width <= 14)
        .flatMap((el) =>
          [...el.querySelectorAll("circle")].map((c) => {
            const r = Number(c.getAttribute("r"));
            const sw = parseFloat(getComputedStyle(c).strokeWidth) || 0;
            return ((r * 2 + sw) / 26) * el.getBoundingClientRect().width;
          }),
        ),
    );
    assert.ok(dotPx.length > 0 && Math.min(...dotPx) >= 1.9, `小尺寸圆点应约 ≥2px，实测最小 ${Math.min(...dotPx)}px`);

    // 静帧不重播
    await gPage.locator("#rerender").click();
    const terminal = await gPage.evaluate(() =>
      ["settle", "done", "failed"].map((k) => document.querySelector(`[data-kind="${k}"] .gl.sg`).getAnimations({ subtree: true }).length),
    );
    assert.deepEqual(terminal, [0, 0, 0], "完成 / 报错 / 沉淀不应有动画");

    // 晚挂载同周期字形同相
    await gPage.locator("#mount-late").click();
    await gPage.locator("#late-host").waitFor({ state: "visible" });
    const gSync = await readPhases(gPage, {
      thinking: '[data-kind="thinking"] .gl.sg',
      lateThinking: '#late-host .gl.sg[data-loader-kind="thinking"]',
      waiting: '[data-kind="waiting"] .gl.sg',
      lateWaiting: '#late-host .gl.sg[data-loader-kind="waiting"]',
    });
    assert.ok(phaseDiff(gSync.thinking, gSync.lateThinking) < 50, "晚挂载 thinking 应与已有 thinking 同相");
    assert.ok(phaseDiff(gSync.waiting, gSync.lateWaiting) < 50, "晚挂载 waiting 应与已有 waiting 同相");
    assert.equal(gSync.waiting.period, 5 * 540);
    assert.equal(gSync.thinking.period, 7 * 180);

    // 颜色覆盖
    await gPage.locator("#color-warn").click();
    const colors = await gPage.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--warning-text)";
      document.body.append(probe);
      const warn = getComputedStyle(probe).color;
      probe.remove();
      const el = document.querySelectorAll('[data-kind="thinking"] .gl.sg')[1];
      return { warn, actual: getComputedStyle(el).color };
    });
    assert.equal(colors.actual, colors.warn, "color 属性应覆盖主题色");

    for (const theme of ["dark", "light"]) {
      await gPage.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await gPage.waitForTimeout(80);
      await gPage.screenshot({ path: path.join(OUT, `gallery-${theme}.png`) });
    }

    console.log("loader verification passed:", {
      appPhaseDiffMs: Number(appPhaseDiff.toFixed(1)),
      resumeDiffMs: Number(resumeDiff.toFixed(1)),
      minDotPx: Number(Math.min(...dotPx).toFixed(2)),
      out: OUT,
    });
    assert.deepEqual(errors, [], `控制台/页面错误: ${errors.join("; ")}`);
    await context.close();
  } finally {
    await browser.close();
    await gallery.server.close();
    dist.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

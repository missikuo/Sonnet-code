const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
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

function checkPrototypeContract() {
  const protoHtml = fs.readFileSync(path.join(ROOT, "design/prototype.html"), "utf8");
  const loaderSrc = fs.readFileSync(path.join(ROOT, "src/components/visual/Loader.tsx"), "utf8");
  const tokensCss = fs.readFileSync(path.join(ROOT, "src/styles/tokens.css"), "utf8");
  const protoCss = fs.readFileSync(path.join(ROOT, "src/styles/prototype.css"), "utf8");

  const protoMetaMatch = protoHtml.match(/const PX_META=(\{[\s\S]*?\});/);
  const protoStrokesMatch = protoHtml.match(/const STROKES=(\{[\s\S]*?\});/);
  assert.ok(protoMetaMatch && protoStrokesMatch, "prototype.html 应包含 PX_META 和 STROKES");

  const protoMeta = JSON.parse(JSON.stringify(vm.runInNewContext(`(${protoMetaMatch[1]})`)));
  const protoStrokes = JSON.parse(JSON.stringify(vm.runInNewContext(`(${protoStrokesMatch[1]})`)));

  const loaderStrokesMatch = loaderSrc.match(/export const LOADER_STROKES = (\{[\s\S]*?\}) as const/);
  const loaderMetaMatch = loaderSrc.match(/export const LOADER_META:[^=]+=\s*(\{[\s\S]*?\n\})/);
  assert.ok(loaderStrokesMatch && loaderMetaMatch, "Loader.tsx 应导出 LOADER_STROKES 和 LOADER_META");

  const loaderStrokes = JSON.parse(JSON.stringify(vm.runInNewContext(`(${loaderStrokesMatch[1]})`)));
  const loaderMeta = JSON.parse(JSON.stringify(vm.runInNewContext(`(${loaderMetaMatch[1]})`)));

  assert.deepEqual(loaderStrokes, protoStrokes, "LOADER_STROKES 必须与原型 STROKES 完全一致");
  assert.deepEqual(loaderMeta, protoMeta, "LOADER_META 必须与原型 PX_META 完全一致");

  assert.match(tokensCss, /--duration-loader-loop:\s*3400ms;/);
  assert.match(tokensCss, /--duration-loader-once:\s*700ms;/);
  assert.match(tokensCss, /--ease-loader-loop:\s*cubic-bezier\(0\.55,\s*0\.05,\s*0\.35,\s*1\);/);
  assert.match(tokensCss, /--ease-loader-once:\s*cubic-bezier\(0\.3,\s*0\.7,\s*0\.3,\s*1\);/);
  assert.match(protoCss, /@keyframes ksW\{0%\{stroke-dashoffset:1\.15\}24%\{stroke-dashoffset:0\}70%\{stroke-dashoffset:0\}92%,100%\{stroke-dashoffset:-1\.15\}\}/);
  assert.match(protoCss, /@keyframes ksO\{from\{stroke-dashoffset:1\.15\}to\{stroke-dashoffset:0\}\}/);
  assert.match(protoCss, /body\.doc-hidden \.gl\.ks path\{animation-play-state:paused\}/);
  assert.doesNotMatch(protoCss, /\.meter\b|@keyframes iamb|pulse/);
}

async function createGalleryServer() {
  const { createServer } = await import("vite");
  const virtualId = "virtual:loader-gallery";
  const resolvedId = "\0" + virtualId;
  const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head><meta charset="utf-8"><title>Loader Gallery</title></head>
<body><div id="root"></div><script type="module" src="/__loader_gallery_entry.ts"></script></body>
</html>`;
  const entry = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '/src/styles/tokens.css';
import '/src/styles/prototype.css';
import '/src/styles/index.css';
import '/src/features/workbench/workbench.css';
import { Loader, LOADER_META } from '/src/components/visual/Loader.tsx';

const KINDS = ['sonnet','thinking','searching','reading','planning','coding','waiting','delegating','settle','done','failed'];

function Gallery() {
  const [late, setLate] = useState(false);
  const [tick, setTick] = useState(0);
  const [customTurn, setCustomTurn] = useState('var(--accent)');
  return React.createElement('div', { style: { padding: '24px', background: 'var(--bg)', color: 'var(--fg)', minHeight: '100vh', fontFamily: 'var(--font)' } },
    React.createElement('div', { style: { display: 'flex', gap: '8px', marginBottom: '16px', alignItems: 'center' } },
      React.createElement('button', { id: 'mount-late', className: 'btn sec', onClick: () => setLate(true) }, 'mount-late'),
      React.createElement('button', { id: 'rerender', className: 'btn sec', onClick: () => setTick(t => t + 1) }, 'rerender ' + tick),
      React.createElement('button', { id: 'turn-warn', className: 'btn sec', onClick: () => setCustomTurn('var(--warn)') }, 'turn-warn')
    ),
    React.createElement('div', { id: 'grid', style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '12px', maxWidth: '760px' } },
      KINDS.map((k) => React.createElement('div', { key: k, style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', background: 'var(--card-bg)', border: '1px solid var(--card-bd)', borderRadius: 'var(--rl)' } },
        React.createElement(Loader, { kind: k, size: 22, turnColor: k === 'thinking' ? customTurn : undefined }),
        React.createElement('span', { style: { fontSize: '13px' } }, LOADER_META[k].name)
      ))
    ),
    React.createElement('div', { className: 'think-card', style: { maxWidth: '520px', marginTop: '16px' } },
      React.createElement(Loader, { kind: 'coding', size: 20 }),
      React.createElement('div', { className: 'tc-body' },
        React.createElement('div', { className: 'tc-title' },
          React.createElement('span', null, 'Opus 4.6'),
          React.createElement('span', { className: 'px-mode coding' }, LOADER_META.coding.label),
          React.createElement('em', null, '00:14')
        ),
        React.createElement('div', { className: 'tc-text' }, '更新 src/components/visual/Loader.tsx')
      ),
      React.createElement('button', { className: 'btn sec' }, '停止')
    ),
    late ? React.createElement('div', { id: 'late-host', style: { marginTop: '16px', display: 'flex', gap: '12px' } },
      React.createElement(Loader, { kind: 'sonnet', size: 22 }),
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

async function readPhases(page, selectors) {
  return page.evaluate((map) => {
    const read = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const anims = el.getAnimations().filter((a) => a.animationName === "ksW");
      if (!anims.length) return null;
      const a = anims[0];
      const t = a.effect.getComputedTiming();
      const period = t.duration;
      const elapsed = a.currentTime - t.delay;
      return {
        playState: a.playState,
        period,
        phase: ((elapsed % period) + period) % period,
        delay: t.delay,
        currentTime: a.currentTime,
      };
    };
    return Object.fromEntries(Object.entries(map).map(([k, sel]) => [k, read(sel)]));
  }, selectors);
}

async function main() {
  checkSource();
  checkPrototypeContract();
  fs.mkdirSync(OUT, { recursive: true });

  const dist = await serveDist();
  const gallery = await createGalleryServer();
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const errors = [];

  try {
    // 1. Real app verification + 4-way screenshots vs prototype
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

    // Check sidebar waiting loader (14px) and turn header done loader (15px, once)
    const initial = await page.evaluate(() => {
      const waitLoader = document.querySelector('.sess .gl.ks[data-loader-kind="waiting"]');
      const doneLoader = document.querySelector('.ahead .gl.ks[data-loader-kind="done"]');
      const doneAnim = doneLoader?.querySelector("path")?.getAnimations()?.[0];
      return {
        meterCount: document.querySelectorAll(".meter").length,
        hasWait: Boolean(waitLoader),
        waitBox: waitLoader?.getBoundingClientRect().width,
        hasDone: Boolean(doneLoader),
        doneOnce: doneLoader?.classList.contains("once"),
        doneBox: doneLoader?.getBoundingClientRect().width,
        doneAnimName: doneAnim?.animationName,
        doneIterations: doneAnim?.effect?.getComputedTiming()?.iterations,
        doneFill: doneAnim?.effect?.getComputedTiming()?.fill,
        doneStroke: getComputedStyle(doneLoader?.querySelector("path")).stroke,
        waitStroke: getComputedStyle(waitLoader?.querySelectorAll("path")[4]).stroke,
      };
    });
    assert.equal(initial.meterCount, 0, "旧 Meter 不应再出现");
    assert.equal(initial.hasWait, true);
    assert.equal(initial.waitBox, 14);
    assert.equal(initial.hasDone, true);
    assert.equal(initial.doneOnce, true);
    assert.equal(initial.doneBox, 15);
    assert.equal(initial.doneAnimName, "ksO");
    assert.equal(initial.doneIterations, 1);
    assert.equal(initial.doneFill, "forwards");
    assert.equal(initial.waitStroke, "rgb(214, 163, 90)", "dark waiting 强调笔应使用 --warn");
    assert.equal(initial.doneStroke, "rgb(96, 179, 148)", "dark done 强调笔应使用 --ok");

    // Wait 950ms so done finishes once AND sidebar loader advances
    await page.waitForTimeout(950);
    const doneFinished = await page.evaluate(() => {
      const doneLoader = document.querySelector('.ahead .gl.ks[data-loader-kind="done"]');
      const anim = doneLoader?.querySelector("path")?.getAnimations()?.[0];
      return {
        playState: anim?.playState,
        offset: getComputedStyle(doneLoader?.querySelector("path")).strokeDashoffset,
      };
    });
    assert.equal(doneFinished.playState, "finished");
    assert.equal(doneFinished.offset, "0px");

    // Late-mount sync: open Palette (Ctrl+K) which mounts a second waiting loader
    await page.keyboard.press("Control+k");
    await page.locator('.pal .gl.ks[data-loader-kind="waiting"]').waitFor({ state: "visible" });
    const appSync = await readPhases(page, {
      side: '.sess .gl.ks[data-loader-kind="waiting"] path',
      pal: '.pal .gl.ks[data-loader-kind="waiting"] path',
    });
    const rawDiff = Math.abs(appSync.side.phase - appSync.pal.phase);
    const appPhaseDiff = Math.min(rawDiff, 3400 - rawDiff);
    assert.ok(appPhaseDiff < 50, `侧栏与晚挂载命令面板 Loader 应共用时钟，实测差值 ${appPhaseDiff}ms`);
    await page.keyboard.press("Escape");

    // Background tab pause test (simulated visibilitychange)
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hiddenCheck = await page.evaluate(() => {
      const paths = [...document.querySelectorAll(".gl.ks path")];
      return {
        bodyHidden: document.body.classList.contains("doc-hidden"),
        cssStates: [...new Set(paths.map((p) => getComputedStyle(p).animationPlayState))],
        animStates: [
          ...new Set(
            paths
              .flatMap((p) => p.getAnimations())
              .filter((a) => a.playState !== "finished")
              .map((a) => a.playState),
          ),
        ],
      };
    });
    assert.equal(hiddenCheck.bodyHidden, true);
    assert.deepEqual(hiddenCheck.cssStates, ["paused"]);
    assert.deepEqual(hiddenCheck.animStates, ["paused"]);

    // Verify phase stays synced after spending time hidden and returning
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const pausedPhase = (await readPhases(page, {
      side: '.sess .gl.ks[data-loader-kind="waiting"] path',
    })).side.phase;
    await page.waitForTimeout(450);
    const stillPausedPhase = (await readPhases(page, {
      side: '.sess .gl.ks[data-loader-kind="waiting"] path',
    })).side.phase;
    const pausedDrift = Math.min(
      Math.abs(stillPausedPhase - pausedPhase),
      3400 - Math.abs(stillPausedPhase - pausedPhase),
    );
    assert.ok(pausedDrift < 5, `后台标签页隐藏期间动画应完全静止，实测漂移 ${pausedDrift}ms (from ${pausedPhase} to ${stillPausedPhase})`);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(120);
    await page.keyboard.press("Control+k");
    await page.locator('.pal .gl.ks[data-loader-kind="waiting"]').waitFor({ state: "visible" });
    const resumeSync = await readPhases(page, {
      side: '.sess .gl.ks[data-loader-kind="waiting"] path',
      pal: '.pal .gl.ks[data-loader-kind="waiting"] path',
    });
    const rawResumeDiff = Math.abs(resumeSync.side.phase - resumeSync.pal.phase);
    const resumeDiff = Math.min(rawResumeDiff, 3400 - rawResumeDiff);
    assert.ok(resumeDiff < 50, `从后台恢复后晚挂载 Loader 仍应同步，实测差值 ${resumeDiff}ms`);
    await page.keyboard.press("Escape");

    // Verify app reduce_motion toggle & OS prefers-reduced-motion
    await page.locator('button[aria-label="设置"]').click();
    await page.getByRole("tab", { name: "对话与交互" }).click();
    await page.getByRole("switch", { name: "减少动效" }).click();
    await page.waitForFunction(() => document.documentElement.classList.contains("nomotion"));
    const appReduced = await page.evaluate(() =>
      [...document.querySelectorAll(".gl.ks path")].map((p) => [
        getComputedStyle(p).animationName,
        getComputedStyle(p).strokeDashoffset,
      ]),
    );
    assert.ok(appReduced.length > 0);
    assert.ok(appReduced.every(([name, off]) => name === "none" && off === "0px"), "nomotion 下应显示完整静态笔画");
    await page.getByRole("switch", { name: "减少动效" }).click();
    await page.waitForFunction(() => !document.documentElement.classList.contains("nomotion"));
    // Verify toggling nomotion off re-syncs all looping loaders together
    await page.waitForTimeout(300);
    await page.keyboard.press("Control+k");
    await page.locator('.pal .gl.ks[data-loader-kind="waiting"]').waitFor({ state: "visible" });
    const afterNoMotionSync = await readPhases(page, {
      side: '.sess .gl.ks[data-loader-kind="waiting"] path',
      pal: '.pal .gl.ks[data-loader-kind="waiting"] path',
    });
    const afterNoMotionDiff = Math.min(
      Math.abs(afterNoMotionSync.side.phase - afterNoMotionSync.pal.phase),
      3400 - Math.abs(afterNoMotionSync.side.phase - afterNoMotionSync.pal.phase),
    );
    assert.ok(afterNoMotionDiff < 50, `关闭减少动效后晚挂载 Loader 仍应同步，实测差值 ${afterNoMotionDiff}ms`);
    await page.keyboard.press("Escape");

    await page.emulateMedia({ reducedMotion: "reduce" });
    const osReduced = await page.evaluate(() =>
      [...document.querySelectorAll(".gl.ks path")].map((p) => [
        getComputedStyle(p).animationName,
        getComputedStyle(p).strokeDashoffset,
      ]),
    );
    assert.ok(osReduced.every(([name, off]) => name === "none" && off === "0px"), "系统减少动态效果下应显示完整静态笔画");

    // New session loader (78px thinking) & Review empty state (52px done)
    await page.locator(".sess").nth(1).click();
    await page.getByRole("button", { name: /审阅/ }).first().click().catch(async () => {
      await page.keyboard.press("Control+Shift+b");
    });
    await page.keyboard.press("Control+n");
    await page.locator('#v-new .nmark .gl.ks[data-loader-kind="thinking"]').waitFor({ state: "visible" });
    const newMarkSize = await page.locator('#v-new .nmark .gl.ks').boundingBox();
    assert.equal(newMarkSize.width, 78);
    assert.equal(newMarkSize.height, 78);

    // Light/dark × 1440/1100 app vs prototype screenshots (with reduced motion for crisp stroke comparison)
    const protoPage = await context.newPage();
    await protoPage.route(/^https?:/, (route) => route.abort());
    await protoPage.emulateMedia({ reducedMotion: "reduce" });
    await protoPage.goto(pathToFileURL(path.join(ROOT, "design/prototype.html")).href);

    await page.locator(".sess").first().click();
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await protoPage.setViewportSize({ width, height: 900 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => {
          localStorage.setItem("sonnet-theme", t);
        }, theme);
        await page.goto(dist.url, { waitUntil: "networkidle" });
        await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(180);
        await page.screenshot({ path: path.join(OUT, `app-${theme}-${width}.png`) });

        await protoPage.evaluate(async (t) => {
          window.setTheme(t);
          await document.fonts.ready;
        }, theme);
        await protoPage.waitForTimeout(120);
        await protoPage.screenshot({ path: path.join(OUT, `proto-${theme}-${width}.png`) });
      }
    }

    // 2. Gallery: all 11 kinds + turnColor + late-mount sync + non-replay on rerender
    const gPage = await context.newPage();
    gPage.on("pageerror", (e) => {
      console.error("gallery pageerror:", e.message);
      errors.push(`gallery pageerror: ${e.message}`);
    });
    gPage.on("console", (m) => {
      if (m.type() === "error") {
        console.error("gallery console.error:", m.text());
        errors.push(`gallery console.error: ${m.text()}`);
      }
    });
    await gPage.emulateMedia({ reducedMotion: "no-preference" });
    await gPage.setViewportSize({ width: 900, height: 520 });
    await gPage.goto(gallery.url, { waitUntil: "networkidle" });
    await gPage.waitForTimeout(900);

    // Check done/failed finished once and don't replay on rerender
    const beforeRerender = await gPage.evaluate(() =>
      ["done", "failed"].map((k) => {
        const anim = document.querySelector(`.gl.ks[data-loader-kind="${k}"] path`)?.getAnimations()?.[0];
        return { k, state: anim?.playState, currentTime: anim?.currentTime };
      }),
    );
    await gPage.locator("#rerender").click();
    await gPage.waitForTimeout(60);
    const afterRerender = await gPage.evaluate(() =>
      ["done", "failed"].map((k) => {
        const anim = document.querySelector(`.gl.ks[data-loader-kind="${k}"] path`)?.getAnimations()?.[0];
        return { k, state: anim?.playState, currentTime: anim?.currentTime };
      }),
    );
    for (let i = 0; i < beforeRerender.length; i++) {
      assert.equal(beforeRerender[i].state, "finished");
      assert.equal(afterRerender[i].state, "finished", `${beforeRerender[i].k} 重渲染后不应重播`);
    }

    // Late mount sync across different kinds (sonnet & waiting vs thinking)
    await gPage.locator("#mount-late").click();
    await gPage.locator("#late-host").waitFor({ state: "visible" });
    const gSync = await readPhases(gPage, {
      thinking: '.gl.ks[data-loader-kind="thinking"] path',
      sonnet: '#late-host .gl.ks[data-loader-kind="sonnet"] path',
      waiting: '#late-host .gl.ks[data-loader-kind="waiting"] path',
    });
    for (const key of ["sonnet", "waiting"]) {
      const raw = Math.abs(gSync.thinking.phase - gSync[key].phase);
      const diff = Math.min(raw, 3400 - raw);
      assert.ok(diff < 50, `gallery thinking 与晚挂载 ${key} 相位差应 <50ms，实测 ${diff}ms`);
    }

    // Verify turnColor override
    await gPage.locator("#turn-warn").click();
    const turnColor = await gPage.evaluate(() =>
      getComputedStyle(document.querySelector('.gl.ks[data-loader-kind="thinking"] path:last-child')).stroke,
    );
    assert.equal(turnColor, "rgb(214, 163, 90)", "accent 笔应跟随 --turn 自定义颜色");

    // Capture static gallery in dark & light
    await gPage.emulateMedia({ reducedMotion: "reduce" });
    for (const theme of ["dark", "light"]) {
      await gPage.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await gPage.waitForTimeout(80);
      await gPage.screenshot({ path: path.join(OUT, `gallery-${theme}.png`) });
    }

    console.log("loader verification passed:", {
      appPhaseDiffMs: Number(appPhaseDiff.toFixed(1)),
      resumeDiffMs: Number(resumeDiff.toFixed(1)),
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

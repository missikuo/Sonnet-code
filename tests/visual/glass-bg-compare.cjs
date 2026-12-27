const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const phase = args.find((a) => !a.startsWith("--")) || "before";
const noAssert = args.includes("--no-assert");

// 覆盖四主题（forest / parchment × light / dark）× 双背景（ascii / illustration）、
// 会话页与新任务页、窄窗、紧凑停靠窗、模拟 Mica 窗口玻璃、键盘焦点与设置插画预览。
const cases = [
  // 会话页（含中英数字与代码路径混排）
  { tag: "forest-light-ascii", view: "session", palette: "forest", theme: "light", kind: "ascii", glass: true },
  { tag: "forest-dark-ascii", view: "session", palette: "forest", theme: "dark", kind: "ascii", glass: true },
  { tag: "forest-light-illus", view: "session", palette: "forest", theme: "light", kind: "illustration", glass: true },
  { tag: "forest-dark-illus", view: "session", palette: "forest", theme: "dark", kind: "illustration", glass: true },
  { tag: "parchment-light-ascii", view: "session", palette: "parchment", theme: "light", kind: "ascii", glass: true },
  { tag: "parchment-dark-ascii", view: "session", palette: "parchment", theme: "dark", kind: "ascii", glass: true },
  { tag: "parchment-light-illus", view: "session", palette: "parchment", theme: "light", kind: "illustration", glass: true },
  { tag: "parchment-dark-illus", view: "session", palette: "parchment", theme: "dark", kind: "illustration", glass: true },
  { tag: "forest-light-solid", view: "session", palette: "forest", theme: "light", kind: "ascii", glass: false },

  // 新任务页（四主题 × 双背景）
  { tag: "new-forest-light-ascii", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true },
  { tag: "new-forest-dark-ascii", view: "new", palette: "forest", theme: "dark", kind: "ascii", glass: true },
  { tag: "new-forest-light-illus", view: "new", palette: "forest", theme: "light", kind: "illustration", glass: true },
  { tag: "new-forest-dark-illus", view: "new", palette: "forest", theme: "dark", kind: "illustration", glass: true },
  { tag: "new-parchment-light-ascii", view: "new", palette: "parchment", theme: "light", kind: "ascii", glass: true },
  { tag: "new-parchment-dark-ascii", view: "new", palette: "parchment", theme: "dark", kind: "ascii", glass: true },
  { tag: "new-parchment-light-illus", view: "new", palette: "parchment", theme: "light", kind: "illustration", glass: true },
  { tag: "new-parchment-dark-illus", view: "new", palette: "parchment", theme: "dark", kind: "illustration", glass: true },

  // 窄窗、紧凑停靠窗与矮窗
  { tag: "compact-new-forest-light-ascii", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true, viewport: { width: 1024, height: 720 } },
  { tag: "compact-new-forest-dark-ascii", view: "new", palette: "forest", theme: "dark", kind: "ascii", glass: true, viewport: { width: 1024, height: 720 } },
  { tag: "short-new-forest-light-ascii", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true, viewport: { width: 1280, height: 640 } },
  { tag: "narrow-new-forest-light-ascii", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true, viewport: { width: 600, height: 760 } },
  { tag: "narrow-new-parchment-light-illus", view: "new", palette: "parchment", theme: "light", kind: "illustration", glass: true, viewport: { width: 600, height: 760 } },

  // 模拟 Windows Mica 窗口玻璃 + 暗草地壁纸（data-window-glass="on", data-bg="none"）
  { tag: "mica-new-forest-light", view: "new", palette: "forest", theme: "light", kind: "none", glass: true, micaDarkWallpaper: true },
  { tag: "mica-new-parchment-light", view: "new", palette: "parchment", theme: "light", kind: "none", glass: true, micaDarkWallpaper: true },

  // 暗帧草地压力测试（强制 .ascii-bg 为暗草色，校验最坏情况侧栏底部边缘与文字对比度）
  { tag: "stress-darkgrass-new-forest-light", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true, darkGrassStress: true },
  { tag: "stress-darkgrass-new-parchment-light", view: "new", palette: "parchment", theme: "light", kind: "ascii", glass: true, darkGrassStress: true },

  // 键盘焦点（.starts button）
  { tag: "focus-new-forest-light-ascii", view: "new", palette: "forest", theme: "light", kind: "ascii", glass: true, focusStarts: true },
  { tag: "focus-new-parchment-dark-illus", view: "new", palette: "parchment", theme: "dark", kind: "illustration", glass: true, focusStarts: true },

  // 设置 → 外观 → 内置默认插画预览
  { tag: "settings-illus-light", view: "settings-illus", palette: "forest", theme: "light", kind: "illustration", glass: true },
  { tag: "settings-illus-dark", view: "settings-illus", palette: "forest", theme: "dark", kind: "illustration", glass: true },

  // 三栏等高悬浮圆角卡（打开右栏变更页，校验 .side/.mainc/.insp 顶底齐平与 提交 [Ctrl Enter] 键帽对比度）
  { tag: "panes-forest-light-ascii", view: "session-insp", palette: "forest", theme: "light", kind: "ascii", glass: true },
  { tag: "panes-forest-dark-illus", view: "session-insp", palette: "forest", theme: "dark", kind: "illustration", glass: true },
  { tag: "panes-parchment-light-illus", view: "session-insp", palette: "parchment", theme: "light", kind: "illustration", glass: true },
  { tag: "panes-parchment-dark-ascii", view: "session-insp", palette: "parchment", theme: "dark", kind: "ascii", glass: true },
];

function parseColor(str) {
  if (!str) return null;
  const srgb = str.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
  if (srgb) {
    return {
      r: parseFloat(srgb[1]) * 255,
      g: parseFloat(srgb[2]) * 255,
      b: parseFloat(srgb[3]) * 255,
      a: srgb[4] === undefined ? 1 : parseFloat(srgb[4]),
    };
  }
  const rgba = str.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/);
  if (rgba) {
    return {
      r: parseFloat(rgba[1]),
      g: parseFloat(rgba[2]),
      b: parseFloat(rgba[3]),
      a: rgba[4] === undefined ? 1 : parseFloat(rgba[4]),
    };
  }
  return null;
}

function relLum(rgb) {
  const ch = [rgb.r, rgb.g, rgb.b].map((v) => {
    const s = Math.max(0, Math.min(255, v)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(fg, bg) {
  const l1 = relLum(fg);
  const l2 = relLum(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * 在空白 helper 页面里解码 Playwright screenshot PNG，测量：
 * 1. 侧栏底部 .side-art 上沿与下沿区域内（避开左侧奔马与文字，取空白左列）逐行平均亮度跳变；
 * 2. 各关键文字元素背后的真实合成背景像素（采样矩形外环/上下边缘中位色）。
 */
async function analyzeScreenshot(helperPage, pngBuffer, probe) {
  const b64 = pngBuffer.toString("base64");
  return helperPage.evaluate(
    async ({ b64, probe }) => {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = "data:image/png;base64," + b64;
      });
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      const lumAt = (x, y) => {
        const ix = Math.max(0, Math.min(c.width - 1, Math.round(x)));
        const iy = Math.max(0, Math.min(c.height - 1, Math.round(y)));
        const idx = (iy * c.width + ix) * 4;
        return 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
      };
      const pxAt = (x, y) => {
        const ix = Math.max(0, Math.min(c.width - 1, Math.round(x)));
        const iy = Math.max(0, Math.min(c.height - 1, Math.round(y)));
        const idx = (iy * c.width + ix) * 4;
        return [data[idx], data[idx + 1], data[idx + 2]];
      };
      const medianRgb = (samples) => {
        if (!samples.length) return null;
        const rs = samples.map((s) => s[0]).sort((a, b) => a - b);
        const gs = samples.map((s) => s[1]).sort((a, b) => a - b);
        const bs = samples.map((s) => s[2]).sort((a, b) => a - b);
        const mid = Math.floor(samples.length / 2);
        return { r: rs[mid], g: gs[mid], b: bs[mid] };
      };

      let sideArtEdge = null;
      if (probe.sideArt && probe.side) {
        const sa = probe.sideArt;
        // 采样区域：侧栏宽度 6%..28% 的纯净背景带（避开左边框、右侧树枝与小马所在下半段上方边缘），
        // 扫描 img 顶边和 container 顶边上下各 16px 的单行平均亮度差，同时扫描整段侧栏底部空白带。
        const x0 = Math.round(probe.side.left + probe.side.width * 0.06);
        const x1 = Math.round(probe.side.left + probe.side.width * 0.26);
        const rowMeanLum = (y) => {
          let sum = 0;
          let n = 0;
          for (let x = x0; x <= x1; x += 2) {
            sum += lumAt(x, y);
            n += 1;
          }
          return n ? sum / n : 0;
        };
        const imgTop = Math.round(probe.sideImg ? probe.sideImg.top : sa.top);
        const imgH = probe.sideImg ? probe.sideImg.height : sa.height;
        const scanTop = Math.max(
          probe.side.top + 8,
          Math.round(imgTop - 10),
          probe.lastSideRowBottom ? Math.round(probe.lastSideRowBottom + 6) : 0,
        );
        // 上半区左列（避开底部小马本体与右侧枝条），专门捕获任何背景白矩形顶边水平断层
        const scanBot = Math.min(
          probe.side.bottom - 56,
          Math.round(imgTop + imgH * 0.58),
        );
        let maxJump = 0;
        let maxJumpY = -1;
        let maxJumpFrom = 0;
        let maxJumpTo = 0;
        if (scanBot > scanTop) {
          let prev = rowMeanLum(scanTop);
          for (let y = scanTop + 1; y <= scanBot; y += 1) {
            const cur = rowMeanLum(y);
            const diff = Math.abs(cur - prev);
            if (diff > maxJump) {
              maxJump = diff;
              maxJumpY = y;
              maxJumpFrom = prev;
              maxJumpTo = cur;
            }
            prev = cur;
          }
        }
        // 也单独检测整宽（8%..92%）在图片渲染顶边附近的水平线跳变（避开上方会话行文字）
        const wx0 = Math.round(probe.side.left + probe.side.width * 0.08);
        const wx1 = Math.round(probe.side.left + probe.side.width * 0.92);
        const wideMeanLum = (y) => {
          let sum = 0;
          let n = 0;
          for (let x = wx0; x <= wx1; x += 4) {
            sum += lumAt(x, y);
            n += 1;
          }
          return n ? sum / n : 0;
        };
        const sTop = Math.max(
          probe.side.top + 8,
          imgTop - 16,
          probe.lastSideRowBottom ? Math.round(probe.lastSideRowBottom + 6) : 0,
        );
        const sBot = Math.min(probe.side.bottom - 56, imgTop + 16);
        let wideTopMaxJump = 0;
        let wideTopJumpY = -1;
        if (sBot > sTop) {
          let wPrev = wideMeanLum(sTop);
          for (let y = sTop + 1; y <= sBot; y += 1) {
            const cur = wideMeanLum(y);
            const diff = Math.abs(cur - wPrev);
            if (diff > wideTopMaxJump) {
              wideTopMaxJump = diff;
              wideTopJumpY = y;
            }
            wPrev = cur;
          }
        }
        // 单独检查 .sfoot-wrap 顶边亮度跳变（相对上方 3px 的跳变）
        let sfootJump = null;
        if (probe.sfoot) {
          const fy = Math.round(probe.sfoot.top);
          const above = wideMeanLum(fy - 4);
          const line = wideMeanLum(fy);
          const below = wideMeanLum(fy + 4);
          sfootJump = { y: fy, above: +above.toFixed(1), line: +line.toFixed(1), below: +below.toFixed(1), deltaVsAbove: +(line - above).toFixed(1) };
        }
        sideArtEdge = {
          scanRange: [scanTop, scanBot],
          maxJump: +maxJump.toFixed(2),
          maxJumpY,
          maxJumpFrom: +maxJumpFrom.toFixed(1),
          maxJumpTo: +maxJumpTo.toFixed(1),
          wideTopMaxJump: +wideTopMaxJump.toFixed(2),
          wideTopJumpY,
          sfootJump,
        };
      }

      const bgSamples = {};
      for (const [k, rect] of Object.entries(probe.textRects || {})) {
        if (!rect || rect.width < 2 || rect.height < 2) continue;
        // 取文字行正上方 2..3px 与正下方 2..3px 的横向像素，避开文字笔画本身
        const pts = [];
        const yAbove = Math.max(0, Math.round(rect.top - 3));
        const yBelow = Math.min(c.height - 1, Math.round(rect.bottom + 3));
        const step = Math.max(2, Math.floor(rect.width / 16));
        for (let x = Math.round(rect.left + 4); x <= Math.round(rect.right - 4); x += step) {
          pts.push(pxAt(x, yAbove));
          pts.push(pxAt(x, yBelow));
        }
        // 如果是按钮等有自身背景的元素，改采内部空白边缘（上下内缘 3px 处）
        if (probe.innerSampleKeys.includes(k)) {
          const innerPts = [];
          const iy1 = Math.round(rect.top + 3);
          const iy2 = Math.round(rect.bottom - 3);
          for (let x = Math.round(rect.left + 6); x <= Math.round(rect.right - 6); x += step) {
            innerPts.push(pxAt(x, iy1));
            innerPts.push(pxAt(x, iy2));
          }
          bgSamples[k] = medianRgb(innerPts);
        } else {
          bgSamples[k] = medianRgb(pts);
        }
      }

      // 采样侧栏右边缘高光亮度（相对左侧 3px）
      let sideRightEdge = null;
      if (probe.side && probe.side.width > 40) {
        const rx = Math.round(probe.side.right - 1);
        const lx = Math.round(probe.side.right - 5);
        const ys = [];
        for (let y = Math.round(probe.side.top + 80); y <= Math.round(probe.side.bottom - 80); y += 20) {
          ys.push(lumAt(rx, y) - lumAt(lx, y));
        }
        ys.sort((a, b) => a - b);
        sideRightEdge = ys.length ? +ys[Math.floor(ys.length / 2)].toFixed(2) : null;
      }

      return { sideArtEdge, bgSamples, sideRightEdge };
    },
    { b64, probe },
  );
}

async function run() {
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "chrome",
    headless: true,
  });
  const out = path.resolve("test-results/glass-bg", phase);
  await fs.mkdir(out, { recursive: true });
  const errors = [];
  const failures = [];
  const metrics = [];
  const helperPage = await browser.newPage();

  try {
    for (const c of cases) {
      const viewport = c.viewport || { width: 1440, height: 900 };
      const p = await browser.newPage({ viewport });
      p.on("pageerror", (e) => errors.push(`${c.tag}: ${e.message}`));
      p.setDefaultTimeout(10000);
      await p.route("https://sonnet.test/**", (r) => {
        const pathname = new URL(r.request().url()).pathname;
        return r.fulfill({
          path: path.join("dist", pathname === "/" ? "index.html" : pathname),
        });
      });
      await p.addInitScript(
        ({ palette, kind, glass, view }) => {
          localStorage.setItem("sonnet:ascii-background", kind === "none" ? "0" : "1");
          localStorage.setItem("sonnet:background-kind", kind === "illustration" ? "illustration" : "ascii");
          localStorage.setItem(
            "sonnet:appearance",
            JSON.stringify({
              palette,
              glass,
              visualEffects: false,
              chatFont: "sans",
              chatSize: "md",
              chatWidth: "default",
            }),
          );
          if (view === "session-insp") {
            localStorage.setItem("sonnet:right-panel", JSON.stringify({ open: true, tabs: ["changes"], active: "changes" }));
          }
        },
        c,
      );
      await p.goto("https://sonnet.test/", { waitUntil: "load" });
      await p.locator(".app").waitFor({ state: "visible" });
      await p.evaluate(
        ({ palette, theme, micaDarkWallpaper, darkGrassStress }) => {
          document.documentElement.dataset.palette = palette;
          document.documentElement.dataset.theme = theme;
          if (micaDarkWallpaper) {
            document.documentElement.dataset.windowGlass = "on";
            // 模拟暗草地桌面壁纸在透明 WebView2 窗口后方透出的视觉环境
            const wall = document.createElement("div");
            wall.id = "__mica-sim";
            wall.style.cssText =
              "position:fixed;inset:0;z-index:-999;pointer-events:none;" +
              "background:linear-gradient(155deg,#2d3f31 0%,#3c5240 42%,#28392c 100%);";
            document.body.appendChild(wall);
          }
          if (darkGrassStress) {
            const bg = document.querySelector(".ascii-bg");
            if (bg) {
              bg.querySelectorAll("video,img").forEach((el) => (el.style.display = "none"));
              bg.style.background = "linear-gradient(180deg, #4b614e 0%, #3a4f3d 55%, #2f4031 100%)";
            }
          }
        },
        c,
      );

      if (c.view === "session" || c.view === "session-insp") {
        const sess = p.locator('#slist .sess[data-task-id$="0101"]').first();
        if (!(await sess.isVisible())) {
          await p.getByRole("button", { name: "展开侧边栏" }).click();
        }
        await sess.click();
        if (c.view === "session-insp") {
          await p.locator("#insp").waitFor({ state: "visible" });
        }
      } else if (c.view === "new") {
        const newBtn = p.locator('.nav button[aria-label="新任务"]');
        if (!(await newBtn.isVisible())) {
          await p.getByRole("button", { name: "展开侧边栏" }).click();
        }
        await newBtn.click();
        await p.locator("#v-new.show").waitFor({ state: "visible" });
        // 窄窗抽屉若未自动关闭，点击遮罩关闭回到主视图
        const shade = p.locator(".drawer-shade");
        if (await shade.isVisible().catch(() => false)) {
          await shade.click({ position: { x: 5, y: 5 }, force: true });
        }
      } else if (c.view === "settings-illus") {
        const gear = p.locator(".sfoot-bar .gearb");
        if (!(await gear.isVisible())) {
          await p.getByRole("button", { name: "展开侧边栏" }).click();
        }
        await gear.click();
        await p.locator(".set-nav-item", { hasText: "外观" }).click();
        await p.locator(".illus-defaults").waitFor({ state: "visible" });
        await p.locator(".illus-defaults").scrollIntoViewIfNeeded();
      }

      if (c.focusStarts) {
        // 用真实键盘 Tab 走到第一个 .starts button，触发 :focus-visible 焦点环
        const btn = p.locator("#v-new .starts button").first();
        await btn.scrollIntoViewIfNeeded();
        await btn.focus();
        // 再 Shift+Tab -> Tab 确保走键盘焦点路径
        await p.keyboard.press("Shift+Tab");
        await p.keyboard.press("Tab");
        await p.waitForTimeout(100);
      }

      // 等可见图片解码完成（带超时保护，避免被 display:none 的 lazy 图片阻塞）
      await p.evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll("img")).filter((img) => {
          const r = img.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        await Promise.all(
          imgs.map((img) =>
            img.complete
              ? Promise.resolve()
              : new Promise((res) => {
                  const timer = setTimeout(res, 1500);
                  const done = () => {
                    clearTimeout(timer);
                    res();
                  };
                  img.addEventListener("load", done, { once: true });
                  img.addEventListener("error", done, { once: true });
                }),
          ),
        );
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      await p.waitForTimeout(450);

      const probe = await p.evaluate(() => {
        const rectOf = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return null;
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const app = document.querySelector(".app");
        const mainc = document.querySelector(".mainc");
        const side = document.querySelector(".side");
        const sideVisible = side && getComputedStyle(side).display !== "none" && side.getBoundingClientRect().width > 20;
        const sideDocked = Boolean(sideVisible && side.getAttribute("role") !== "dialog");
        const insp = document.querySelector(".insp");
        const inspVisible = Boolean(insp && getComputedStyle(insp).display !== "none" && insp.getBoundingClientRect().width > 20);
        const sbh = sideDocked ? document.querySelector(".sbh") : null;
        const ihead = inspVisible ? document.querySelector(".ihead") : null;
        const commitBtn = inspVisible
          ? Array.from(document.querySelectorAll("#insp [data-slot="button"]")).find((b) => (b.textContent || "").includes("提交"))
          : null;
        const commitKbd = commitBtn ? commitBtn.querySelector("kbd") : null;
        const sideArt = sideVisible ? document.querySelector(".side-art") : null;
        const sideImg = sideArt ? sideArt.querySelector(".illus-img") : null;
        const sideArtVisible = Boolean(sideArt && getComputedStyle(sideArt).display !== "none" && sideArt.getBoundingClientRect().height > 0);
        const homePrintCount = document.querySelectorAll(".home-print").length;
        const newPage = document.querySelector("#v-new.show .newpage");
        const header = document.querySelector("header");
        const sfoot = sideVisible ? document.querySelector(".sfoot-wrap") : null;
        const sideRows = sideVisible ? Array.from(document.querySelectorAll("#slist .sess")) : [];
        const lastSideRowBottom = sideRows.length
          ? Math.max(...sideRows.map((el) => el.getBoundingClientRect().bottom))
          : 0;
        const startsBtn = document.querySelector("#v-new.show .starts button:not(.starts-note)");
        const composer = document.querySelector("#v-new.show .composer");
        const szText = sideVisible ? document.querySelector(".szone .sz-t") : null;
        const sgrpText = sideVisible ? document.querySelector("#slist .sgrp-head > span:first-child") : null;
        const sgrpEmpty = sideVisible ? document.querySelector("#slist .sgrp-empty") : null;
        const noptsBtn = document.querySelector("#v-new.show .nopts [data-slot="button"]");
        const cutoutCards = Array.from(document.querySelectorAll(".illus-defaults .illus-default-card")).map((card) => ({
          tag: card.querySelector(".illus-default-tag")?.textContent?.trim() || "",
          isCutout: card.querySelector(".illus-def-frame")?.classList.contains("is-cutout") || false,
        }));
        const focusedEl = document.activeElement;

        const textRects = {};
        const textColors = {};
        const innerSampleKeys = ["noptsBtn", "startsBtn"];
        if (szText) {
          textRects.szText = rectOf(szText);
          textColors.szText = getComputedStyle(szText).color;
        }
        if (sgrpText) {
          textRects.sgrpText = rectOf(sgrpText);
          textColors.sgrpText = getComputedStyle(sgrpText).color;
        }
        if (sgrpEmpty) {
          textRects.sgrpEmpty = rectOf(sgrpEmpty);
          textColors.sgrpEmpty = getComputedStyle(sgrpEmpty).color;
        }
        if (noptsBtn) {
          textRects.noptsBtn = rectOf(noptsBtn);
          textColors.noptsBtn = getComputedStyle(noptsBtn).color;
        }
        if (startsBtn) {
          textRects.startsBtn = rectOf(startsBtn);
          textColors.startsBtn = getComputedStyle(startsBtn).color;
        }

        return {
          dataBg: app?.getAttribute("data-bg") ?? null,
          asciiMounted: Boolean(document.querySelector(".ascii-bg")),
          illusMounted: Boolean(document.querySelector(".illus-bg")),
          maincBg: mainc ? getComputedStyle(mainc).backgroundColor : null,
          maincBlur: mainc ? getComputedStyle(mainc).backdropFilter : null,
          sideBg: sideVisible ? getComputedStyle(side).backgroundColor : null,
          sideBlur: sideVisible ? getComputedStyle(side).backdropFilter : null,
          sideShadow: sideVisible ? getComputedStyle(side).boxShadow : null,
          headerBorderBottom: header ? getComputedStyle(header).borderBottomColor : null,
          sfootBorderTop: sfoot ? getComputedStyle(sfoot).borderTopColor : null,
          sideArtBlend: sideArt ? getComputedStyle(sideArt).mixBlendMode : null,
          sideArtDefault: sideArt ? sideArt.hasAttribute("data-default") : null,
          sideArtVisible,
          sideArtHeight: sideArtVisible ? Math.round(sideArt.getBoundingClientRect().height) : 0,
          sideArtRatio: sideVisible && sideArtVisible ? +(sideArt.getBoundingClientRect().height / side.getBoundingClientRect().height).toFixed(3) : 0,
          homePrintCount,
          newPageCenterDelta: newPage && mainc
            ? +((newPage.getBoundingClientRect().left + newPage.getBoundingClientRect().width / 2) - (mainc.getBoundingClientRect().left + mainc.getBoundingClientRect().width / 2)).toFixed(1)
            : null,
          sideArtMask: sideArt ? getComputedStyle(sideArt).maskImage : null,
          sideImgFilter: sideImg ? getComputedStyle(sideImg).filter : null,
          sideImgMask: sideImg ? getComputedStyle(sideImg).maskImage : null,
          startsBg: startsBtn ? getComputedStyle(startsBtn).backgroundColor : null,
          startsBlur: startsBtn ? getComputedStyle(startsBtn).backdropFilter : null,
          startsBorder: startsBtn ? getComputedStyle(startsBtn).borderColor : null,
          composerBg: composer ? getComputedStyle(composer).backgroundColor : null,
          focusRing: focusedEl && focusedEl.matches(".starts button")
            ? { outlineStyle: getComputedStyle(focusedEl).outlineStyle, outlineWidth: getComputedStyle(focusedEl).outlineWidth, outlineColor: getComputedStyle(focusedEl).outlineColor, isFocusVisible: focusedEl.matches(":focus-visible") }
            : null,
          side: sideVisible ? rectOf(side) : null,
          sideDocked,
          sideRadius: sideDocked ? getComputedStyle(side).borderTopLeftRadius : null,
          mainc: rectOf(mainc),
          maincRadius: mainc ? getComputedStyle(mainc).borderTopLeftRadius : null,
          insp: inspVisible ? rectOf(insp) : null,
          inspRadius: inspVisible ? getComputedStyle(insp).borderTopLeftRadius : null,
          sbh: rectOf(sbh),
          header: rectOf(header),
          ihead: rectOf(ihead),
          commitKbd: commitBtn && commitKbd
            ? {
                btnBg: getComputedStyle(commitBtn).backgroundColor,
                kbdBg: getComputedStyle(commitKbd).backgroundColor,
                kbdColor: getComputedStyle(commitKbd).color,
                kbdOpacity: parseFloat(getComputedStyle(commitKbd).opacity || "1"),
              }
            : null,
          sideArt: rectOf(sideArt),
          sideImg: rectOf(sideImg),
          sfoot: rectOf(sfoot),
          lastSideRowBottom,
          textRects,
          textColors,
          innerSampleKeys,
          cutoutCards,
        };
      });

      const pngPath = path.join(out, `${c.tag}.png`);
      const pngBuffer = await p.screenshot({
        path: pngPath,
        animations: "disabled",
      });
      const imgMetrics = await analyzeScreenshot(helperPage, pngBuffer, probe);

      // 计算对比度
      const contrast = {};
      for (const [k, fgStr] of Object.entries(probe.textColors)) {
        const fg = parseColor(fgStr);
        const bg = imgMetrics.bgSamples[k];
        if (fg && bg) {
          contrast[k] = +contrastRatio(fg, bg).toFixed(2);
        }
      }
      if (probe.commitKbd) {
        const priBg = parseColor(probe.commitKbd.btnBg);
        const kBg = parseColor(probe.commitKbd.kbdBg);
        const kFg = parseColor(probe.commitKbd.kbdColor);
        if (priBg && kBg && kFg) {
          const blendRgb = (top, bot, alpha) => ({
            r: top.r * alpha + bot.r * (1 - alpha),
            g: top.g * alpha + bot.g * (1 - alpha),
            b: top.b * alpha + bot.b * (1 - alpha),
            a: 1,
          });
          const effBg = blendRgb(kBg, priBg, kBg.a ?? 1);
          const effFg = blendRgb(kFg, effBg, (kFg.a ?? 1) * (probe.commitKbd.kbdOpacity ?? 1));
          contrast.commitKbd = +contrastRatio(effFg, effBg).toFixed(2);
        }
      }

      const item = {
        tag: c.tag,
        dataBg: probe.dataBg,
        homePrintCount: probe.homePrintCount,
        newPageCenterDelta: probe.newPageCenterDelta,
        sideArtVisible: probe.sideArtVisible,
        sideArtHeight: probe.sideArtHeight,
        sideArtRatio: probe.sideArtRatio,
        sideArtBlend: probe.sideArtBlend,
        sideImgFilter: probe.sideImgFilter,
        sideBg: probe.sideBg,
        maincBg: probe.maincBg,
        headerBorderBottom: probe.headerBorderBottom,
        sfootBorderTop: probe.sfootBorderTop,
        sideShadow: probe.sideShadow,
        startsBg: probe.startsBg,
        startsBlur: probe.startsBlur,
        composerBg: probe.composerBg,
        focusRing: probe.focusRing,
        sideArtEdge: imgMetrics.sideArtEdge,
        sideRightEdgeLumDelta: imgMetrics.sideRightEdge,
        contrast,
        cutoutCards: c.view === "settings-illus" ? probe.cutoutCards : undefined,
      };
      metrics.push(item);

      // 断言（--no-assert 用于采集修改前基线）
      if (!noAssert) {
        if (probe.homePrintCount !== 0) {
          failures.push(`${c.tag}: expected 0 .home-print elements, got ${probe.homePrintCount}`);
        }
        if (probe.newPageCenterDelta !== null && Math.abs(probe.newPageCenterDelta) > 2) {
          failures.push(`${c.tag}: .newpage not centered inside .mainc (delta=${probe.newPageCenterDelta}px)`);
        }
        if (c.viewport && c.viewport.height <= 650 && probe.sideArtVisible) {
          failures.push(`${c.tag}: .side-art should be hidden at viewport height ${c.viewport.height}`);
        }
        if (c.viewport && c.viewport.width <= 600 && probe.sideArtVisible) {
          failures.push(`${c.tag}: .side-art should be hidden in narrow drawer`);
        }
        if (!c.viewport && probe.sideArtDefault && probe.sideArtVisible && c.view !== "settings-illus") {
          if (probe.sideArtHeight < 420 || probe.sideArtRatio < 0.5) {
            failures.push(`${c.tag}: default .side-art too small (${probe.sideArtHeight}px, ${(probe.sideArtRatio * 100).toFixed(1)}%)`);
          }
        }
        if (probe.sideArtDefault) {
          if (probe.sideArtBlend !== "normal") {
            failures.push(`${c.tag}: default .side-art mix-blend-mode=${probe.sideArtBlend}, expected normal`);
          }
          if (probe.sideImgFilter !== "none") {
            failures.push(`${c.tag}: default .side-art .illus-img filter=${probe.sideImgFilter}, expected none`);
          }
        }
        // 侧栏底部无硬边亮度突变（允许极柔和的枝条抗锯齿梯度，禁止白矩形水平断层）
        if (
          c.theme === "light" &&
          c.glass &&
          imgMetrics.sideArtEdge &&
          c.view !== "settings-illus" &&
          c.kind !== "none"
        ) {
          if (imgMetrics.sideArtEdge.maxJump > 6) {
            failures.push(
              `${c.tag}: sidebar bottom hard edge jump=${imgMetrics.sideArtEdge.maxJump} at y=${imgMetrics.sideArtEdge.maxJumpY} (${imgMetrics.sideArtEdge.maxJumpFrom} -> ${imgMetrics.sideArtEdge.maxJumpTo})`,
            );
          }
          if (imgMetrics.sideArtEdge.wideTopMaxJump > 6) {
            failures.push(
              `${c.tag}: sidebar image top hard horizontal jump=${imgMetrics.sideArtEdge.wideTopMaxJump} at y=${imgMetrics.sideArtEdge.wideTopJumpY}`,
            );
          }
        }
        // .sfoot-wrap 顶边不得出现刺眼亮白线（相对于上方 4px 的正亮度突变 > 14）
        if (
          c.theme === "light" &&
          c.glass &&
          imgMetrics.sideArtEdge?.sfootJump &&
          c.view !== "settings-illus"
        ) {
          if (imgMetrics.sideArtEdge.sfootJump.deltaVsAbove > 14) {
            failures.push(
              `${c.tag}: .sfoot-wrap top border too bright deltaVsAbove=${imgMetrics.sideArtEdge.sfootJump.deltaVsAbove}`,
            );
          }
        }
        // 三栏悬浮等高圆角卡齐平断言（跳过设置弹窗遮罩与窄窗抽屉）
        if (probe.sideDocked && probe.side && probe.mainc && c.view !== "settings-illus") {
          const topDiff = Math.abs(probe.side.top - probe.mainc.top);
          const botDiff = Math.abs(probe.side.bottom - probe.mainc.bottom);
          const gap = Math.abs((probe.mainc.left - probe.side.right) - 6);
          if (topDiff > 0.5 || botDiff > 0.5) {
            failures.push(`${c.tag}: .side/.mainc not equal height (topDiff=${topDiff.toFixed(1)}, botDiff=${botDiff.toFixed(1)})`);
          }
          if (gap > 0.5) {
            failures.push(`${c.tag}: .side/.mainc gap expected 6px, got ${(probe.mainc.left - probe.side.right).toFixed(1)}px`);
          }
          if (probe.sideRadius !== probe.maincRadius) {
            failures.push(`${c.tag}: .side radius ${probe.sideRadius} !== .mainc radius ${probe.maincRadius}`);
          }
          if (probe.sbh && probe.header) {
            const hTopDiff = Math.abs(probe.sbh.top - probe.header.top);
            const hHDiff = Math.abs(probe.sbh.height - probe.header.height);
            if (hTopDiff > 0.5 || hHDiff > 0.5) {
              failures.push(`${c.tag}: .sbh/header misaligned (topDiff=${hTopDiff.toFixed(1)}, hDiff=${hHDiff.toFixed(1)})`);
            }
          }
        }
        if (probe.insp && probe.mainc && c.view !== "settings-illus") {
          const topDiff = Math.abs(probe.insp.top - probe.mainc.top);
          const botDiff = Math.abs(probe.insp.bottom - probe.mainc.bottom);
          const gap = Math.abs((probe.insp.left - probe.mainc.right) - 6);
          if (topDiff > 0.5 || botDiff > 0.5) {
            failures.push(`${c.tag}: .insp/.mainc not equal height (topDiff=${topDiff.toFixed(1)}, botDiff=${botDiff.toFixed(1)})`);
          }
          if (gap > 0.5) {
            failures.push(`${c.tag}: .insp/.mainc gap expected 6px, got ${(probe.insp.left - probe.mainc.right).toFixed(1)}px`);
          }
          if (probe.inspRadius !== probe.maincRadius) {
            failures.push(`${c.tag}: .insp radius ${probe.inspRadius} !== .mainc radius ${probe.maincRadius}`);
          }
          if (probe.ihead && probe.header) {
            const hTopDiff = Math.abs(probe.ihead.top - probe.header.top);
            const hHDiff = Math.abs(probe.ihead.height - probe.header.height);
            if (hTopDiff > 0.5 || hHDiff > 0.5) {
              failures.push(`${c.tag}: .ihead/header misaligned (topDiff=${hTopDiff.toFixed(1)}, hDiff=${hHDiff.toFixed(1)})`);
            }
          }
        }
        if (contrast.commitKbd !== undefined && contrast.commitKbd < 4.5) {
          failures.push(`${c.tag}: commit button kbd contrast ${contrast.commitKbd}:1 < 4.5:1`);
        }
        // 关键文字对比度：严禁 < 3.0，浅色玻璃/压力测试目标 >= 4.5（跳过模态遮罩覆盖下的侧栏采样）
        if (c.view !== "settings-illus") {
          for (const [k, ratio] of Object.entries(contrast)) {
            if (ratio < 3.0) {
              failures.push(`${c.tag}: ${k} contrast ${ratio}:1 < 3.0:1`);
            } else if (
              (k === "szText" || ((c.darkGrassStress || c.micaDarkWallpaper) && (k === "sgrpText" || k === "noptsBtn"))) &&
              ratio < 4.5
            ) {
              failures.push(`${c.tag}: ${k} contrast ${ratio}:1 < 4.5:1`);
            }
          }
        }
        // .starts button 不得逐按钮开 backdrop-filter
        if (probe.startsBlur && probe.startsBlur !== "none") {
          failures.push(`${c.tag}: .starts button must not use backdrop-filter (got ${probe.startsBlur})`);
        }
        // 键盘焦点环必须清晰可见
        if (c.focusStarts) {
          if (!probe.focusRing || !probe.focusRing.isFocusVisible || probe.focusRing.outlineStyle === "none") {
            failures.push(`${c.tag}: keyboard focus ring missing on .starts button (${JSON.stringify(probe.focusRing)})`);
          }
        }
        // 设置预览：内置侧栏图现为透明底，cutout 标记应为 true
        if (c.view === "settings-illus") {
          const sideCard = probe.cutoutCards.find((x) => x.tag === "侧栏");
          if (!sideCard || !sideCard.isCutout) {
            failures.push(`${c.tag}: settings sidebar default card should have is-cutout=true`);
          }
        }
      }

      await p.close();
    }

    if (errors.length) throw new Error(`Page errors: ${errors.join("; ")}`);
    console.log(JSON.stringify({ phase, noAssert, failureCount: failures.length, failures, metrics }, null, 2));
    if (!noAssert && failures.length) {
      throw new Error(`Visual assertions failed (${failures.length}):\n- ${failures.join("\n- ")}`);
    }
  } finally {
    await helperPage.close();
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

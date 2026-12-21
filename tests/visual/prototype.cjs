const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const source = path.resolve(__dirname, "../../design/prototype.html");
const output = path.resolve(__dirname, "../../test-results/prototype-v13");
const sourceHash =
  "fb28e643875757b3071a3735c9dd9be45d8d6dd54f63a2863758fe7879255835";
const themes = ["dark", "light"];
const sizes = [1440, 1100, 1099, 1279, 1280, 1640, 1641];

async function capture(page, width, theme, name, selector) {
  const region = page.locator(selector).first();
  await region.waitFor({ state: "visible", timeout: 4000 });
  await page.screenshot({
    path: path.join(output, `${width}-${theme}-${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
  return region.boundingBox();
}

async function scene(page, width, theme) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(pathToFileURL(source).href);
  await page.waitForFunction(
    () => document.querySelector("video")?.readyState >= 2,
  );
  const video = await page.evaluate(async (theme) => {
    window.setTheme(theme);
    await document.fonts.ready;
    const bg = document.querySelector("video");
    bg.pause();
    await new Promise((resolve) => {
      bg.addEventListener("seeked", resolve, { once: true });
      bg.currentTime = 1;
    });
    return [bg.videoWidth, bg.videoHeight, bg.duration];
  }, theme);
  assert.deepEqual(video, [1440, 900, 8]);
  const boxes = {};
  const snap = async (name, selector) => {
    boxes[name] = await capture(page, width, theme, name, selector);
  };
  await snap("work", "#w-head");
  const metrics = await page.evaluate(() =>
    Object.fromEntries(
      ["header", "#side", "#status", "#w-head", "#composer", "#dcard"].map(
        (key) => {
          const { x, y, width, height } = document
            .querySelector(key)
            .getBoundingClientRect();
          return [key, { x, y, width, height }];
        },
      ),
    ),
  );
  assert.equal(metrics.header.height, 40);
  assert.equal(metrics["#status"].height, 30);
  assert.equal(metrics["#side"].width, width < 1100 ? 60 : 224);
  assert.equal(metrics["#dcard"].width, width < 1280 ? 0 : 268);
  assert.ok(metrics["#composer"].width <= 720);
  assert.equal(metrics["#composer"].x, metrics["#w-head"].x);
  if (width === 1440 || width === 1100) {
    await page.keyboard.press("Control+k");
    await snap("palette", "#pal");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+b");
    await snap("changes", "#insp");
    assert.equal(boxes.changes.width, 290);
    await page.locator('#insp [data-k="cp"]').click();
    await snap("checkpoints", "#insp .ipane");
    await page.locator('#insp [data-k="hist"]').click();
    await snap("commits", "#insp .ipane");
    await page.keyboard.press("Control+Shift+b");
    await page.locator('#w-head [data-act="toggleCode"]').click();
    await snap("code", "#rc-code");
    await page.locator('#rc-code [data-act="closeCode"]').click();
    await page.keyboard.press("Control+Backquote");
    await snap("terminal", "#term");
    await page.keyboard.press("Control+Backquote");
    for (const view of [
      "review",
      "board",
      "inbox",
      "notes",
      "auto",
      "usage",
      "settings",
    ]) {
      await page.evaluate((view) => window.go(view), view);
      await snap(view, `#v-${view}`);
      if (view === "review") {
        await page.locator('[data-act="rmode"][data-k="1"]').click();
        await snap("side-by-side", "#dpane.sbsmode");
      }
      if (view === "usage") {
        for (const tab of ["cost", "token"]) {
          await page.locator(`[data-act="utab"][data-k="${tab}"]`).click();
          await snap(tab, "#uchart");
        }
      }
    }
    await page.keyboard.press("Control+n");
    await snap("new", "#v-new");
    await page.evaluate(() => window.demo("fail"));
    await snap("failure", "#v-fail");
    await page.evaluate(() => window.demo("onboard"));
    await snap("onboarding", "#onboard");
  }
  return { width, theme, metrics, boxes };
}

async function main() {
  assert.equal(
    createHash("sha256")
      .update(await readFile(source))
      .digest("hex"),
    sourceHash,
  );
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({
      reducedMotion: "reduce",
      locale: "zh-CN",
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:/, (route) => route.abort());
    await page.clock.setFixedTime(new Date("2026-01-15T14:32:00+08:00"));
    const captures = [];
    for (const width of sizes) {
      for (const theme of themes)
        captures.push(await scene(page, width, theme));
    }
    assert.deepEqual(errors, []);
    const record = { sourceHash, browser: browser.version(), captures };
    await writeFile(
      path.join(output, "geometry.json"),
      JSON.stringify(record, null, 2),
    );
    console.log(
      "原型截图:",
      captures.reduce((n, scene) => n + Object.keys(scene.boxes).length, 0),
      output,
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

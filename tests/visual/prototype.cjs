const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const source = path.resolve(__dirname, "../../design/prototype.html");
const output = path.resolve(__dirname, "../../test-results/prototype");
const sourceHash =
  "4d47bfa91cd0cb0ca44ff158b9e1ffb34ce0286af11eb3f4d78b210aac33aaad";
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
  const canvas = await page.evaluate(async (theme) => {
    window.setTheme(theme);
    await document.fonts.ready;
    const app = document.querySelector(".app");
    const dots = getComputedStyle(app, "::before");
    return {
      video: document.querySelectorAll("video, #bgv").length,
      background: getComputedStyle(app).backgroundColor,
      image: dots.backgroundImage,
      size: dots.backgroundSize,
      mask: dots.maskImage,
      radius: getComputedStyle(document.querySelector("#side")).borderRadius,
    };
  }, theme);
  assert.equal(canvas.video, 0);
  assert.equal(canvas.background, theme === "dark" ? "rgb(20, 19, 17)" : "rgb(239, 234, 224)");
  assert.match(canvas.image, /^radial-gradient/);
  assert.equal(canvas.size, "10px 10px");
  assert.match(canvas.mask, /280px.*520px/);
  assert.equal(canvas.radius, "16px");
  const boxes = {};
  const snap = async (name, selector) => {
    boxes[name] = await capture(page, width, theme, name, selector);
  };
  await snap("work", "#w-thread .user");
  const metrics = await page.evaluate(() =>
    Object.fromEntries(
      ["header", "#side", "#status", "#w-head", "#w-thread", "#composer", "#dcard", ".nav button", ".sess", "#szone"].map(
        (key) => {
          const { x, y, width, height } = document
            .querySelector(key)
            .getBoundingClientRect();
          return [key, { x, y, width, height }];
        },
      ),
    ),
  );
  const rail = width < 1100 ? 72 : 264;
  assert.deepEqual(metrics.header, { x: rail, y: 0, width: width - rail, height: 48 });
  assert.deepEqual(metrics["#side"], { x: 8, y: 8, width: rail - 8, height: 884 });
  assert.equal(metrics["#status"].height, 30);
  assert.equal(metrics["#w-head"].height, 0);
  assert.equal(metrics["#w-thread"].y, 48);
  assert.equal(metrics[".nav button"].height, 36);
  assert.equal(metrics[".sess"].height, width < 1100 ? 0 : 36);
  assert.equal(metrics["#szone"].height, width < 1100 ? 0 : 36);
  assert.equal(metrics["#dcard"].width, 264);
  assert.equal(metrics["#dcard"].x, width - 292);
  const composer = metrics["#composer"];
  assert.equal(composer.width, width === 1280 ? 674 : 720);
  assert.equal(composer.x, metrics["#w-thread"].x - (width === 1280 ? 6 : 0));
  if (width === 1440 || width === 1100) {
    await page.locator('#side [data-act="focus"]').click();
    assert.equal(await page.locator("#side").isVisible(), false);
    assert.equal((await page.locator("header").boundingBox()).x, 0);
    await page.getByRole("button", { name: "展开侧边栏" }).click();
    assert.deepEqual(await page.locator("#side").boundingBox(), metrics["#side"]);
    await page.locator(".sz-head").click();
    const expanded = await page.locator("#szone").boundingBox();
    const collapsed = metrics["#szone"];
    assert.ok(expanded.y < collapsed.y);
    assert.equal(expanded.y + expanded.height, collapsed.y + collapsed.height);
    await page.locator(".sz-head").click();
    assert.deepEqual(await page.locator("#szone").boundingBox(), collapsed);
    await page.locator('#side [data-act="palette"]').click();
    await page.locator("#pal").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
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
    await page.locator('header [data-act="toggleCode"]').click();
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
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "msedge" });
  try {
    const page = await browser.newPage({
      reducedMotion: "reduce",
      locale: "zh-CN",
    });
    page.setDefaultTimeout(5000);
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

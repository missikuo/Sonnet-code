const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const { checkSource } = require("./tokens.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "test-results/ui-followup");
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

async function main() {
  checkSource();
  fs.mkdirSync(OUT, { recursive: true });
  const dist = await serveDist();
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "msedge", headless: true });
  const errors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
      locale: "zh-CN",
    });
    context.setDefaultTimeout(6000);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });

    await page.goto(dist.url, { waitUntil: "networkidle" });
    await page.locator(".app").waitFor();

    // 1. Board & Inbox solid card surfaces
    await page.locator("nav.nav").getByRole("button", { name: "并行看板" }).click();
    await page.locator("#v-board .item").first().waitFor({ state: "visible" });
    await page.waitForTimeout(260);
    const boardBorder = await page.evaluate(
      () => getComputedStyle(document.querySelector("#v-board .item")).borderTopWidth,
    );
    assert.equal(boardBorder, "1px", "看板条目应有 1px 细边框卡片样式");
    await page.screenshot({ path: path.join(OUT, "board-dark-1440.png") });

    await page.locator("nav.nav").getByRole("button", { name: /收件箱/ }).click();
    await page.locator("#v-inbox .rowl .li.act").waitFor({ state: "visible" });
    await page.waitForTimeout(260);
    const inboxBg = await page.evaluate(() => ({
      row: getComputedStyle(document.querySelector("#v-inbox .rowl .li")).borderTopWidth,
      detail: getComputedStyle(document.querySelector("#v-inbox .detail")).borderTopWidth,
    }));
    assert.equal(inboxBg.row, "1px", "收件箱列表行应有卡片边框");
    assert.equal(inboxBg.detail, "1px", "收件箱详情应有卡片边框");
    await page.screenshot({ path: path.join(OUT, "inbox-dark-1440.png") });

    // Light screenshots for board & inbox
    await page.locator('.thseg button[aria-label="浅色"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await page.waitForTimeout(240);
    await page.screenshot({ path: path.join(OUT, "inbox-light-1440.png") });
    await page.locator("nav.nav").getByRole("button", { name: "并行看板" }).click();
    await page.waitForTimeout(160);
    await page.screenshot({ path: path.join(OUT, "board-light-1440.png") });
    await page.locator('.thseg button[aria-label="深色"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");

    // 2. Settings 6 groups & auto-collapse toggle
    await page.locator('.sfoot-bar button[aria-label="设置"]').click();
    await page.locator(".set-dialog .set-shell").waitFor({ state: "visible" });
    await page.waitForTimeout(260);
    const tabs = await page.locator('.set-dialog [role="tab"]').allTextContents();
    assert.deepEqual(tabs, ["通用", "对话与交互", "模型与账号", "工作区", "快捷键", "关于"]);
    await page.screenshot({ path: path.join(OUT, "settings-general-dark-1440.png") });
    await page.getByRole("tab", { name: "对话与交互" }).click();
    await page.waitForTimeout(120);
    assert.equal(await page.getByRole("switch", { name: "滚动时自动收起输入框" }).getAttribute("aria-checked"), "true");
    await page.screenshot({ path: path.join(OUT, "settings-chat-dark-1440.png") });
    await page.getByRole("tab", { name: "工作区" }).click();
    const wsLabels = await page.locator(".set-dialog .scard-label").allTextContents();
    assert.ok(wsLabels.some((t) => t.includes("权限规则")), "工作区应包含权限规则分组");
    assert.ok(wsLabels.some((t) => t.includes("MCP 工具")), "工作区应包含 MCP 工具分组");
    await page.getByRole("tab", { name: "关于" }).click();
    assert.equal(await page.getByText("v0.1.0").count(), 1);

    // 3. Two-column Onboarding showcase (via Settings -> 危险区域 -> 打开引导)
    await page.getByRole("tab", { name: "通用" }).click();
    await page.getByRole("button", { name: "打开引导" }).click();
    await page.locator(".dlg.show").getByRole("button", { name: "打开引导" }).click();
    await page.locator("#onboard .obr").waitFor({ state: "visible" });
    assert.equal(await page.locator("#onboard .px-sc-item").count(), 8);
    await page.locator("#onboard .px-sc-item", { hasText: "检索" }).click();
    assert.match(await page.locator("#onboard .obr-cap").textContent(), /检索/);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(OUT, "onboarding-dark-1440.png") });
    await page.setViewportSize({ width: 1090, height: 900 });
    assert.equal(await page.locator("#onboard .obr").isVisible(), false, "低于 1100px 应隐藏预览列");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "稍后设置" }).click();
    await page.locator("#v-work").waitFor({ state: "visible" });

    // 4. Composer auto-collapse (reduce viewport height so real thread scrolls)
    await page.setViewportSize({ width: 1440, height: 390 });
    await page.evaluate(() => {
      const th = document.querySelector("#w-thread");
      if (th) {
        th.scrollTop = 0;
        th.dispatchEvent(new Event("scroll"));
      }
    });
    await page.locator("#w-comp.collapsed #comp-mini").waitFor({ state: "visible" });
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(OUT, "composer-collapsed-dark.png") });
    // Expand via clicking #comp-mini
    await page.locator("#comp-mini").click();
    await page.waitForFunction(() => !document.querySelector("#w-comp")?.classList.contains("collapsed"));
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA");
    // Collapse again, then click 回到最新 ↓
    await page.evaluate(() => {
      document.activeElement?.blur?.();
      const th = document.querySelector("#w-thread");
      if (th) {
        th.scrollTop = 0;
        th.dispatchEvent(new Event("scroll"));
      }
    });
    await page.locator("#w-comp.collapsed #comp-mini").waitFor({ state: "visible" });
    await page.locator("#comp-mini .cm-btn").click();
    await page.waitForFunction(() => !document.querySelector("#w-comp")?.classList.contains("collapsed"));

    console.log("followup verification passed:", { out: OUT });
    assert.deepEqual(errors, [], `控制台/页面错误: ${errors.join("; ")}`);
    await context.close();
  } finally {
    await browser.close();
    dist.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

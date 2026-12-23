const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const { checkSource } = require("./tokens.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "test-results/features");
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
    await page.locator("#v-work").waitFor({ state: "visible" });

    // 1. Settings send_mode defaults to 立即插话 (steer) and toggles cleanly
    await page.locator('.sfoot-bar button[aria-label="设置"]').click();
    await page.getByRole("tab", { name: "对话与交互" }).click();
    await page.waitForTimeout(160);
    const steerBtn = page.getByRole("radio", { name: "立即插话" });
    const queueBtn = page.getByRole("radio", { name: "排队等待" });
    assert.equal(await steerBtn.getAttribute("aria-checked"), "true", "默认应为立即插话");
    await queueBtn.click();
    assert.equal(await queueBtn.getAttribute("aria-checked"), "true");
    await page.screenshot({ path: path.join(OUT, "settings-send-mode-dark.png") });
    await steerBtn.click();
    assert.equal(await steerBtn.getAttribute("aria-checked"), "true");

    // 2. Same-thread model handoff + model-scoped reasoning effort
    await page.locator('#slist .sess[data-task-id="00000000-0000-4000-8000-000000000102"]').click();
    await page.locator("#v-work").waitFor({ state: "visible" });
    await page.waitForTimeout(160);
    // Switch to the done root session (0101) — 沉淀只能手动，读过后仍在进行中
    await page.locator('#slist .sess[data-task-id="00000000-0000-4000-8000-000000000101"]').click();
    await page.waitForTimeout(160);
    assert.equal(await page.locator('#slist .sess[data-task-id="00000000-0000-4000-8000-000000000101"]').count(), 1);

    // Pi deepseek/deepseek-flash supports minimal/low/medium/high/xhigh/max
    const effortBtn = page.locator('.composer button[aria-label="推理力度"]');
    await effortBtn.waitFor({ state: "visible" });
    await effortBtn.click();
    await page.locator(".pop.show").waitFor({ state: "visible" });
    assert.equal(await page.locator(".pop.show").getByText("最大").count(), 1);
    assert.equal(await page.locator(".pop.show").getByText("关闭").count(), 0);
    await page.keyboard.press("Escape");

    // Switch model to GPT-5.4 -> toast mentions handoff, effort levels include 关闭/超高
    await page.locator(".composer .crow button", { hasText: "deepseek/deepseek-flash" }).click();
    await page.locator(".pop.show").getByText("GPT-5.4").click();
    await page.getByRole("button",{name:"确认切换",exact:true}).click();
    await page.locator(".toast.show", { hasText: "自动交接上下文" }).waitFor({ state: "visible" });
    await effortBtn.click();
    await page.locator(".pop.show").getByText("关闭").waitFor({ state: "visible" });
    await page.locator(".pop.show").getByText("超高").click();
    assert.match(await effortBtn.textContent(), /超高/);

    // Switch model to Antigravity Gemini Helium High -> effort button hidden (no fake CLI flag)
    await page.locator(".composer .crow button", { hasText: "GPT-5.4" }).click();
    await page.locator(".pop.show").getByText("Gemini Helium High").click();
    await page.getByRole("button",{name:"确认切换",exact:true}).click();
    assert.equal(await effortBtn.count(), 0, "Antigravity ACP 不支持独立推理力度参数，按钮应隐藏");

    // Switch back to GPT-5.4 & select 超高 for screenshot
    await page.locator(".composer .crow button", { hasText: "Gemini Helium High" }).click();
    await page.locator(".pop.show").getByText("GPT-5.4").click();
    await page.getByRole("button",{name:"确认切换",exact:true}).click();
    await effortBtn.click();
    await page.locator(".pop.show").getByText("超高").click();

    // 3. Parent-child sessions: create 旁聊 & 子代理 from header menu
    await page.locator('header .hacts button[aria-label="会话选项"]').click();
    await page.locator(".pop.show").getByText("新建旁聊").click();
    await page.locator("header .crumb .crumb-link").waitFor({ state: "visible" });
    assert.match(await page.locator("header .crumb").textContent(), /优化侧栏与会话详情布局.*新旁聊/);

    // Jump back to parent via breadcrumb link
    await page.locator("header .crumb .crumb-link").click();
    await page.locator("#v-work .rel-strip").waitFor({ state: "visible" });
    assert.match(await page.locator("#v-work .rel-strip").textContent(), /关联会话 · 1 个/);
    assert.equal(await page.locator("#slist .tree-children .sess.child").count(), 1);
    assert.match(await page.locator("#slist .tree-children .ckind").textContent(), /旁聊/);

    // Add subagent too
    await page.locator('header .hacts button[aria-label="会话选项"]').click();
    await page.locator(".pop.show").getByText("分派子代理").click();
    await page.locator("header .crumb .crumb-link").click();
    await page.locator("#v-work .rel-strip").waitFor({ state: "visible" });
    assert.match(await page.locator("#v-work .rel-strip").textContent(), /关联会话 · 2 个/);
    assert.equal(await page.locator("#slist .tree-children .sess.child").count(), 2);

    // Assert sidebar tree timestamps are never clipped inside #slist
    const clipped = await page.evaluate(() => {
      const zoneRight = document.querySelector("#slist").getBoundingClientRect().right;
      return [...document.querySelectorAll("#slist .sess .mt")]
        .filter((el) => el.getBoundingClientRect().right > zoneRight + 0.5)
        .map((el) => el.textContent);
    });
    assert.deepEqual(clipped, [], `已沉淀树状行右侧时间戳被裁切: ${clipped.join(", ")}`);

    // Wait for toast to fade or screenshot with live tree + effort + rel-strip
    await page.mouse.move(0, 0);
    await page.waitForTimeout(240);
    await page.screenshot({ path: path.join(OUT, "tree-effort-handoff-dark.png") });

    // Light theme screenshot
    await page.locator('.thseg button[aria-label="浅色"]').click();
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await page.waitForTimeout(240);
    await page.screenshot({ path: path.join(OUT, "tree-effort-handoff-light.png") });

    // Collapse/expand tree via chevron
    const chev = page.locator('#slist .sess[data-task-id="00000000-0000-4000-8000-000000000101"] .s-chev');
    await chev.click();
    assert.equal(await page.locator("#slist .tree-children").count(), 0);
    await chev.click();
    assert.equal(await page.locator("#slist .tree-children .sess.child").count(), 2);

    // Also verify DetailsCard has 关联会话 and 旁聊 rows
    const detText = await page.locator("#dcard").textContent();
    assert.match(detText, /关联会话/);
    assert.match(detText, /旁聊/);

    console.log("features verification passed:", { out: OUT });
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

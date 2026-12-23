const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

async function run() {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "msedge", headless: true });
  const out = path.resolve("test-results/conversation");
  await fs.mkdir(out, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 820 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("https://sonnet.test/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      path: path.join("dist", pathname === "/" ? "index.html" : pathname),
    });
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) =>
    page.screenshot({
      path: path.join(out, name + ".png"),
      animations: "disabled",
    });
  const session = (suffix) =>
    page.locator(`#slist .sess[data-task-id$="${suffix}"]`).first().click();
  try {
    await page.goto("https://sonnet.test/", { waitUntil: "networkidle" });
    await button("切换账号与查看额度").click();
    await page.getByRole("menuitem", { name: "管理智能体提供方…" }).click();
    await page.locator(".set-account-row").first().waitFor();
    assert.equal(await page.locator(".set-limits .sq").count(), 6);
    await shot("providers");
    for (const name of [
      "权限规则",
      "MCP 与技能",
      "导入会话",
      "诊断与维护",
      "工作区",
      "通知",
      "对话与交互",
    ]) {
      await page.getByRole("tab", { name, exact: true }).click();
      assert.equal(await page.locator(".set-hdr h1").innerText(), name);
    }
    await page.keyboard.press("Escape");
    await session("102");
    await page.locator(".wb-prompt").first().hover();
    await button("复制消息").click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      await page.locator(".wb-user-text").innerText(),
    );
    assert.equal(await button("编辑消息").count(), 0);
    assert.equal(await button("撤回消息").count(), 0);
    await page.locator(".approve button", { hasText: "允许本次" }).click();
    await page.locator(".composer .wb-stop").waitFor();
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await button("复制消息").click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      await page.locator(".wb-user-text").innerText(),
    );
    assert.equal(await button("编辑消息").count(), 0);
    assert.equal(await button("撤回消息").count(), 0);
    await page.locator(".composer .wb-stop").click();
    await button("编辑消息").click();
    await button("取消").click();
    await session("101");
    await button("选择模型").click();
    // 模型选择器：一行一个基础模型，没有收藏星标 / 图标栏；推理档位是底部分段控件
    assert.equal(await page.locator(".model-picker .choice-star, .model-picker .choice-rail").count(), 0);
    await page.getByRole("searchbox").fill("GPT-5.4");
    assert.equal(await page.getByRole("option").count(), 1);
    await shot("models");
    // 焦点留在搜索框，Enter 选中高亮行
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("type")), "search");
    await page.keyboard.press("Enter");
    await button("确认切换").click();
    await page.locator(".wb-model", { hasText: "GPT-5.4" }).waitFor();
    // 改推理强度不关闭浮层，触发器显示「模型 · 档位」
    await button("选择模型").click();
    await page.getByRole("radio", { name: /（high）/ }).click();
    assert.equal(await page.locator(".pop.show .model-picker").count(), 1);
    await page.locator(".wb-model", { hasText: "High" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".pop.show").count(), 0);
    await page.locator(".wb-prompt").hover();
    await button("编辑消息").click();
    await page.getByRole("textbox", { name: "编辑消息" }).fill("重发后的内容");
    await shot("edit");
    await button("编辑并重发").click();
    await page.locator(".dlg.show .dangerf").click();
    await page.locator(".wb-user-text", { hasText: "重发后的内容" }).waitFor();
    assert.equal(await page.locator(".wb-user-text").count(), 1);
    await page.locator(".wb-prompt").hover();
    await button("撤回消息").click();
    await page.locator(".dlg.show .dangerf").click();
    await page.locator("#v-new").waitFor();
    assert.equal(
      await page.locator(".composer textarea").inputValue(),
      "重发后的内容",
    );
    await shot("withdraw");
    await button("切换账号与查看额度").click();
    await page.getByRole("menuitemcheckbox", { name: /Antigravity/ }).click();
    await page.locator(".wb-model", { hasText: "Gemini" }).waitFor();
    await page.setViewportSize({ width: 960, height: 660 });
    await button("深色").click();
    await button("设置").click();
    await page.getByRole("tab", { name: "智能体提供方" }).click();
    await page.locator(".set-account-row").first().waitFor();
    assert.ok(
      await page
        .locator(".set-main")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await shot("providers-dark");
    assert.deepEqual(errors, []);
    console.log("会话、账号、设置和模型选择验证通过");
  } catch (error) {
    await shot("failed");
    console.error(errors);
    throw error;
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

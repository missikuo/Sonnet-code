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
    // 侧栏账号菜单：「提供方 · 账号名」，额度用中文窗口名（不出现 session / weekly 枚举）
    await button("切换账号与查看额度").click();
    const accountMenu = page.locator(".pop.show");
    await accountMenu.getByRole("menuitemcheckbox", { name: /^Pi · 工作号/ }).waitFor();
    const accountText = await accountMenu.innerText();
    assert.match(accountText, /5 小时 72% · 本周 58%/);
    assert.doesNotMatch(accountText, /session|weekly/i);
    await page.keyboard.press("Escape");
    // 权限开关：四个图标档位 + 计划开关，切档不关浮层；不支持的档位写明是哪一档、为什么
    const perm = page.locator(".composer .wb-perm").first();
    await perm.click();
    const picker = page.locator(".pop.show .perm-picker");
    await picker.waitFor();
    assert.equal(await picker.getByRole("radio").count(), 4);
    assert.equal(await picker.getByRole("switch", { name: /^计划/ }).count(), 1);
    const readOnly = picker.locator('[data-level="ReadOnly"]');
    assert.equal(await readOnly.getAttribute("aria-disabled"), "true");
    await readOnly.hover();
    assert.match(await picker.locator(".pp-desc").innerText(), /只读[\s\S]*没有只读沙箱/);
    await readOnly.dispatchEvent("click");
    assert.equal((await perm.innerText()).trim(), "自动审批");
    await picker.locator('[data-level="Ask"]').click();
    assert.equal(await page.locator(".pop.show .perm-picker").count(), 1);
    assert.equal((await perm.innerText()).trim(), "逐项审批");
    await picker.getByRole("switch", { name: /^计划/ }).click();
    assert.equal((await perm.innerText()).trim(), "计划");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".pop.show").count(), 0);
    // Shift Tab：计划 → 逐项审批 → 自动审批（Pi 不支持只读，跳过；完全访问不进循环）
    await page.locator(".composer textarea").first().focus();
    const seen = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Shift+Tab");
      seen.push((await perm.innerText()).trim());
    }
    assert.deepEqual(seen, ["逐项审批", "自动审批", "计划", "逐项审批"]);
    await page.keyboard.press("Shift+Tab"); // 回到预览数据原来的自动审批
    // 旁聊：审批模式由后端固定，胶囊锁定并说明原因（Pi 没有只读沙箱 → 逐项审批）
    await session("103");
    const locked = page.locator(".composer .wb-perm.locked").first();
    await locked.waitFor();
    assert.equal((await locked.innerText()).trim(), "逐项审批");
    assert.match(await locked.getAttribute("data-tip"), /旁聊/);
    await session("101");
    await button("切换账号与查看额度").click();
    await page.getByRole("menuitem", { name: "管理智能体提供方…" }).click();
    await page.locator(".set-account-row").first().waitFor();
    assert.equal(await page.locator(".set-limits .sq").count(), 6);
    await shot("providers");
    for (const name of [
      "权限规则",
      "MCP 与技能",
      "诊断与维护",
      "项目",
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
    await page.locator('[data-slot="approval"] button', { hasText: "允许本次" }).click();
    await page.locator('.composer [data-composer-action="stop"]').waitFor();
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await button("复制消息").click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      await page.locator(".wb-user-text").innerText(),
    );
    assert.equal(await button("编辑消息").count(), 0);
    assert.equal(await button("撤回消息").count(), 0);
    await page.locator('.composer [data-composer-action="stop"]').click();
    await button("编辑消息").click();
    await button("取消").click();
    await session("101");
    // 子代理由 Agent 分派（对齐 T3）：输入框上方的后台工作行 + 右栏列表，没有手动分派入口
    const activity = page.locator(".wb-activity");
    await activity.waitFor();
    const bgRow = activity.locator(".wb-bgw-row.is-background");
    const userRow = activity.locator(".wb-bgw-row.is-user");
    // 一个运行中：「运行中 · 标题」+ 一行进展；待审批的子代理另起「等你处理」，审批不在父会话里重复出现
    assert.match(await bgRow.locator(".wb-bgw-t").innerText(), /运行中 · 检查 1100px 下详情卡是否溢出/);
    assert.match(await bgRow.locator(".wb-bgw-d").innerText(), /rg "@media"/);
    assert.match(await userRow.locator(".wb-bgw-t").innerText(), /等你处理/);
    assert.equal(await page.locator(".wb-child-approve").count(), 0);
    await bgRow.locator(".wb-bgw-line").hover();
    await page.locator(".wb-subcard").waitFor();
    assert.match(await page.locator(".wb-subcard").innerText(), /运行中[\s\S]*sonnet\/task-106/);
    await page.mouse.move(0, 0);
    await bgRow.getByRole("button", { name: "详情", exact: true }).click();
    assert.equal(await bgRow.locator(".wb-bgw-item").count(), 1);
    await bgRow.getByRole("button", { name: "收起", exact: true }).click();
    // 「等你处理」的详情就地给出允许 / 拒绝
    await userRow.getByRole("button", { name: "详情", exact: true }).click();
    assert.equal(await userRow.locator(".wb-child-approve").count(), 1);
    assert.equal(await userRow.getByRole("button", { name: "拒绝", exact: true }).count(), 1);
    await userRow.getByRole("button", { name: "收起", exact: true }).click();
    await page.locator("#slist .sess[data-task-id$=\"101\"]").first().click({ button: "right" });
    assert.equal(await page.locator(".pop.show").getByText("分派子代理").count(), 0);
    await page.keyboard.press("Escape");
    // 「打开审批」在右栏打开子代理标签：只读，没有输入框，审批在标签里可操作
    await userRow.getByRole("button", { name: "打开审批", exact: true }).click();
    const askPane = page.locator('.sthread[data-thread-id$="104"]');
    await askPane.waitFor();
    assert.equal(await askPane.locator(".composer").count(), 0);
    assert.match(await askPane.locator(".wb-robar").innerText(), /独立运行[\s\S]*打开父会话/);
    assert.equal(await askPane.locator('[data-slot="approval"] button', { hasText: "允许本次" }).count(), 1);
    await button("打开一个面板").click();
    await page.locator('.plaunch-i[data-surface="subagents"]').click();
    const sublist = page.locator(".wb-sublist");
    await sublist.waitFor();
    assert.equal(await sublist.locator(".wb-subrow").count(), 3);
    assert.equal(await page.locator(".insp .psec-new", { hasText: "分派" }).count(), 0);
    assert.match(await sublist.locator(".wb-sublist-foot").innerText(), /共 3 个/);
    await sublist.locator(".wb-subrow-hit").first().click();
    const runPane = page.locator('.sthread[data-thread-id$="106"]');
    await runPane.waitFor();
    // 子代理标签对齐 T3 provider-native：只读条「独立运行」+「停止」+「打开父会话」
    assert.equal(await runPane.locator(".composer").count(), 0);
    assert.equal(await runPane.getByRole("button", { name: "停止子代理" }).count(), 1);
    await shot("subagents");
    await button("收起右侧面板").click();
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
    // 确认框关闭后应用从「后退」缩放回位、新一轮从下方升起（各约 200ms）；等它们停稳再点，
    // 否则 Playwright 在过渡开始前判定稳定、点击落在位移后的位置，确认框不出现
    await page.waitForFunction(() =>
      [document.querySelector(".app"), ...document.querySelectorAll(".thread > .wb-turn")].every(
        (el) => !el || el.getAnimations().every((a) => a.playState === "finished"),
      ),
    );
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

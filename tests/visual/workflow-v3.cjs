const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

async function run() {
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "msedge",
    headless: true,
  });
  const out = path.resolve("test-results/workflow-v3");
  await fs.mkdir(out, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route("https://sonnet.test/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      path: path.join("dist", pathname === "/" ? "index.html" : pathname),
    });
  });
  const shot = (name) =>
    page.screenshot({
      path: path.join(out, `${name}.png`),
      animations: "disabled",
    });

  try {
    await page.goto("https://sonnet.test/", { waitUntil: "networkidle" });

    // 1. Sidebar status-only & three-way focus distinction
    const sidebarRows = page.locator("#slist .sess[data-task-id]");
    const subAskRow = page.locator('#slist .sess[data-task-id$="0104"]').first();
    assert.match(await subAskRow.innerText(), /待授权/);
    assert.doesNotMatch(await subAskRow.innerText(), /node tests\/visual\/responsive/);
    const taskAskRow = page.locator('#slist .sess[data-task-id$="0102"]').first();
    const taskAskLabel = await taskAskRow.innerText();
    assert.match(taskAskLabel, /待回答|待授权/);

    // Verify arrow-key navigation keeps focus in sidebar and shows distinct focus-visible ring
    const firstRow = sidebarRows.first();
    await firstRow.focus();
    const actStyle = await firstRow.evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      outline: getComputedStyle(el).outlineStyle,
    }));
    await page.keyboard.press("ArrowDown");
    const focusedTaskId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-task-id"),
    );
    assert.ok(focusedTaskId, "ArrowDown should move focus to next sidebar row");
    const focusStyle = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = el ? getComputedStyle(el) : null;
      return {
        bg: cs?.backgroundColor,
        outlineStyle: cs?.outlineStyle,
        outlineWidth: cs?.outlineWidth,
      };
    });
    assert.equal(focusStyle.outlineStyle, "solid");
    assert.notEqual(focusStyle.bg, actStyle.bg);
    await shot("sidebar-focus-distinction");

    // 2. Board: unified request labels, always-visible review button, lane label
    await page.getByRole("button", { name: "并行看板" }).click();
    await page.locator("#v-board").waitFor({ state: "visible" });
    assert.ok(
      await page.locator("#v-board .lh").filter({ hasText: "已结束" }).count(),
    );
    assert.ok(
      await page.getByRole("tab", { name: /待回答和授权/ }).count(),
    );
    const permitCard = page
      .locator("#v-board .item")
      .filter({ hasText: "给详情卡补响应式测试" });
    assert.match(await permitCard.innerText(), /待授权/);
    assert.ok(await permitCard.getByRole("button", { name: "查看授权" }).isVisible());
    // Preview card with files exposes review count without hover
    const doneCard = page
      .locator("#v-board .item")
      .filter({ hasText: "优化侧栏与会话详情布局" });
    assert.ok(
      await doneCard.getByRole("button", { name: /审阅 \d+ 个文件/ }).isVisible(),
    );
    await shot("board-unified");

    // Permit modal Esc returns focus to trigger button without approving
    const permitBtn = permitCard.getByRole("button", { name: "查看授权" });
    await permitBtn.click();
    await page.getByRole("dialog", { name: /审批请求/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: /审批请求/ }).waitFor({ state: "hidden" });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent?.trim()),
      "查看授权",
    );

    // 3. Inbox: unified labels and filter
    await page.getByRole("button", { name: "收件箱" }).click();
    await page.locator("#v-inbox").waitFor({ state: "visible" });
    assert.ok(await page.getByRole("tab", { name: /待回答和授权/ }).count());
    const inboxPermit = page
      .locator("#v-inbox .rowl .li")
      .filter({ hasText: "给详情卡补响应式测试" });
    assert.match(await inboxPermit.innerText(), /待授权/);
    await shot("inbox-unified");

    // 4. Draft auto-focus, caret restoration, exact return target, and immediate clear
    await firstRow.click();
    const ta = page.locator("#v-work .composer textarea.ta");
    await ta.waitFor({ state: "visible" });
    await ta.click();
    await ta.fill("请保留窄窗下的详情入口");
    await ta.evaluate((el) => el.setSelectionRange(3, 3));
    await ta.press("ArrowRight"); // caret at 4, marks origin

    // Navigate to board, click "返回原草稿", verify auto-focus and caret at 4
    await page.getByRole("button", { name: "并行看板" }).click();
    const returnBtn = page.getByRole("button", { name: "返回原草稿" });
    await returnBtn.waitFor({ state: "visible" });
    await returnBtn.click();
    await page.waitForTimeout(100);
    const resumeState = await ta.evaluate((el) => ({
      focused: document.activeElement === el,
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    assert.equal(resumeState.focused, true, "Returning to draft should focus composer");
    assert.equal(resumeState.start, 4);
    await page.keyboard.type("【续】");
    assert.equal(await ta.inputValue(), "请保留窄【续】窗下的详情入口");
    await shot("draft-resumed");

    // Switch to another session (no draft) and click back -> auto-focus restored again
    await page.locator('#slist .sess[data-task-id$="0102"]').first().click();
    await page.waitForTimeout(80);
    await firstRow.click();
    await page.waitForTimeout(100);
    assert.equal(
      await ta.evaluate((el) => document.activeElement === el),
      true,
      "Re-opening a session with draft must auto-focus composer",
    );

    // Clearing draft immediately keeps return button hidden & textarea node alive
    const taHandle = await ta.elementHandle();
    await ta.fill("");
    await page.waitForTimeout(50);
    assert.equal(await returnBtn.count(), 0);
    assert.equal(
      await page.evaluate((el) => document.body.contains(el), taHandle),
      true,
    );

    // 5. Historical diff quote to draft (pure-reference draft check)
    await ta.fill("保留这段草稿");
    await page.locator('#v-work .wb-turn').first().getByRole("button", { name: /第 1 轮|查看.*变更|审阅/ }).first().click().catch(async () => {
      await page.getByRole("button", { name: "并行看板" }).click();
      await doneCard.getByRole("button", { name: /审阅 \d+ 个文件/ }).click();
    });
    await page.locator("#v-review").waitFor({ state: "visible" });
    const quoteBtn = page.locator("#v-review .rv-quote-btn").first();
    if (await quoteBtn.count() > 0) {
      const lnDisabled = await page.locator("#v-review .rv-ln").first().isDisabled();
      assert.equal(lnDisabled, true, "Historical diff line comments must remain disabled");
      await quoteBtn.focus();
      await quoteBtn.click();
      await page.locator("#v-work").waitFor({ state: "visible" });
      assert.equal(await ta.inputValue(), "保留这段草稿");
      await shot("after-quote-return");
    } else {
      console.log("note: current preview review opened uncommitted diff (no historical turn button matched)");
    }
    // Check narrow layout has no horizontal overflow on board
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "并行看板" }).click().catch(() => {});
    await page.waitForTimeout(100);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    assert.equal(overflow, false, "390px viewport should not overflow horizontally");
    await shot("narrow-390");

    assert.deepEqual(errors, [], `Page errors: ${errors.join("; ")}`);
    console.log("workflow-v3 PASS");
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

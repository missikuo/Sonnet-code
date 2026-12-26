const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "msedge",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1.25,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("https://sonnet.test/**", (route) => {
      const pathname = new URL(route.request().url()).pathname;
      return route.fulfill({
        path: path.join("dist", pathname === "/" ? "index.html" : pathname),
      });
    });
    await page.goto("https://sonnet.test/", { waitUntil: "networkidle" });

    const open = page.getByRole("button", { name: "展开侧边栏", exact: true });
    const close = page.getByRole("button", { name: "收起侧边栏", exact: true });
    const nav = page.getByRole("navigation", { name: "主导航" });
    const crumb = page.locator(".mainc header .crumb");
    const shot = (name) =>
      page.screenshot({ path: `test-results/sidebar-navigation/${name}.png` });
    const isFocused = (locator) =>
      locator.evaluate((el) => document.activeElement === el);

    await close.waitFor();
    const docked = await close.boundingBox();
    assert.equal(await close.getAttribute("aria-expanded"), "true");
    await close.focus();
    await page.keyboard.press("Enter");
    await open.waitFor();
    assert.equal(await open.getAttribute("aria-expanded"), "false");
    assert.equal(await isFocused(open), true);
    assert.deepEqual(await open.boundingBox(), docked);
    await shot("desktop-collapsed-focus");
    await page.keyboard.press("Control+b");
    await close.waitFor();
    assert.equal(await isFocused(close), true);
    assert.deepEqual(await close.boundingBox(), docked);

    for (const name of ["收件箱", "笔记", "自动化", "并行看板"]) {
      const item = nav.getByRole("button", { name, exact: true });
      await item.click();
      await page
        .getByRole("heading", { level: 1, name, exact: true })
        .waitFor();
      assert.equal(await item.getAttribute("aria-current"), "page");
      assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
      assert.equal(await crumb.innerText(), "");
    }

    const inbox = nav.getByRole("button", { name: "收件箱", exact: true });
    await inbox.click();
    const tabs = page.getByRole("tablist", { name: "收件箱筛选" });
    const all = tabs.getByRole("tab", { name: "全部" });
    await all.waitFor();
    assert.equal(await all.getAttribute("aria-selected"), "true");
    const activeSurface = (locator) =>
      locator.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.backgroundColor, style.boxShadow];
      });
    assert.deepEqual(await activeSurface(all), await activeSurface(inbox));
    await all.focus();
    await page.keyboard.press("ArrowRight");
    const approvals = tabs.getByRole("tab", { name: /^待回答和授权/ });
    assert.equal(await isFocused(approvals), true);
    await page.keyboard.press("Enter");
    assert.equal(await approvals.getAttribute("aria-selected"), "true");
    await shot("inbox-selected");

    for (const width of [800, 390]) {
      await page.setViewportSize({ width, height: 720 });
      await open.waitFor();
      const anchor = await open.boundingBox();
      assert.deepEqual(anchor, docked);
      assert.notEqual(await crumb.innerText(), "");
      await open.click();
      const dialog = page.getByRole("dialog", { name: "项目与会话" });
      const drawerClose = dialog.getByRole("button", { name: "收起侧边栏" });
      await drawerClose.waitFor();
      assert.deepEqual(await drawerClose.boundingBox(), anchor);
      assert.equal(await isFocused(drawerClose), true);
      await page.keyboard.press("Shift+Tab");
      assert.equal(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
        true,
      );
      await page.keyboard.press("Tab");
      assert.equal(await isFocused(drawerClose), true);
      await shot(`${width}-drawer-focus`);
      await page.keyboard.press("Escape");
      await open.waitFor();
      assert.equal(await isFocused(open), true);
      assert.deepEqual(await open.boundingBox(), anchor);
    }
    assert.deepEqual(errors, []);
    console.log("sidebar navigation passed");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

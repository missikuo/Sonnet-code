const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function frames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      }),
  );
}

async function main() {
  const { preview } = await import("vite");
  const server = await preview({
    preview: { host: "127.0.0.1", port: 0, open: false },
  });
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "msedge",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1120, height: 540 },
    });
    await page.goto(server.resolvedUrls.local[0], { waitUntil: "networkidle" });
    const thread = page.locator("#w-thread");
    const input = page.locator("#w-comp textarea");
    const mini = page.locator("#comp-mini");
    const jump = page.getByRole("button", { name: /回到最新/ });
    const position = () => thread.evaluate((el) => el.scrollTop);
    const atBottom = () =>
      page.waitForFunction(() => {
        const el = document.getElementById("w-thread");
        return el && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
      });

    await input.fill("保留草稿 / branch-12");
    await page.locator(".crumb").click();
    await atBottom();
    const bottom = await position();
    assert.ok(bottom > 144, `fixture scroll range: ${bottom}`);
    await thread.hover();
    await page.mouse.wheel(0, -72);
    await mini.waitFor();
    await frames(page);
    assert.ok(
      await mini.isVisible(),
      "one upward wheel action should leave the composer collapsed",
    );
    assert.ok(
      Math.abs((await position()) - bottom + 72) <= 2,
      "folding must preserve the reading offset",
    );

    await page.getByRole("button", { name: "展开输入框" }).click();
    await input.waitFor();
    await frames(page);
    assert.equal(await input.inputValue(), "保留草稿 / branch-12");
    assert.equal(
      await input.evaluate((el) => document.activeElement === el),
      true,
    );
    assert.ok(
      Math.abs((await position()) - bottom + 72) <= 2,
      "expanding must preserve the reading offset",
    );
    await page.setViewportSize({ width: 1120, height: 514 });
    await frames(page);
    assert.equal(
      await jump.isVisible(),
      true,
      "a viewport resize must not re-enable following",
    );
    assert.ok(
      Math.abs((await position()) - bottom + 72) <= 2,
      "resizing must not pull the reader to the latest message",
    );

    await page.locator(".crumb").click();
    await mini.waitFor();
    await jump.click();
    await input.waitFor();
    await atBottom();
    await frames(page);
    assert.equal(await mini.isVisible(), false);
    assert.equal(await input.inputValue(), "保留草稿 / branch-12");

    await thread.hover();
    await page.mouse.wheel(0, -72);
    await mini.waitFor();
    await page.mouse.wheel(0, 160);
    await input.waitFor();
    await atBottom();
    await frames(page);
    assert.equal(
      await mini.isVisible(),
      false,
      "one downward wheel action should restore bottom following",
    );
    console.log("thread scroll passed");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

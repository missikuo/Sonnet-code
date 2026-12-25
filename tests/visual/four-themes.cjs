const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

const phase = process.argv[2] || "before";
const themes = [
  { palette: "forest", theme: "light" },
  { palette: "forest", theme: "dark" },
  { palette: "parchment", theme: "light" },
  { palette: "parchment", theme: "dark" },
];

async function run() {
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "chrome",
    headless: true,
  });
  const out = path.resolve("test-results/visual-craft", phase);
  await fs.mkdir(out, { recursive: true });
  const errors = [];

  try {
    for (const { palette, theme } of themes) {
      const tag = `${palette}-${theme}`;
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      page.setDefaultTimeout(6000);
      await page.route("https://sonnet.test/**", (route) => {
        const pathname = new URL(route.request().url()).pathname;
        return route.fulfill({
          path: path.join("dist", pathname === "/" ? "index.html" : pathname),
        });
      });

      await page.goto("https://sonnet.test/", { waitUntil: "networkidle" });
      await page.evaluate(
        ({ palette, theme }) => {
          document.documentElement.dataset.palette = palette;
          document.documentElement.dataset.theme = theme;
        },
        { palette, theme },
      );
      await page.waitForTimeout(150);

      // Work view
      await page.locator('#slist .sess[data-task-id$="0101"]').first().click();
      await page.waitForTimeout(150);
      await page.screenshot({
        path: path.join(out, `${tag}-work.png`),
        animations: "disabled",
      });

      // Only capture board/inbox/narrow on forest-light + forest-dark to keep artifact compact and sharp
      if (palette === "forest") {
        await page.getByRole("button", { name: "并行看板" }).click();
        await page.locator("#v-board").waitFor({ state: "visible" });
        await page.waitForTimeout(120);
        await page.screenshot({
          path: path.join(out, `${tag}-board.png`),
          animations: "disabled",
        });

        await page.getByRole("button", { name: "收件箱" }).click();
        await page.locator("#v-inbox").waitFor({ state: "visible" });
        await page.waitForTimeout(120);
        await page.screenshot({
          path: path.join(out, `${tag}-inbox.png`),
          animations: "disabled",
        });

        if (theme === "light") {
          await page.locator('#slist .sess[data-task-id$="0101"]').first().click();
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(150);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 1,
          );
          if (overflow) throw new Error(`${tag}-narrow-390 overflowed horizontally`);
          await page.screenshot({
            path: path.join(out, `${tag}-narrow-390.png`),
            animations: "disabled",
          });
        }
      }
      await page.close();
    }
    if (errors.length) throw new Error(`Page errors: ${errors.join("; ")}`);
    console.log(`visual-craft (${phase}) PASS — saved to ${out}`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

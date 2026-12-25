const path = require("node:path");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

const phase = process.argv[2] || "before";
const cases = [
  { tag: "forest-light-ascii", palette: "forest", theme: "light", kind: "ascii", glass: true },
  { tag: "forest-dark-ascii", palette: "forest", theme: "dark", kind: "ascii", glass: true },
  { tag: "forest-light-illus", palette: "forest", theme: "light", kind: "illustration", glass: true },
  { tag: "forest-dark-illus", palette: "forest", theme: "dark", kind: "illustration", glass: true },
  { tag: "parchment-light-illus", palette: "parchment", theme: "light", kind: "illustration", glass: true },
  { tag: "parchment-dark-illus", palette: "parchment", theme: "dark", kind: "illustration", glass: true },
  { tag: "forest-light-solid", palette: "forest", theme: "light", kind: "ascii", glass: false },
];

async function run() {
  const browser = await chromium.launch({
    channel: process.env.PW_CHANNEL || "chrome",
    headless: true,
  });
  const out = path.resolve("test-results/glass-bg", phase);
  await fs.mkdir(out, { recursive: true });
  const errors = [];
  const metrics = [];

  try {
    for (const c of cases) {
      const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      p.on("pageerror", (e) => errors.push(`${c.tag}: ${e.message}`));
      p.setDefaultTimeout(8000);
      await p.route("https://sonnet.test/**", (r) => {
        const pathname = new URL(r.request().url()).pathname;
        return r.fulfill({
          path: path.join("dist", pathname === "/" ? "index.html" : pathname),
        });
      });
      await p.addInitScript(
        ({ palette, kind, glass }) => {
          localStorage.setItem("sonnet:ascii-background", "1");
          localStorage.setItem("sonnet:background-kind", kind);
          localStorage.setItem(
            "sonnet:appearance",
            JSON.stringify({
              palette,
              glass,
              visualEffects: false,
              chatFont: "sans",
              chatSize: "md",
              chatWidth: "default",
            }),
          );
        },
        c,
      );
      await p.goto("https://sonnet.test/", { waitUntil: "load" });
      await p.locator(".app").waitFor({ state: "visible" });
      await p.evaluate(
        ({ palette, theme }) => {
          document.documentElement.dataset.palette = palette;
          document.documentElement.dataset.theme = theme;
        },
        c,
      );
      await p.locator('#slist .sess[data-task-id$="0101"]').first().click();
      await p.waitForTimeout(350);
      const stat = await p.evaluate(() => {
        const app = document.querySelector(".app");
        const mainc = document.querySelector(".mainc");
        const ascii = document.querySelector(".ascii-bg");
        const illus = document.querySelector(".illus-bg");
        const side = document.querySelector(".side");
        return {
          dataBg: app?.getAttribute("data-bg") ?? null,
          asciiMounted: Boolean(ascii),
          illusMounted: Boolean(illus),
          maincBg: mainc ? getComputedStyle(mainc).backgroundColor : null,
          maincBlur: mainc ? getComputedStyle(mainc).backdropFilter : null,
          sideBg: side ? getComputedStyle(side).backgroundColor : null,
          sideBlur: side ? getComputedStyle(side).backdropFilter : null,
        };
      });
      metrics.push({ tag: c.tag, ...stat });
      await p.screenshot({
        path: path.join(out, `${c.tag}.png`),
        animations: "disabled",
      });
      await p.close();
    }
    if (errors.length) throw new Error(`Page errors: ${errors.join("; ")}`);
    console.log(JSON.stringify({ phase, metrics }, null, 2));
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

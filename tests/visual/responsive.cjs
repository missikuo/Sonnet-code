const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { checkSource } = require("./tokens.cjs");

async function main() {
  checkSource();
  const { preview } = await import("vite");
  const server = await preview({
    preview: { host: "127.0.0.1", port: 0, open: false },
  });
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || "msedge" });
  const errors = [];
  try {
    for (const [width, height] of [
      [800, 540],
      [960, 660],
      [1100, 700],
      [1280, 720],
      [1440, 900],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4000);
      page.on("pageerror", (error) => errors.push(error.message));
      const click = (name) =>
        page.getByRole("button", { name, exact: true }).click();
      const shot = (name) =>
        page.screenshot({
          path: `test-results/responsive/${width}-${name}.png`,
        });
      const bounds = async (selector) => {
        const issues = await page.locator(selector).evaluateAll((nodes) =>
          nodes.flatMap((node) => {
            const r = node.getBoundingClientRect();
            return r.width &&
              (r.left < -1 ||
                r.right > innerWidth + 1 ||
                r.bottom > innerHeight + 1 ||
                r.top < -1)
              ? [`${node.className}: ${JSON.stringify(r)}`]
              : [];
          }),
        );
        assert.deepEqual(issues, [], `${width}: ${issues.join(", ")}`);
      };
      await page.goto(server.resolvedUrls.local[0], {
        waitUntil: "networkidle",
      });
      await page.locator("#v-work .wb-model").waitFor();
      await shot("work");
      await bounds(".tools, .wb-crow button, .wb-actions button, .composer");
      // 预览种子内容较长，矮窗口下对话停在底部、回合头在视口上方：
      // 先把对话滚到顶部检查回合头，再滚回底部（上滚会收起输入框）
      const scrollThread = (top) =>
        page.locator(".thread").evaluate(async (el, toTop) => {
          const frame = () =>
            new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            );
          // 输入框收起/展开会改变对话高度，滚两次直到停稳
          for (let i = 0; i < 3; i++) {
            el.scrollTop = toTop ? 0 : el.scrollHeight;
            await frame();
          }
        }, top);
      const aheadTop = await page
        .locator(".ahead")
        .first()
        .evaluate((node) => node.getBoundingClientRect().top);
      if (aheadTop < 0) {
        await scrollThread(true);
        await bounds(".ahead");
        await scrollThread(false);
        await page.locator(".composer .wb-model").waitFor();
      } else {
        await bounds(".ahead");
      }
      await click("选择模型");
      await page.locator(".model-picker").waitFor();
      await bounds(".pop.show, .model-picker, .mp-row, .mp-effort, .mp-manage");
      await shot("models");
      await click("选择模型");
      assert.equal(await page.locator(".pop.show").count(), 0);
      const options = page.getByRole("button", { name: "会话选项" });
      await options.click();
      const radii = await page.locator(".pop").evaluate((panel) => {
        const outer = getComputedStyle(panel);
        const inner = getComputedStyle(panel.querySelector(".mi"));
        return [
          parseFloat(outer.borderTopLeftRadius) - parseFloat(outer.paddingLeft),
          parseFloat(inner.borderTopLeftRadius),
        ];
      });
      assert.equal(radii[0], radii[1]);
      await page.getByRole("menuitem", { name: "重命名" }).click();
      if (width >= 960) {
        // 侧栏可见：原地重命名（全选），Esc 放弃，组合输入中的 Esc 不算
        const inline = page.locator("#side .sess input.tt-edit:focus");
        await inline.waitFor();
        await bounds("#side .sess input.tt-edit");
        await inline.dispatchEvent("keydown", {
          key: "Escape",
          isComposing: true,
          bubbles: true,
        });
        assert.equal(await inline.count(), 1);
        await page.keyboard.press("Escape");
        await page.locator("#side .sess input.tt-edit").waitFor({ state: "detached" });
      } else {
        // 侧栏收起：退回重命名对话框
        await page.locator(".dlg .tinput:focus").waitFor();
        await bounds(".dlg, .dlg .tinput, .dlg .btn");
        await page
          .locator(".dlg .tinput")
          .dispatchEvent("keydown", {
            key: "Escape",
            isComposing: true,
            bubbles: true,
          });
        assert.equal(await page.locator(".dlg").isVisible(), true);
        await page.keyboard.press("Escape");
        await page.locator(".task-options:focus").waitFor();
      }
      const open = async () => {
        if (width < 960) await click("展开侧边栏");
        await page.locator("#side .sess").first().waitFor();
      };
      await open();
      if (width < 960) {
        await shot("drawer");
        await bounds("#side .gearb, #side .nav button, #side .sbh");
        await page.keyboard.press("Escape");
        assert.equal(
          await page
            .locator(".sbopen")
            .evaluate((el) => el === document.activeElement),
          true,
        );
        await open();
      }
      const sessions = page.locator("#side .sess:visible");
      await sessions.first().press("ArrowDown");
      assert.equal(
        await sessions.nth(1).evaluate((el) => el === document.activeElement),
        true,
      );
      await page.keyboard.press("ArrowUp");
      assert.equal(
        await sessions.first().evaluate((el) => el === document.activeElement),
        true,
      );
      await click("深色");
      await page.locator('html[data-theme="dark"]').waitFor();
      await click("设置");
      await page.locator(".set-shell").waitFor();
      await page.getByRole("tab", { name: "通用" }).focus();
      await page.keyboard.press("ArrowDown");
      await page.getByRole("tab", { name: "外观", selected: true }).waitFor();
      await shot("settings");
      const appearanceSwitch = page
        .locator('.set-main [role="switch"]')
        .first();
      const checked = await appearanceSwitch.getAttribute("aria-checked");
      await appearanceSwitch.click();
      assert.notEqual(
        await appearanceSwitch.getAttribute("aria-checked"),
        checked,
      );
      await appearanceSwitch.press("Space");
      assert.equal(
        await appearanceSwitch.getAttribute("aria-checked"),
        checked,
      );
      await bounds(".set-dialog, .set-main, .set-close");
      for (const card of await page.locator(".scard").all()) {
        const reachable = await card.evaluate((node) => {
          const pane = node.closest(".set-main").getBoundingClientRect();
          node.scrollIntoView({ block: "end" });
          const r = node.getBoundingClientRect();
          return (
            r.left >= pane.left &&
            r.right <= pane.right &&
            r.bottom <= pane.bottom + 1 &&
            r.bottom > pane.top
          );
        });
        assert.ok(reachable, "应可滚动至每组设置的底部");
      }
      await page.keyboard.press("Escape");
      await page.locator(".set-dialog").waitFor({ state: "hidden" });
      await shot("dark");
      await page.locator(".tools .chg").click();
      await page.locator("#insp").waitFor();
      await bounds("#insp, #insp .ihead");
      await shot("changes");
      await click("收起右侧面板");
      await click("代码分栏");
      const divider = page.locator("#drag");
      await divider.press("End");
      await page.waitForFunction(
        () => document.querySelector(".chat").clientWidth >= 348,
      );
      await shot("code-end");
      const fits = async () => {
        const overflow = await page
          .locator(".mainc, .wb-crow, .wb-actions, .ctabs, .ihead, #v-new")
          .evaluateAll((nodes) =>
            nodes
              .filter((el) => el.scrollWidth > el.clientWidth + 1)
              .map((el) => el.className),
          );
        assert.deepEqual(overflow, []);
      };
      await fits();
      await divider.press("Home");
      assert.equal(await divider.getAttribute("aria-valuenow"), "320");
      await divider.press("ArrowLeft");
      assert.ok(Number(await divider.getAttribute("aria-valuenow")) > 320);
      await page.keyboard.press("Control+Shift+b");
      await page.locator("#insp").waitFor();
      assert.equal(await page.locator("#codecol").count(), 0);
      if (width >= 1100) await page.locator(".pane-side").press("End");
      await page.locator(".pane-insp").press("End");
      await shot("panes");
      await fits();
      await page.keyboard.press("Escape");
      await page.locator("#insp").waitFor({ state: "hidden" });
      await click("代码分栏");
      await click("会话详情");
      await page.locator(".dstack").waitFor();
      assert.equal(await page.locator("#codecol").count(), 0);
      await page.keyboard.press("Escape");
      await page.locator(".dstack").waitFor({ state: "hidden" });
      if (width < 1280) {
        await page.locator(".task-options").focus();
        await page.keyboard.press("Control+k");
        await page.locator(".pal input:focus").waitFor();
        await bounds(".pal, #palres");
        await page.keyboard.press("Escape");
        await page.locator(".task-options:focus").waitFor();
        for (const [tool, close] of [
          ["会话详情", "关闭会话详情"],
          ["代码分栏", "关闭代码分栏"],
        ]) {
          await click(tool);
          await page.getByRole("button", { name: close }).waitFor();
          await shot(tool);
          await click(close);
        }
        await page.locator(".wb-actions .btn").first().click();
        await page.locator("#v-review").waitFor();
        await bounds("header, #v-review, .rv-list, .rv-dpane, .rfoot");
        await shot("review");
        await page.getByRole("button", { name: /返回对话/ }).click();
        await open();
        await click("切换账号与查看额度");
        await page.getByRole("menuitem", { name: "用量与限制" }).click();
        await page.locator("#v-usage").waitFor();
        await bounds("#v-usage, .upbar, .ubody");
        await shot("usage");
        await click("关闭");
        await click("切换终端");
        await page.locator(".term").waitFor();
        await bounds(".term, .term .th, .term .th > button:last-child");
        await shot("terminal");
        await click("收起终端");
        for (const [name, id] of [
          ["笔记", "notes"],
          ["收件箱", "inbox"],
          ["自动化", "auto"],
          ["并行看板", "board"],
          ["新任务", "new"],
        ]) {
          await open();
          await click(name);
          await page.locator("#v-" + id).waitFor();
          await page
            .locator("#side")
            .waitFor({ state: width < 960 ? "hidden" : "visible" });
          await bounds(
            ".view, .view > .list, .view > .detail, .view .vhead, .view .wb-crow button",
          );
          await shot(id);
        }
        const editor = page.getByRole("textbox", { name: "任务指令" });
        await editor.fill("调整窗口后保留这条草稿");
        await page.setViewportSize({ width: 800, height: 540 });
        await page.keyboard.press("Control+Shift+b");
        await page.locator("#insp").waitFor();
        await bounds(".tools, .wb-crow .wb-send");
        await fits();
        await shot("minimum");
        await page.setViewportSize({ width, height });
        assert.equal(await editor.inputValue(), "调整窗口后保留这条草稿");
      }
      await page.close();
      console.log(`${width}px 通过`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await server.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

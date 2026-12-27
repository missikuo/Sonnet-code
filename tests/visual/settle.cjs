const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const { checkSource } = require("./tokens.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "test-results/ui-settle");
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

async function dispatchPointer(page, type, targetSelector, opts) {
  await page.evaluate(
    ({ type, targetSelector, opts }) => {
      const target = targetSelector
        ? document.querySelector(targetSelector)
        : document.elementFromPoint(opts.clientX, opts.clientY) || document.body;
      const ev = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        isPrimary: true,
        button: opts.button ?? 0,
        pointerId: opts.pointerId ?? 1,
        pointerType: opts.pointerType ?? "mouse",
        clientX: opts.clientX,
        clientY: opts.clientY,
      });
      target.dispatchEvent(ev);
    },
    { type, targetSelector, opts },
  );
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

    const protoPage = await context.newPage();
    await protoPage.route(/^https?:/, (route) => route.abort());
    await protoPage.emulateMedia({ reducedMotion: "reduce" });
    await protoPage.goto(pathToFileURL(path.join(ROOT, "design/prototype.html")).href);

    await page.goto(dist.url, { waitUntil: "networkidle" });
    await page.locator(".app").waitFor();
    await page.locator("#szone").waitFor({ state: "visible" });

    // 4-way static screenshots vs prototype
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await protoPage.setViewportSize({ width, height: 900 });
      for (const theme of ["light", "dark"]) {
        await page.locator(`.thseg button[aria-label="${theme === "light" ? "浅色" : "深色"}"]`).click();
        await page.mouse.move(0, 0);
        await page.waitForFunction((t) => {
          if (document.documentElement.dataset.theme !== t) return false;
          const active = document.querySelector(t === "light" ? ".thseg .tl" : ".thseg .td");
          const inactive = document.querySelector(t === "light" ? ".thseg .td" : ".thseg .tl");
          if (!active || !inactive) return false;
          const activeBg = getComputedStyle(active).backgroundColor;
          const inactiveBg = getComputedStyle(inactive).backgroundColor;
          // 选中态背景读语义令牌 --raised（随主题 / 配色切换），用探针元素解析成 rgb 再比对
          const probe = document.createElement("i");
          probe.style.cssText = "position:absolute;visibility:hidden;background:var(--raised)";
          document.body.append(probe);
          const targetBg = getComputedStyle(probe).backgroundColor;
          const clearBg = (probe.style.background = "var(--clear)", getComputedStyle(probe).backgroundColor);
          probe.remove();
          return activeBg === targetBg && inactiveBg === clearBg;
        }, theme);
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(OUT, `app-${theme}-${width}.png`) });
        if (width === 1440) {
          await protoPage.evaluate(async (t) => {
            window.setTheme(t);
            await document.fonts.ready;
          }, theme);
          await protoPage.waitForTimeout(100);
          await protoPage.screenshot({ path: path.join(OUT, `proto-${theme}-${width}.png`) });
        }
      }
    }

    await protoPage.close();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.thseg button[aria-label="深色"]').click();
    await page.mouse.move(0, 0);

    // 1. Expand upward & collapse back
    const collapsedBox = await page.locator("#szone").boundingBox();
    const footBox = await page.locator(".sfoot-wrap").boundingBox();
    assert.ok(collapsedBox.y + collapsedBox.height <= footBox.y, "已沉淀区应固定在底栏上方");
    const idleSettleAnim = await page.evaluate(
      () => document.querySelector("#szone .sz-ic .gl.sg").getAnimations({ subtree: true }).length,
    );
    assert.equal(idleSettleAnim, 0, "平时沉淀字形应静止");

    await page.locator("#szone .sz-head").click();
    await page.waitForTimeout(300);
    const expandedBox = await page.locator("#szone").boundingBox();
    assert.ok(expandedBox.y < collapsedBox.y, "点开已沉淀应向上展开");
    assert.ok(Math.abs(expandedBox.y + expandedBox.height - (collapsedBox.y + collapsedBox.height)) < 2);
    await page.locator("#szone .sz-head").click();
    await page.waitForTimeout(300);

    // 2. 只按下不移动（或移动不超过阈值）不应拿起
    const targetRow = '#slist .sess[data-task-id="00000000-0000-4000-8000-000000000102"]';
    const rowBox = await page.locator(targetRow).boundingBox();
    const rowCx = rowBox.x + rowBox.width / 2;
    const rowCy = rowBox.y + rowBox.height / 2;
    await dispatchPointer(page, "pointerdown", targetRow, { clientX: rowCx, clientY: rowCy, pointerId: 10 });
    await page.waitForTimeout(100);
    await dispatchPointer(page, "pointermove", null, { clientX: rowCx + 2, clientY: rowCy, pointerId: 10 });
    await page.waitForTimeout(400);
    assert.equal(await page.locator(".sghost").count(), 0, "按住不动或移动 ≤4px 不应开始拖拽（桌面端不再用长按）");
    await dispatchPointer(page, "pointerup", null, { clientX: rowCx + 2, clientY: rowCy, pointerId: 10 });

    // 3. 按下并移动超过阈值 -> Escape cancels drag without settling or stopping task
    await page.mouse.move(rowCx, rowCy);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(rowCx + 8, rowCy, { steps: 2 });
    await page.locator(".sghost.lift").waitFor({ state: "visible" });
    assert.equal(await page.locator("#szone.armed").count(), 1);
    const armedHint = await page.evaluate(() => getComputedStyle(document.querySelector("#szone .sz-t"), "::after").content);
    assert.match(armedHint, /拖到这里/);
    // Poetic Glyphs 的完成态是静帧：拿起时只靠沉淀区高亮与文案提示，字形本身不动
    const armedAnim = await page.evaluate(
      () => document.querySelector("#szone .sz-ic .gl.sg").getAnimations({ subtree: true }).length,
    );
    assert.equal(armedAnim, 0, "拖动拿起时沉淀字形仍为静帧");

    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#szone.armed").count(), 0, "Esc 应立即解除沉淀区高亮");
    await page.locator(".sghost").waitFor({ state: "detached", timeout: 2000 });
    await page.mouse.up();
    assert.equal(await page.locator(".sghost").count(), 0, "Esc 应取消拖动并移除浮层");
    assert.equal(await page.locator("#szone.armed").count(), 0);
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "0", "Esc 取消不应沉淀");
    assert.equal(await page.locator(".toast.show").count(), 0);

    // 4. Drag outside -> snap back, no settle
    await page.mouse.move(rowCx, rowCy);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(rowCx + 8, rowCy, { steps: 2 });
    await page.mouse.move(rowCx + 240, rowCy + 100, { steps: 6 });
    await page.waitForTimeout(60);
    assert.equal(await page.locator("#szone.over").count(), 0);
    await page.mouse.up();
    await page.locator(".sghost").waitFor({ state: "detached", timeout: 2000 });
    assert.equal(await page.locator(".sghost").count(), 0);
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "0");

    // 5. pointercancel（如系统抢走指针）干净取消，不沉淀
    await dispatchPointer(page, "pointerdown", targetRow, { clientX: rowCx, clientY: rowCy, pointerId: 21 });
    await dispatchPointer(page, "pointermove", null, { clientX: rowCx + 8, clientY: rowCy, pointerId: 21 });
    await page.locator(".sghost").waitFor({ state: "visible" });
    const szBox = await page.locator("#szone .sz-head").boundingBox();
    await dispatchPointer(page, "pointermove", null, { clientX: szBox.x + 60, clientY: szBox.y + 18, pointerId: 21 });
    assert.equal(await page.locator("#szone.over").count(), 1);
    const overHint = await page.evaluate(() => getComputedStyle(document.querySelector("#szone .sz-t"), "::after").content);
    assert.match(overHint, /松手沉淀/);
    await dispatchPointer(page, "pointercancel", null, { clientX: szBox.x + 60, clientY: szBox.y + 18, pointerId: 21 });
    await page.locator(".sghost").waitFor({ state: "detached", timeout: 2000 });
    assert.equal(await page.locator(".sghost").count(), 0);
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "0", "pointercancel 不应提交沉淀");

    // 6. Mouse drag onto #szone -> capture mid-drag screenshot -> drop -> settle + toast + Ctrl Z undo restores original index & unread
    const beforeTitles = await page.locator("#slist .sess:not(.child) .tt").allTextContents();
    assert.deepEqual(beforeTitles, ["优化侧栏与会话详情布局", "升级 Vite 与构建配置"]);
    await page.mouse.move(rowCx, rowCy);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(rowCx + 8, rowCy, { steps: 2 });
    await page.mouse.move(szBox.x + szBox.width / 2, szBox.y - 10, { steps: 10 });
    await page.waitForTimeout(200);
    assert.equal(await page.locator("#szone.over").count(), 1);
    assert.equal(await page.locator(".sghost.near").count(), 1);
    await page.screenshot({ path: path.join(OUT, "app-dark-1440-drag-over.png") });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2500 });

    assert.equal(await page.locator("#szone .s-cnt").textContent(), "1");
    assert.deepEqual(await page.locator("#slist .sess:not(.child) .tt").allTextContents(), ["优化侧栏与会话详情布局"]);
    await page.locator(".toast.show", { hasText: "已沉淀「升级 Vite 与构建配置」" }).waitFor({ state: "visible" });
    await page.waitForTimeout(140);
    await page.locator("#szone .sz-head").click();
    await page.locator("#szone.open").waitFor();
    await page.waitForTimeout(360);
    await page.screenshot({ path: path.join(OUT, "app-dark-1440-expanded-toast.png") });

    // Drag back from expanded settled zone into #slist -> restores, then Ctrl+Z re-settles
    const settledRow = '#szone .sess[data-task-id="00000000-0000-4000-8000-000000000102"]';
    const srBox = await page.locator(settledRow).boundingBox();
    const slBox = await page.locator("#slist").boundingBox();
    await page.mouse.move(srBox.x + srBox.width / 2, srBox.y + srBox.height / 2);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(srBox.x + srBox.width / 2 + 8, srBox.y + srBox.height / 2, { steps: 2 });
    await page.locator(".sghost").waitFor({ state: "visible" });
    assert.equal(await page.locator("#slist.restore-armed").count(), 1, "从已沉淀拿起应高亮进行中列表");
    await page.mouse.move(slBox.x + slBox.width / 2, slBox.y + 40, { steps: 10 });
    await page.waitForTimeout(160);
    assert.equal(await page.locator("#slist.restore-over").count(), 1, "拖入进行中列表应显示松手移回提示");
    await page.screenshot({ path: path.join(OUT, "app-dark-1440-restore-over.png") });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2500 });
    assert.deepEqual(await page.locator("#slist .sess:not(.child) .tt").allTextContents(), beforeTitles);
    await page.locator(".toast.show", { hasText: "已移回进行中「升级 Vite 与构建配置」" }).waitFor({ state: "visible" });
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2000 });
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "1", "撤销移回后应重新回到已沉淀");

    // Drag-back Esc cancel check
    await page.waitForTimeout(420);
    const srBoxCancel = await page.locator(settledRow).boundingBox();
    await page.mouse.move(srBoxCancel.x + srBoxCancel.width / 2, srBoxCancel.y + srBoxCancel.height / 2);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(srBoxCancel.x + srBoxCancel.width / 2 + 8, srBoxCancel.y + srBoxCancel.height / 2, { steps: 2 });
    await page.locator(".sghost").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.locator(".sghost").waitFor({ state: "detached", timeout: 2000 });
    await page.mouse.up();
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "1", "Esc 取消拖回不应移回进行中");

    // Drag back into #slist so subsequent pointer-settle test starts from 进行中
    const srBox2 = await page.locator(settledRow).boundingBox();
    await page.mouse.move(srBox2.x + srBox2.width / 2, srBox2.y + srBox2.height / 2);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(srBox2.x + srBox2.width / 2 + 8, srBox2.y + srBox2.height / 2, { steps: 2 });
    await page.mouse.move(slBox.x + slBox.width / 2, slBox.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2500 });
    assert.deepEqual(await page.locator("#slist .sess:not(.child) .tt").allTextContents(), beforeTitles);

    // 7. 合成指针拖入 #szone 完成沉淀，点「撤销」恢复
    const rowBox2 = await page.locator(targetRow).boundingBox();
    await dispatchPointer(page, "pointerdown", targetRow, {
      clientX: rowBox2.x + rowBox2.width / 2,
      clientY: rowBox2.y + rowBox2.height / 2,
      pointerId: 33,
    });
    await dispatchPointer(page, "pointermove", null, {
      clientX: rowBox2.x + rowBox2.width / 2 + 8,
      clientY: rowBox2.y + rowBox2.height / 2,
      pointerId: 33,
    });
    const szHead2 = await page.locator("#szone .sz-head").boundingBox();
    await dispatchPointer(page, "pointermove", null, {
      clientX: szHead2.x + szHead2.width / 2,
      clientY: szHead2.y + 18,
      pointerId: 33,
    });
    await dispatchPointer(page, "pointerup", null, {
      clientX: szHead2.x + szHead2.width / 2,
      clientY: szHead2.y + 18,
      pointerId: 33,
    });
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2500 });
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "1", "松手在沉淀区应完成沉淀");
    await page.waitForTimeout(420);
    await page.locator(".toast.show button", { hasText: "撤销" }).click();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2000 });
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "0");
    assert.deepEqual(await page.locator("#slist .sess:not(.child) .tt").allTextContents(), beforeTitles);

    // 8. Reduced motion still settles cleanly without animation hang
    await page.emulateMedia({ reducedMotion: "reduce" });
    const rowBox3 = await page.locator(targetRow).boundingBox();
    await page.mouse.move(rowBox3.x + rowBox3.width / 2, rowBox3.y + rowBox3.height / 2);
    await page.mouse.down();
    // 桌面端：移动超过拖拽阈值（4px）即拿起
    await page.mouse.move(rowBox3.x + rowBox3.width / 2 + 8, rowBox3.y + rowBox3.height / 2, { steps: 2 });
    const szHead3 = await page.locator("#szone .sz-head").boundingBox();
    await page.mouse.move(szHead3.x + szHead3.width / 2, szHead3.y + 18, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2000 });
    assert.equal(await page.locator("#szone .s-cnt").textContent(), "1", "减少动态效果下仍应能完成沉淀");

    // 9. Ctrl 1-9 strictly follows current visible sidebar order
    await page.waitForTimeout(420);
    await page.locator("#szone .sz-head").click(); // collapse
    await page.waitForFunction(() => !document.querySelector("#szone")?.classList.contains("open"));
    await page.waitForTimeout(260);
    // 预览种子里根会话带子会话（旁聊 / 子代理）；先收起，只比较根会话的可见顺序
    await page.locator('#slist .sess[data-task-id$="101"] .s-chev').click();
    await page.keyboard.press("Control+1");
    await page.waitForFunction(() => document.querySelector("header .crumb b")?.textContent === "优化侧栏与会话详情布局");
    await page.keyboard.press("Control+2");
    await page.waitForTimeout(100);
    assert.equal(await page.locator("header .crumb b").textContent(), "优化侧栏与会话详情布局", "折叠时 Ctrl+2 不应选中隐藏的已沉淀项");
    await page.locator("#szone .sz-head").click(); // expand
    await page.locator("#szone.open").waitFor();
    await page.keyboard.press("Control+2");
    await page.waitForFunction(() => document.querySelector("header .crumb b")?.textContent === "升级 Vite 与构建配置");
    assert.equal(await page.locator("header .crumb b").textContent(), "升级 Vite 与构建配置", "展开时 Ctrl+2 应按可见顺序选中已沉淀项");


    // 10. 沉淀改为手动状态（PR2）：打开 / 读过不会让会话掉进沉淀区
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#szone").waitFor({ state: "visible" });
    const doneId = "00000000-0000-4000-8000-000000000101";
    const doneRow = `#slist .sess[data-task-id="${doneId}"]`;
    const crumb = () => page.locator("header .crumb b").textContent();
    const settledCount = () => page.locator("#szone .s-cnt").textContent();

    // 10a. 已完成 + 打开（清掉未读）→ 仍留在进行中
    await page.locator(doneRow).click();
    await page.waitForFunction((sel) => !document.querySelector(sel)?.classList.contains("unread"), doneRow);
    await page.waitForTimeout(300);
    assert.equal(await page.locator(doneRow).count(), 1, "已完成并读过的会话应留在进行中");
    assert.equal(await settledCount(), "0", "打开已完成会话不应自动沉淀");

    // 10b. 行内「沉淀」按钮：沉淀当前打开的会话 → 选中跳到下一条；Ctrl+Z 撤销并回到原会话
    await page.locator(doneRow).hover();
    await page.locator(`${doneRow} .s-act`).waitFor({ state: "visible" });
    await page.locator(`${doneRow} .s-act`).click();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2500 });
    await page.locator(".toast.show", { hasText: "已沉淀「优化侧栏与会话详情布局」" }).waitFor({ state: "visible" });
    assert.match(await page.locator(".toast.show").textContent(), /撤销\s*Ctrl Z/);
    await page.waitForFunction(() => document.querySelector("header .crumb b")?.textContent === "升级 Vite 与构建配置");
    assert.equal(await crumb(), "升级 Vite 与构建配置", "沉淀打开的会话后应跳到下一条");
    await page.mouse.move(700, 450);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2000 });
    assert.equal(await page.locator(doneRow).count(), 1, "Ctrl+Z 应把会话恢复到进行中");
    await page.waitForFunction(() => document.querySelector("header .crumb b")?.textContent === "优化侧栏与会话详情布局");

    // 10c. 右键菜单与 T3 对齐
    await page.locator(doneRow).click({ button: "right" });
    await page.locator(".pop.show[role=menu]").waitFor();
    const menuLabels = await page.locator('.pop.show [role^="menuitem"] [data-label]').allTextContents();
    for (const label of ["置顶", "沉淀", "标为未读", "重命名…", "复制会话 ID", "删除…"]) {
      assert.ok(menuLabels.includes(label), `右键菜单缺少「${label}」: ${menuLabels.join(" / ")}`);
    }
    assert.equal(await page.locator('.pop.show [role^="menuitem"][data-danger] [data-label]').textContent(), "删除…", "删除应为红色危险项");
    await page.locator('.pop.show [role^="menuitem"]', { hasText: "沉淀" }).first().click();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2500 });
    await page.waitForTimeout(420);

    // 10d. 拖出沉淀区 → 打开 → 仍留在进行中（不再弹回）
    await page.locator("#szone .sz-head").click();
    await page.locator("#szone.open").waitFor();
    await page.waitForTimeout(360);
    const sRow = `#szone .sess[data-task-id="${doneId}"]`;
    const sBox = await page.locator(sRow).boundingBox();
    const listBox = await page.locator("#slist").boundingBox();
    await page.mouse.move(sBox.x + sBox.width / 2, sBox.y + sBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sBox.x + sBox.width / 2 + 8, sBox.y + sBox.height / 2, { steps: 2 });
    await page.locator(".sghost").waitFor({ state: "visible" });
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2500 });
    await page.locator(".sghost").waitFor({ state: "detached", timeout: 2000 });
    await page.locator(doneRow).click();
    await page.waitForTimeout(500);
    assert.equal(await page.locator(doneRow).count(), 1, "拖出沉淀区后打开，应留在进行中");
    assert.equal(await settledCount(), "0", "拖出后打开不应弹回沉淀区");

    // 10e. Ctrl+Shift+S 沉淀当前会话，Ctrl+Z 撤销
    await page.locator(doneRow).focus();
    await page.keyboard.press("Control+Shift+S");
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "1", null, { timeout: 2500 });
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector("#szone .s-cnt")?.textContent === "0", null, { timeout: 2000 });
    await page.waitForTimeout(420);

    // 10f. F2 原地重命名：全选、Esc 取消、Enter 保存
    await page.locator(doneRow).click();
    await page.keyboard.press("F2");
    const renameInput = page.locator(`${doneRow} input.tt-edit`);
    await renameInput.waitFor();
    assert.ok(await renameInput.evaluate((el) => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length), "重命名输入框应获得焦点并全选");
    await page.keyboard.type("不保存");
    await page.keyboard.press("Escape");
    await renameInput.waitFor({ state: "detached" });
    assert.equal(await page.locator(`${doneRow} .tt`).textContent(), "优化侧栏与会话详情布局", "Esc 应放弃重命名");
    await page.keyboard.press("F2");
    await renameInput.waitFor();
    await page.keyboard.type("侧栏重命名测试");
    await page.keyboard.press("Enter");
    await renameInput.waitFor({ state: "detached" });
    assert.equal(await page.locator(`${doneRow} .tt`).textContent(), "侧栏重命名测试", "Enter 应保存新名称");

    // 10g. 删除先确认，默认焦点在「取消」，Esc 不删除
    await page.locator(doneRow).click({ button: "right" });
    await page.locator('.pop.show [role^="menuitem"][data-danger]').click();
    await page.locator(".dlg.show").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "取消", "删除确认框默认焦点应在取消");
    await page.keyboard.press("Escape");
    await page.locator(".dlg.show").waitFor({ state: "detached" });
    assert.equal(await page.locator(doneRow).count(), 1, "取消删除不应删掉会话");

    console.log("settle verification passed:", { out: OUT });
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

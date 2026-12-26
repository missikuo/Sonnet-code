const assert = require("node:assert/strict");
const { mkdir, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { withDesktop } = require("./harness.cjs");

withDesktop(async ({ page, profile, output }) => {
  page.setDefaultTimeout(10000);
  const invoke = (name, input) =>
    page.evaluate(
      ([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args),
      [name, input],
    );
  const repo = path.join(profile, "工作区-Sonnet-12");
  await mkdir(repo);
  const workspace = await invoke("open_workspace", { path: repo });
  const account = await invoke("add_profile", {
    provider: "pi",
    label: "本地验证",
    models: [],
  });
  const sessions = path.join(account.isolated_home, "sessions");
  await mkdir(sessions, { recursive: true });
  const { preferences } = await invoke("desktop_snapshot");
  await invoke("save_preferences", {
    preferences: { ...preferences, onboarded: true, reduce_motion: true },
  });

  const thread = page.getByRole("region", { name: "会话消息" });
  const expanded = page.locator("#w-comp textarea");
  const mini = page.getByRole("button", { name: "展开输入框" });
  const newest = page.getByRole("button", { name: "回到最新" });
  const position = () => thread.evaluate((el) => el.scrollTop);
  const atBottom = () =>
    page.waitForFunction(() => {
      const el = document.getElementById("w-thread");
      return (
        el &&
        el.scrollHeight - el.clientHeight > 144 &&
        el.scrollHeight - el.clientHeight - el.scrollTop <= 1
      );
    });
  const frames = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        }),
    );

  await page.setViewportSize({ width: 1120, height: 620 });
  for (const count of [3, 24]) {
    const file = path.join(sessions, `conversation-${count}.jsonl`);
    const timestamp = new Date().toISOString();
    const name = `滚动测试 · ${count} 轮`;
    const messages = [
      { type: "session", id: `thread-scroll-${count}`, cwd: repo, timestamp },
      { type: "session_info", name, timestamp },
    ];
    const content = (role, text) => ({
      type: "message",
      timestamp,
      message: { role, content: [{ type: "text", text }] },
    });
    for (let i = 1; i <= count; i++) {
      messages.push(content("user", `检查第 ${i} 轮 · Sonnet / Windows 11`));
      messages.push(
        content(
          "assistant",
          Array.from(
            { length: 12 },
            (_, line) =>
              `第 ${i} 轮，项目记录 ${line + 1}：检查 \`src/App.tsx\`，共处理 12 项；当前分支 \`feat/sidebar-navigation\`。`,
          ).join("\n\n"),
        ),
      );
    }
    await writeFile(
      file,
      messages.map((entry) => JSON.stringify(entry)).join("\n"),
    );
    const task = await invoke("import_external_session", {
      workspaceId: workspace.id,
      path: file,
      profileId: account.id,
      model: "test/pi",
    });
    assert.equal(task.turns.length, count);
    if (count === 3) {
      await invoke("set_active", {
        workspaceId: workspace.id,
        taskId: task.id,
        visible: true,
      });
      await page.reload({ waitUntil: "domcontentloaded" });
    }
    await page.locator(`.sess[data-task-id="${task.id}"]`).click();
    await page.locator(".crumb").getByText(name, { exact: true }).waitFor();
    await page
      .getByRole("button", { name: new RegExp(`^跳到第 ${count} 轮`) })
      .waitFor();
    await expanded.waitFor();
    await atBottom().catch(async (error) => {
      console.log(
        name,
        await thread.evaluate((el) => ({
          top: el.scrollTop,
          end: el.scrollHeight - el.clientHeight,
          showJump: document.querySelector(".wb-jump-wrap")?.textContent,
          range: [...el.querySelectorAll("[data-turn]")].map(
            (node) => node.dataset.turn,
          ),
        })),
      );
      throw error;
    });
    const bottom = await position();
    await thread.hover();
    await page.mouse.wheel(0, -72);
    await mini.waitFor();
    await frames();
    assert.ok(
      Math.abs((await position()) - bottom + 72) <= 2,
      `${count} turns: scroll anchor moved`,
    );
    await mini.click();
    await expanded.waitFor();
    await frames();
    assert.ok(
      Math.abs((await position()) - bottom + 72) <= 2,
      `${count} turns: typing moved the scroll anchor`,
    );
    await newest.click();
    await atBottom();
    assert.equal(await mini.isVisible(), false);
    await page.getByRole("button", { name: /^跳到第 1 轮/ }).click();
    await page.waitForFunction(
      () => document.getElementById("w-thread")?.scrollTop <= 30,
    );
    await mini.waitFor();
    await newest.click();
    await atBottom();
    await page.screenshot({
      path: path.join(output, `thread-navigation-${count}.png`),
    });
  }

  const open = page.getByRole("button", { name: "展开侧边栏" });
  const close = page.getByRole("button", { name: "收起侧边栏" });
  const anchor = await close.boundingBox();
  await close.click();
  await open.waitFor();
  assert.deepEqual(await open.boundingBox(), anchor);
  await page.setViewportSize({ width: 800, height: 620 });
  await open.click();
  const drawer = page.getByRole("dialog", { name: "项目与会话" });
  const drawerClose = drawer.getByRole("button", { name: "收起侧边栏" });
  await drawerClose.waitFor();
  assert.deepEqual(await drawerClose.boundingBox(), anchor);
  await page.keyboard.press("Escape");
  await open.waitFor();
  assert.equal(
    await open.evaluate((el) => document.activeElement === el),
    true,
  );
  console.log(
    "Windows WebView2: imported threads, scroll anchor, return to latest, and sidebar focus passed",
  );
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

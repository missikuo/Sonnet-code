const assert = require("node:assert/strict");
const path = require("node:path");
const { mkdir } = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const { withDesktop } = require("./harness.cjs");

withDesktop(async ({ page, profile, output }) => {
  page.setDefaultTimeout(10000);
  await page.locator(".win").waitFor();
  await page.waitForLoadState("networkidle");
  const invoke = (cmd, args) =>
    page.evaluate(
      ([name, input]) => window.__TAURI_INTERNALS__.invoke(name, input),
      [cmd, args],
    );
  const maximized = () =>
    invoke("plugin:window|is_maximized", { label: "main" });
  const initial = await maximized();
  for (const expected of [!initial, initial]) {
    await page.locator(".win .maximize").click();
    await page
      .locator(".win")
      .getByRole("button", { name: expected ? "还原" : "最大化" })
      .waitFor();
    assert.equal(await maximized(), expected);
  }
  const repo = path.join(profile, "workspace-with-a-long-project-name");
  await mkdir(repo);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
  const ws = await invoke("open_workspace", { path: repo });
  const task = await invoke("create_task", { workspaceId: ws.id });
  const { preferences } = await invoke("desktop_snapshot");
  await invoke("save_preferences", {
    preferences: { ...preferences, onboarded: true },
  });
  await invoke("set_active", {
    workspaceId: ws.id,
    taskId: task.id,
    visible: true,
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#v-new").waitFor();
  await page.setViewportSize({ width: 800, height: 540 });
  await page.keyboard.press("Control+Shift+b");
  await page.locator("#insp .win").waitFor();
  for (const key of ["Home", "End"]) {
    await page.locator(".pane-insp").press(key);
    await page.screenshot({ path: path.join(output, `window-${key}.png`) });
    const broken = await page
      .locator(
        ".ihead, .ihead button, .win, .newpage, #v-new, .wb-crow, [data-composer-action], .nopts",
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.right > innerWidth ||
              r.bottom > innerHeight ||
              r.left < 0 ||
              el.scrollWidth > el.clientWidth + 1 ||
              (el.matches("button") && r.width < 24)
            );
          })
          .map((el) => el.className),
      );
    assert.deepEqual(broken, []);
  }
  await page.keyboard.press("Escape");
  await page.locator("header .win").waitFor();
  await page.keyboard.press("Control+,");
  await page.locator(".set-dialog").waitFor();
  await page.keyboard.press("Control+n");
  assert.equal(await page.locator(".set-dialog").isVisible(), true);
  await page.keyboard.press("Escape");
  await page.locator(".set-dialog").waitFor({ state: "hidden" });
  console.log("Windows 窗口最大化与还原、任务监控、新会话和设置快捷键通过");
}, process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const { withDesktop } = require("./harness.cjs");
const assert = require("node:assert/strict");
const { mkdir } = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

withDesktop(async ({ page, profile, output }) => {
  page.setDefaultTimeout(10000);
  const invoke = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args],
    );
  const repo = path.join(profile, "branch-test");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@sonnet.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "init",
  );
  git("branch", "feature/check");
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
  await page.reload();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const choose = async () => {
    await page.getByRole("searchbox").fill("feature/");
    await page
      .locator(".choice-row")
      .filter({ hasText: "feature/check" })
      .click();
  };
  await page.locator("#v-new").waitFor();
  if (await button("当前目录").count()) {
    await button("当前目录").click();
    await page.getByRole("menuitemcheckbox", { name: /独立工作树/ }).click();
  }
  await button("选择工作树基准分支").click();
  await choose();
  await page.getByText("基于 feature/check", { exact: true }).waitFor();
  assert.equal(git("branch", "--show-current"), "main");
  await page.reload();
  await page.getByText("基于 feature/check", { exact: true }).waitFor();
  await button("新建工作树").click();
  await page.getByRole("menuitemcheckbox", { name: /当前目录/ }).click();
  await button("分支操作").click();
  await choose();
  await page.locator(".dlg.show").getByText("切换", { exact: true }).click();
  await page
    .locator(".branch-picker")
    .filter({ hasText: "feature/check" })
    .waitFor();
  assert.equal(git("branch", "--show-current"), "feature/check");
  await page.screenshot({ path: path.join(output, "local-branch.png") });
  console.log("工作树基准持久化、本地分支切换验证通过");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

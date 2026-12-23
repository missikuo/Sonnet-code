const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { withDesktop } = require("./harness.cjs");

withDesktop(async ({ page, profile, output }) => {
  const invoke = (command, args = {}) =>
    page.evaluate(
      ([name, input]) => window.__TAURI_INTERNALS__.invoke(name, input),
      [command, args],
    );
  const repo = path.join(profile, "repo");
  await mkdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      windowsHide: true,
    });
  git("init", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Sonnet Test");
  git("config", "user.email", "test@sonnet.invalid");
  git("config", "commit.gpgsign", "false");
  const file = path.join(repo, "review.txt");
  const base = Array.from(
    { length: 32 },
    (_, index) => `line ${index + 1}\n`,
  ).join("");
  await writeFile(file, base);
  git("add", "review.txt");
  git("commit", "-m", "review fixture");
  await writeFile(
    file,
    base
      .replace("line 1\n", "first change\n")
      .replace("line 32\n", "last change\n"),
  );

  const ws = await invoke("open_workspace", { path: repo });
  const task = await invoke("create_task", { workspaceId: ws.id });
  await invoke("edit_task", {
    taskId: task.id,
    edit: {
      kind: "options",
      profile_id: null,
      model: null,
      effort: null,
      mode: "Auto",
      dir: "current",
    },
  });
  const { preferences } = await invoke("desktop_snapshot");
  await invoke("save_preferences", {
    preferences: { ...preferences, onboarded: true },
  });
  await invoke("set_active", {
    workspaceId: ws.id,
    taskId: task.id,
    visible: true,
  });
  await invoke("git_refresh", { taskId: task.id });
  await page.reload();
  await page.waitForSelector(".composer textarea", { timeout: 15000 });
  await page.keyboard.press("Control+Shift+B");
  await page.getByRole("button", { name: "审阅全部变更" }).click();
  await page.getByRole("heading", { name: "代码审阅" }).waitFor();
  await page.getByRole("button", { name: "暂存此块" }).first().click();
  const until = async (fn) => {
    const timeout = Date.now() + 15000;
    while (!(await fn())) {
      if (Date.now() > timeout) {
        await page.screenshot({ path: path.join(output, "review-error.png") });
        throw Error("等待真实 Git 状态超时 " + git("status", "--short"));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  await until(async () =>
    (await invoke("git_changes", { taskId: task.id })).some(
      (c) => c.index === "M" && c.worktree === "M",
    ),
  );
  const index = git("show", ":review.txt");
  assert.match(index, /first change/);
  assert.doesNotMatch(index, /last change/);

  await page.getByRole("button", { name: "恢复此块" }).last().click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await page
    .getByText("last change", { exact: true })
    .waitFor({ state: "detached" });
  await until(
    async () => !(await readFile(file, "utf8")).includes("last change"),
  );
  assert.equal(
    await readFile(file, "utf8"),
    base.replace("line 1\n", "first change\n"),
  );
  await page
    .getByRole("button", { name: "在 新文件第 1 行 添加评论" })
    .last()
    .click();
  await page.getByRole("textbox", { name: /行内评论/ }).fill("检查第一处修改");
  await page.getByRole("button", { name: "添加评论", exact: true }).click();
  await page.getByText("检查第一处修改", { exact: true }).waitFor();
  await until(
    async () =>
      (await invoke("get_task", { taskId: task.id })).files[0].comments.length >
      0,
  );
  const saved = await invoke("get_task", { taskId: task.id });
  assert.equal(saved.files[0].comments[0].text, "检查第一处修改");

  await page.getByRole("combobox", { name: "差异范围" }).selectOption("commit");
  const head = git("rev-parse", "HEAD").trim();
  await page
    .getByRole("combobox", { name: "提交", exact: true })
    .selectOption(head);
  await page.getByText("line 32", { exact: true }).first().waitFor();
  assert.equal(
    await page.getByRole("button", { name: "暂存文件", exact: true }).count(),
    0,
  );
  await page.screenshot({ path: path.join(output, "review-commit.png") });

  await page
    .getByRole("radiogroup", { name: "变更来源" })
    .getByRole("radio", { name: "未提交" })
    .click();
  await page.getByText("检查第一处修改", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, "review-comment.png") });
  console.log("审阅指定提交、按块暂存和恢复、行内评论持久化通过");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

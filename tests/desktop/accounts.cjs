const { withDesktop } = require("./harness.cjs");
const assert = require("node:assert/strict");
const { mkdir } = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

withDesktop(async ({ page, profile, output }) => {
  const invoke = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args],
    );
  const repo = path.join(profile, "repo");
  await mkdir(repo);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
  const homes = new Set();
  const accounts = [];
  for (const provider of ["codex", "antigravity", "pi"]) {
    for (let i = 0; i < 2; i++) {
      const p = await invoke("add_profile", {
        provider,
        label: provider + "-" + i,
        models: [],
      });
      assert.ok(
        p.isolated_home.startsWith(path.join(profile, "data", "profiles")),
      );
      assert.ok(!homes.has(p.isolated_home));
      homes.add(p.isolated_home);
      accounts.push(p);
      const status = await invoke("profile_status", { profileId: p.id });
      console.log(provider, i, status.state, Boolean(status.version));
      assert.equal(status.state, "signed_out");
      assert.ok(status.version);
      await assert.rejects(
        invoke("update_profile", { profile: { ...p, isolated_home: repo } }),
      );
    }
  }
  const login = invoke("login_profile", { profileId: accounts[4].id }).then(
    () => false,
    () => true,
  );
  await page.waitForFunction(
    async (id) =>
      !!(await window.__TAURI_INTERNALS__.invoke("profile_login_url", {
        profileId: id,
      })),
    accounts[4].id,
    { timeout: 20000 },
  );
  await invoke("cancel_profile_login", { profileId: accounts[4].id });
  assert.equal(await login, true);
  assert.equal(
    (await invoke("profile_status", { profileId: accounts[4].id })).state,
    "signed_out",
  );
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
  await page.waitForSelector(".composer textarea", { timeout: 15000 });
  await page
    .locator(".composer textarea")
    .first()
    .evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(
        new File(["fixture"], "剪贴板.txt", { type: "text/plain" }),
      );
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    });
  await page
    .getByText("剪贴板.txt", { exact: true })
    .first()
    .waitFor({ timeout: 5000 });
  await assert.doesNotReject(async () => {
    const end = Date.now() + 5000;
    let draft;
    do {
      await new Promise((resolve) => setTimeout(resolve, 100));
      draft = await invoke("get_task", { taskId: task.id });
    } while (draft.refs[0]?.kind !== "attachment" && Date.now() < end);
    assert.equal(draft.refs[0]?.kind, "attachment");
  });
  await page.reload();
  await page.waitForSelector(".composer textarea", { timeout: 15000 });
  const snapshot = await invoke("desktop_snapshot");
  assert.equal(snapshot.active_task, task.id);
  assert.equal(
    snapshot.workspaces[0].tasks.find((t) => t.id === task.id).refs[0]?.name,
    "剪贴板.txt",
  );
  await page.screenshot({ path: path.join(output, "accounts-reload.png") });
  await page
    .getByText("剪贴板.txt", { exact: true })
    .first()
    .waitFor({ timeout: 5000 });
  await page.screenshot({ path: path.join(output, "accounts-paste.png") });
  await page.locator('.sfoot-bar button[aria-label="设置"]').click();
  await page.getByRole("tab", { name: "对话与交互" }).click();
  const group = page.getByRole("radiogroup", { name: "自动压缩" });
  const idle = page.getByRole("switch", { name: "空闲时压缩 Codex 会话" });
  assert.equal(await group.getByRole("radio", { name: "85%" }).getAttribute("aria-checked"), "true");
  assert.equal(await idle.getAttribute("aria-checked"), "false");
  await group.getByRole("radio", { name: "关闭" }).click();
  await idle.waitFor({ state: "hidden" });
  await group.getByRole("radio", { name: "70%" }).click();
  await idle.click();
  await page.locator('[aria-label="空闲时压缩 Codex 会话"][aria-checked="true"]').waitFor();
  await page.screenshot({ path: path.join(output, "compaction-settings.png") });
  await page.reload();
  await page.waitForSelector(".composer textarea", { timeout: 15000 });
  const saved = (await invoke("desktop_snapshot")).preferences;
  assert.equal(saved.compact_percent, 70);
  assert.equal(saved.compact_idle, true);
  console.log("六个隔离目录、未登录、登录取消、重载、粘贴附件和压缩设置通过");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

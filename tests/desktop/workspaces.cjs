// 移除项目只取消登记：不删文件、不删会话；再次打开同一文件夹恢复（Windows 桌面端）。
const assert = require("node:assert/strict");
const path = require("node:path");
const { mkdir, writeFile, access } = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const { withDesktop } = require("./harness.cjs");

withDesktop(async ({ page, profile }) => {
  page.setDefaultTimeout(10000);
  await page.waitForLoadState("networkidle");
  const invoke = (cmd, args) =>
    page.evaluate(
      ([name, input]) => window.__TAURI_INTERNALS__.invoke(name, input),
      [cmd, args],
    );
  const repo = path.join(profile, "removable-project");
  await mkdir(repo);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, windowsHide: true });
  const marker = path.join(repo, "keep.txt");
  await writeFile(marker, "x");
  const ws = await invoke("open_workspace", { path: repo });
  const task = await invoke("create_task", { workspaceId: ws.id });
  await invoke("edit_workspace", { workspaceId: ws.id, edit: { kind: "rename", name: "可移除项目" } });
  let snap = await invoke("desktop_snapshot");
  assert.equal(snap.workspaces.find((w) => w.id === ws.id)?.name, "可移除项目");
  const cfg = await invoke("workspace_config", { workspaceId: ws.id });
  assert.equal(cfg.detected_base_branch, "main");

  await invoke("remove_workspace", { workspaceId: ws.id });
  snap = await invoke("desktop_snapshot");
  assert.ok(!snap.workspaces.some((w) => w.id === ws.id), "移除后不再出现在快照里");
  await access(marker); // 文件还在

  const back = await invoke("open_workspace", { path: repo });
  assert.equal(back.id, ws.id);
  assert.ok(back.tasks.some((t) => t.id === task.id), "重新添加后历史会话回来");
  console.log("workspaces: remove/restore ok");
});

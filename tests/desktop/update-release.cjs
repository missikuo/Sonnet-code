const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createReadStream } = require("node:fs");
const { copyFile, mkdir, readFile, stat } = require("node:fs/promises");
const https = require("node:https");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");

async function eventually(label, predicate, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let failure;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) {
      failure = error;
    }
    await delay(250);
  }
  throw new Error(label, { cause: failure });
}

function processExit(process) {
  return new Promise((resolve, reject) => {
    process.once("error", reject);
    process.once("exit", resolve);
  });
}

async function connect(profile) {
  return eventually("未发现可用的 Windows WebView2 端点", async () => {
    const file = path.join(profile, "EBWebView", "DevToolsActivePort");
    const [port, socket] = (await readFile(file, "utf8")).trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !socket?.startsWith("/devtools/browser/"))
      return;
    return chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`, {
      timeout: 3000,
    });
  });
}

async function main() {
  assert.equal(process.platform, "win32");
  assert.equal(
    process.env.GITHUB_ACTIONS,
    "true",
    "更新测试需要隔离的 GitHub Windows 运行器",
  );
  const [root, baseline, candidate] = process.argv.slice(2);
  assert.match(baseline, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  assert.match(candidate, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  const manifest = JSON.parse(
    await readFile(path.join(root, "candidate", "latest.json"), "utf8"),
  );
  assert.equal(manifest.version.replace(/^v/, ""), candidate);
  const name = `Sonnet_${candidate}_x64-setup.exe`;
  const installer = path.join(root, "candidate", name);
  const signature = (await readFile(`${installer}.sig`, "utf8")).trim();
  const size = (await stat(installer)).size;
  for (const key of ["windows-x86_64", "windows-x86_64-nsis"]) {
    const platform = manifest.platforms[key];
    assert.ok(platform, `更新清单缺少 ${key}`);
    assert.equal(
      decodeURIComponent(new URL(platform.url).pathname.split("/").at(-1)),
      name,
    );
    assert.equal(platform.signature.trim(), signature);
    platform.url = "https://localhost:45387/installer.exe";
  }
  let requests = 0;
  let downloads = 0;

  const server = https.createServer(
    {
      pfx: await readFile(path.join(root, "localhost.pfx")),
      passphrase: process.env.SONNET_UPDATE_TLS_PASSWORD,
    },
    (request, response) => {
      if (request.url === "/latest.json") {
        requests++;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(manifest));
      } else if (request.url === "/installer.exe") {
        response.once("finish", () => downloads++);
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": size,
        });
        const stream = createReadStream(installer);
        stream.on("error", (error) => response.destroy(error));
        stream.pipe(response);
      } else {
        response.writeHead(404).end();
      }
    },
  );
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(45387, "localhost", resolve),
  );

  const installDir = path.join(root, "installed");
  const executable = path.join(installDir, "sonnet.exe");
  const profile = path.join(root, "webview");
  const env = {
    ...process.env,
    SONNET_TEST_DATA_DIR: path.join(root, "data"),
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1",
  };
  delete env.SONNET_UPDATE_TLS_PASSWORD;
  delete env.GH_TOKEN;

  let app;
  let beforeBrowser;
  let afterBrowser;
  try {
    const previousInstaller = path.join(
      root,
      "previous",
      `Sonnet_${baseline}_x64-setup.exe`,
    );
    console.log(`安装正式版 ${baseline}`);
    assert.equal(
      await processExit(
        spawn(previousInstaller, ["/S", `/D=${installDir}`], {
          env,
          windowsHide: true,
          signal: AbortSignal.timeout(90000),
        }),
      ),
      0,
    );
    await stat(executable);
    console.log(`启动连接测试更新源的 ${baseline}`);
    await copyFile(path.join(root, "baseline.exe"), executable);
    app = spawn(executable, [], { env, windowsHide: true });
    const exited = processExit(app);
    beforeBrowser = await connect(profile);
    const before = beforeBrowser.contexts()[0].pages()[0];
    before.setDefaultTimeout(30000);
    await before.waitForFunction(
      () => typeof window.__TAURI_INTERNALS__?.invoke === "function",
    );
    const invoke = (page, name, args = {}) =>
      page.evaluate(
        ([cmd, input]) => window.__TAURI_INTERNALS__.invoke(cmd, input),
        [name, args],
      );
    assert.equal(await invoke(before, "plugin:app|version"), baseline);
    console.log(`旧版 WebView2 已就绪：${baseline}`);
    const workspaceDir = path.join(root, "workspace");
    await mkdir(workspaceDir);
    const workspace = await invoke(before, "open_workspace", {
      path: workspaceDir,
    });
    const { preferences } = await invoke(before, "desktop_snapshot");
    await invoke(before, "save_preferences", {
      preferences: { ...preferences, onboarded: true },
    });
    await invoke(before, "set_active", {
      workspaceId: workspace.id,
      taskId: null,
      visible: true,
    });
    await before.reload({ waitUntil: "domcontentloaded" });
    await before.locator(".app .mainc").waitFor({ state: "visible" });
    await before.keyboard.press("Control+,");
    await before.getByRole("tab", { name: "关于", exact: true }).click();
    const about = before.locator(".set-dialog");
    const check = about.getByRole("button", { name: "检查更新", exact: true });
    const update = about.getByRole("button", {
      name: "更新并重启",
      exact: true,
    });
    if ((await check.isVisible()) && (await check.isEnabled()))
      await check.click();
    await about.getByText(`有新版本 v${candidate}`, { exact: true }).waitFor();
    assert.ok(requests > 0);
    console.log(`更新检测通过：${baseline} → ${candidate}`);
    await update.click();
    await eventually(
      "更新后旧进程没有退出",
      () => app.exitCode !== null,
      120000,
    );
    assert.equal(await exited, 0);
    assert.ok(downloads > 0, "更新器未完整请求候选安装包");
    console.log("旧版已完成下载和验签，并交由安装器更新");
    await beforeBrowser.close().catch(() => undefined);
    afterBrowser = await connect(profile);
    const context = afterBrowser.contexts()[0];
    const after =
      context.pages()[0] ??
      (await context.waitForEvent("page", { timeout: 60000 }));
    await after.waitForFunction(
      () => typeof window.__TAURI_INTERNALS__?.invoke === "function",
    );
    assert.equal(await invoke(after, "plugin:app|version"), candidate);
    const afterSnapshot = await invoke(after, "desktop_snapshot");
    assert.ok(
      afterSnapshot.workspaces.some((item) => item.id === workspace.id),
      "升级后未保留项目数据",
    );
    console.log(
      `候选安装包经旧更新器验签、安装并重启：${candidate}；项目数据保留`,
    );
  } finally {
    await afterBrowser?.close().catch(() => undefined);
    await beforeBrowser?.close().catch(() => undefined);
    if (app?.exitCode === null) app.kill();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

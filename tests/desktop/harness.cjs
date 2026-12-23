const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { mkdir, mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { chromium } = require("playwright");

const run = promisify(execFile);
const root = path.resolve(__dirname, "../..");
const output = path.join(root, "test-results", "desktop");

async function endpoint(dir, proc) {
  const portFile = path.join(dir, "EBWebView", "DevToolsActivePort");
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null)
      throw new Error(`桌面进程提前退出：${proc.exitCode}`);
    const data = await readFile(portFile, "utf8").catch((err) => {
      if (err.code === "ENOENT") return "";
      throw err;
    });
    const [port, socket] = data.trim().split(/\r?\n/);
    if (/^\d+$/.test(port) && socket?.startsWith("/devtools/browser/")) {
      return `ws://127.0.0.1:${port}${socket}`;
    }
    await delay(100);
  }
  throw new Error("未发现独立 WebView2 调试端点");
}

async function withDesktop(test, mode = "debug", afterRestart) {
  assert.ok(["debug", "release"].includes(mode));
  const profile = await mkdtemp(path.join(tmpdir(), "sonnet-e2e-"));
  try {
    await runDesktop(test, mode, profile, "webview");
    if (afterRestart)
      await runDesktop(afterRestart, mode, profile, "webview-restart");
  } finally {
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 200,
    });
  }
}

async function runDesktop(test, mode, profile, webviewName) {
  const webview = path.join(profile, webviewName);
  await mkdir(output, { recursive: true });
  const proc = spawn(path.join(root, "target", mode, "sonnet.exe"), [], {
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      SONNET_TEST_DATA_DIR: path.join(profile, "data"),
      WEBVIEW2_USER_DATA_FOLDER: webview,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1",
    },
  });
  let browser;
  try {
    await new Promise((resolve, reject) =>
      proc.once("spawn", resolve).once("error", reject),
    );
    browser = await chromium.connectOverCDP(await endpoint(webview, proc), {
      timeout: 15000,
    });
    const context = browser.contexts()[0];
    const page =
      context.pages()[0] ??
      (await context.waitForEvent("page", { timeout: 10000 }));
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForFunction(
      () => typeof window.__TAURI_INTERNALS__?.invoke === "function",
    );
    const runtime = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("runtime_info"),
    );
    assert.equal(runtime.os, "windows");
    const measure = async () => {
      const { stdout } = await run("pwsh.exe", [
        "-NoProfile",
        "-File",
        path.join(__dirname, "webview-memory.ps1"),
        "-AppProcessId",
        String(proc.pid),
      ]);
      return JSON.parse(stdout);
    };
    await test({ page, profile, runtime, measure, output });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close().catch(() => {});
    if (proc.pid && proc.exitCode === null) {
      await run("pwsh.exe", [
        "-NoProfile",
        "-Command",
        `(Get-Process -Id ${proc.pid}).CloseMainWindow()`,
      ]).catch(() => {});
      if (proc.exitCode === null) {
        await Promise.race([
          new Promise((resolve) => proc.once("exit", resolve)),
          delay(3000, null, { ref: false }),
        ]);
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((resolve) => proc.once("exit", resolve));
        if (proc.kill()) await exited;
      }
    }
  }
}

module.exports = { withDesktop };

if (require.main === module) {
  withDesktop(async ({ page, runtime, measure, output }) => {
    await page.waitForSelector("#root > *");
    await page.screenshot({ path: path.join(output, "startup.png") });
    console.log(runtime, await measure());
  }, process.argv[2]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

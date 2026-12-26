const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { createReadStream } = require("node:fs");
const { copyFile, readFile, stat } = require("node:fs/promises");
const https = require("node:https");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");

const run = promisify(execFile);

function processExit(process) {
  return new Promise((resolve, reject) => {
    process.once("error", reject);
    process.once("exit", resolve);
  });
}

async function waitForRestart(executable, oldPid, candidate) {
  const deadline = Date.now() + 90000;
  let state;
  do {
    const result = await run(
      "pwsh.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
      $app = Get-Item -LiteralPath $env:SONNET_TEST_EXE -ErrorAction SilentlyContinue
      $process = Get-Process -Name sonnet -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $env:SONNET_TEST_OLD_PID -and $_.Path -eq $env:SONNET_TEST_EXE } | Select-Object -First 1
      @{ version = $app.VersionInfo.ProductVersion; processId = $process.Id; window = [bool]$process.MainWindowHandle } | ConvertTo-Json -Compress
    `,
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          SONNET_TEST_EXE: executable,
          SONNET_TEST_OLD_PID: String(oldPid),
        },
        timeout: 10000,
      },
    );
    state = JSON.parse(result.stdout);
    if (state.version === candidate && state.processId && state.window)
      return state;
    await delay(500);
  } while (Date.now() < deadline);
  assert.fail(
    `未看到新版本 ${candidate} 的应用窗口；最后状态：${JSON.stringify(state)}`,
  );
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
  const log = path.join(root, "upgrade.log");
  const env = {
    ...process.env,
    SONNET_TEST_DATA_DIR: path.join(root, "data"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview"),
    SONNET_UPDATE_PROBE_LOG: log,
    SONNET_UPDATE_BASELINE: baseline,
    SONNET_UPDATE_CANDIDATE: candidate,
  };
  delete env.SONNET_UPDATE_TLS_PASSWORD;
  delete env.GH_TOKEN;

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
    await copyFile(path.join(root, "baseline.exe"), executable);
    console.log(`启动使用 ${baseline} 更新器的验证程序`);
    const probe = spawn(executable, [], {
      env,
      signal: AbortSignal.timeout(90000),
    });
    const exitCode = await processExit(probe);
    const events = await readFile(log, "utf8");
    console.log(events.trim());
    assert.equal(exitCode, 0, "旧版更新器未完成更新");
    assert.ok(requests > 0 && downloads > 0, "没有完成更新清单和安装包请求");
    assert.ok(events.includes(`running ${baseline}`));
    assert.ok(events.includes(`detected ${candidate}`));
    assert.ok(events.includes(`verified ${candidate} ${size} bytes`));
    const { processId } = await waitForRestart(
      executable,
      probe.pid,
      candidate,
    );
    console.log(
      `自动更新通过：${baseline} → ${candidate}；新进程 ${processId} 已打开 Sonnet 窗口`,
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

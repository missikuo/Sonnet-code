const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  rm,
} = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { withDesktop } = require("./harness.cjs");

const settings = {
  codexShort: 20,
  codexWeek: 25,
  geminiShort: 0,
  geminiWeek: 1,
  thirdParty: 0.7,
};
const baseline = process.argv.includes("--baseline");
const scenario = process.argv.find((arg) =>
  ["wait", "account", "review"].includes(arg),
);

async function until(check, description) {
  const deadline = Date.now() + 15000;
  do {
    if (await check()) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(description);
}

async function main() {
  if (!scenario) {
    for (const name of baseline
      ? ["wait", "account"]
      : ["wait", "account", "review"]) {
      execFileSync(
        process.execPath,
        [__filename, name, ...(baseline ? ["--baseline"] : [])],
        {
          stdio: "inherit",
          windowsHide: true,
        },
      );
    }
    return;
  }
  const fixture = await mkdtemp(
    path.join(tmpdir(), "sonnet-provider-fixture-"),
  );
  try {
    const launcher = path.join(fixture, "Provider.cs");
    const executable = path.join(fixture, "codex.exe");
    const script = path.join(fixture, "fixture-provider.cjs");
    await copyFile(path.join(__dirname, "fixture-provider.cjs"), script);
    await writeFile(
      launcher,
      String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
public static class Provider {
    static int Main(string[] args) {
        var provider = Path.GetFileNameWithoutExtension(typeof(Provider).Assembly.Location);
        var script = ${JSON.stringify(script)};
        var command = args.Contains("--version") ? "--version" : args.Contains("usage") ? "usage" : "";
        var info = new ProcessStartInfo(${JSON.stringify(process.execPath)});
        info.Arguments = "\"" + script + "\" " + provider + " " + command;
        info.UseShellExecute = false;
        using (var process = Process.Start(info)) {
            process.WaitForExit();
            return process.ExitCode;
        }
    }
}
`,
    );
    execFileSync(
      path.join(
        process.env.SystemRoot ?? "C:/Windows",
        "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
      ),
      ["/nologo", "/target:exe", "/out:" + executable, launcher],
      { windowsHide: true },
    );
    const appdata = path.join(fixture, "appdata");
    const localappdata = path.join(fixture, "localappdata");
    const codexDir = path.join(
      appdata,
      "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin",
    );
    const agyDir = path.join(localappdata, "agy/bin");
    await mkdir(codexDir, { recursive: true });
    await mkdir(agyDir, { recursive: true });
    await copyFile(executable, path.join(codexDir, "codex.exe"));
    await copyFile(executable, path.join(agyDir, "agy.exe"));
    const config = path.join(fixture, "quota.json");
    const log = path.join(fixture, "starts.jsonl");
    const setQuota = (patch) =>
      writeFile(config, JSON.stringify({ ...settings, ...patch }));
    await setQuota({});
    await writeFile(log, "");
    Object.assign(process.env, {
      APPDATA: appdata,
      LOCALAPPDATA: localappdata,
      PATH: fixture + path.delimiter + process.env.PATH,
    });
    await withDesktop(async ({ page, profile, output }) => {
      page.setDefaultTimeout(15000);
      const invoke = (command, args = {}) =>
        page.evaluate(
          ([cmd, input]) => window.__TAURI_INTERNALS__.invoke(cmd, input),
          [command, args],
        );
      const repo = path.join(profile, "repo");
      await mkdir(repo);
      await writeFile(path.join(repo, "ref.txt"), "isolated fixture\n");
      for (const args of [
        ["init", "-b", "main"],
        ["add", "ref.txt"],
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "commit",
          "-m",
          "fixture",
        ],
      ])
        execFileSync("git", args, { cwd: repo, windowsHide: true });
      const workspace = await invoke("open_workspace", { path: repo });
      const addAccount = (provider, label, models) =>
        invoke("add_profile", { provider, label, models });
      const codex = await addAccount("codex", "测试账号甲", [
        "gpt-fixture",
        "gpt-fixture-other",
      ]);
      const status = await invoke("profile_status", { profileId: codex.id });
      assert.equal(status.version, "Sonnet local fixture 1");
      assert.equal(status.state, "connected");
      const makeTask = () =>
        invoke("create_task", { workspaceId: workspace.id });
      const getTask = (taskId) => invoke("get_task", { taskId });
      const send = (
        task,
        prompt,
        { conflict = null, refs = [], profileId = codex.id, mode = "Ask" } = {},
      ) =>
        invoke("send_prompt", {
          delivery: "queue",
          input: {
            task_id: task.id,
            prompt,
            refs,
            profile_id: profileId,
            model: "gpt-fixture",
            effort: null,
            mode,
            dir: "current",
            conflict,
          },
        });
      const waitState = (task, state) =>
        until(
          async () => (await getTask(task.id)).state === state,
          `expected state ${state}`,
        );
      const activate = async (task) => {
        await invoke("set_active", {
          workspaceId: workspace.id,
          taskId: task.id,
          visible: true,
        });
        await page.reload();
        await page.locator(`.side .sess[data-task-id="${task.id}"]`).click();
        await page.locator("#v-work").waitFor();
      };
      const nav = (name) =>
        page.locator("nav.nav").getByRole("button", { name });
      const screenshot = (name) =>
        page.screenshot({ path: path.join(output, name + ".png") });
      const starts = async () =>
        (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      const { preferences } = await invoke("desktop_snapshot");
      await invoke("save_preferences", {
        preferences: { ...preferences, onboarded: true },
      });
      const context = {
        page,
        invoke,
        workspace,
        addAccount,
        makeTask,
        getTask,
        send,
        waitState,
        activate,
        nav,
        screenshot,
        starts,
        setQuota,
      };
      if (scenario === "wait") await waitCancellation(context);
      else if (scenario === "review")
        await require("./account-review.cjs")({
          ...context,
          codex,
          until,
          baseline,
        });
      else await accountSwitch(context);
    });
  } finally {
    await rm(fixture, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 200,
    });
  }
}

async function waitCancellation({
  page,
  invoke,
  makeTask,
  getTask,
  send,
  waitState,
  activate,
  nav,
  screenshot,
  starts,
}) {
  for (const count of baseline ? [1] : [0, 1, 2]) {
    for (const entry of baseline ? ["board"] : ["board", "work"]) {
      const a = await makeTask();
      const b = await makeTask();
      const tag = `${entry}-${count}`;
      await send(a, "HOLD-owner-" + tag);
      await send(b, "HOLD-waiter-" + tag, { conflict: "wait" });
      for (let i = 0; i < count; i++) {
        const refs = baseline
          ? []
          : [
              await invoke("stage_attachment", {
                name: `ref-${i}.txt`,
                content: Buffer.from(`isolated attachment ${i}`).toString(
                  "base64",
                ),
              }),
            ];
        await send(b, "followup-" + i, { refs });
      }
      const before = await getTask(b.id);
      assert.equal(before.state, "wait");
      await activate(b);
      if (entry === "board") await nav("并行看板").click();
      const card =
        entry === "board"
          ? page.locator("#v-board .item").filter({ hasText: before.title })
          : page.locator("#v-work .done-approve");
      const cancel = card.getByRole("button", {
        name: baseline ? "取消排队" : "取消目录等待",
        exact: true,
      });
      await cancel.waitFor().catch(async (error) => {
        console.error(
          "cancel target",
          tag,
          await card.innerText({ timeout: 2000 }),
        );
        throw error;
      });
      if (tag === "board-1") {
        await cancel.hover();
        await screenshot(
          baseline ? "baseline-wait-before" : "fixed-wait-before",
        );
      }
      if (!baseline && count === 2) {
        await cancel.evaluate((button) => {
          button.click();
          button.click();
        });
      } else {
        await cancel.click();
      }
      if (baseline) {
        await page.getByText("已取消排队", { exact: true }).waitFor();
        assert.equal((await getTask(b.id)).queue.length, 0);
        assert.equal((await getTask(b.id)).state, "wait");
      } else {
        await waitState(b, "stop");
        assert.deepEqual((await getTask(b.id)).queue, before.queue);
        await assert.rejects(
          invoke("cancel_waiting_turn", {
            taskId: b.id,
            turnId: before.turns[0].id,
          }),
          /已不在等待状态/,
        );
      }
      if (tag === "board-1")
        await screenshot(baseline ? "baseline-wait-after" : "fixed-wait-after");
      const owner = await getTask(a.id);
      await invoke("stop_turn", { taskId: a.id, turnId: owner.turns[0].id });
      await waitState(a, "stop");
      if (baseline) {
        await waitState(b, "run");
        await until(
          async () =>
            (await starts()).some((prompt) =>
              prompt.includes("HOLD-waiter-" + tag),
            ),
          "waiting turn did not reach turn/start",
        );
        await invoke("stop_turn", { taskId: b.id, turnId: before.turns[0].id });
        await waitState(b, "stop");
      } else {
        const after = await getTask(b.id);
        assert.equal(after.state, "stop");
        assert.equal(after.started_at, null);
        assert.deepEqual(after.queue, before.queue);
        assert.ok(
          !(await starts()).some((prompt) =>
            prompt.includes("HOLD-waiter-" + tag),
          ),
        );
        if (count === 2 && entry === "work") {
          await page
            .getByRole("button", { name: "撤回", exact: true })
            .nth(1)
            .click();
          await until(
            async () => (await getTask(b.id)).queue.length === 1,
            "second followup was not withdrawn",
          );
          assert.deepEqual(
            (await getTask(b.id)).queue,
            before.queue.slice(0, 1),
          );
        }
      }
      console.log(
        tag,
        baseline
          ? "queue removed; waiting turn started after release"
          : `stopped; ${count} followups preserved; 0 starts`,
      );
    }
  }
  if (baseline) return;
  const a = await makeTask();
  const b = await makeTask();
  await send(a, "HOLD-owner-race");
  await send(b, "HOLD-waiter-race", { conflict: "wait" });
  await activate(b);
  const ownerTurn = (await getTask(a.id)).turns[0].id;
  const waiting = (await getTask(b.id)).turns[0];
  await page.evaluate(
    ({ ownerId, ownerTurn, waitingId }) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const original = window.fetch;
      window.fetch = async (url, options) => {
        if (String(url).endsWith("/cancel_waiting_turn")) {
          await invoke("stop_turn", { taskId: ownerId, turnId: ownerTurn });
          for (let attempt = 0; attempt < 300; attempt++) {
            if (
              (await invoke("get_task", { taskId: waitingId })).state === "run"
            )
              break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        return original(url, options);
      };
    },
    { ownerId: a.id, ownerTurn, waitingId: b.id },
  );
  await page
    .locator("#v-work .done-approve")
    .getByRole("button", { name: "取消目录等待", exact: true })
    .click();
  await page
    .locator(".toast.error")
    .filter({ hasText: "该轮次已开始执行" })
    .waitFor();
  assert.equal(
    await page.getByText("已取消目录等待", { exact: true }).count(),
    0,
  );
  await until(
    async () =>
      (await starts()).some((prompt) => prompt.includes("HOLD-waiter-race")),
    "race winner did not reach turn/start",
  );
  assert.equal((await getTask(b.id)).state, "run");
  await screenshot("fixed-wait-race");
  await invoke("stop_turn", { taskId: b.id, turnId: waiting.id });
  await waitState(b, "stop");
  console.log(
    "release before stale click: backend rejected cancellation, UI showed started, turn kept running",
  );
}

async function accountSwitch({
  page,
  invoke,
  addAccount,
  makeTask,
  getTask,
  send,
  waitState,
  activate,
  screenshot,
  starts,
  setQuota,
}) {
  const agy = await addAccount("antigravity", "测试账号乙", [
    "gemini-fixture",
    "claude-fixture",
  ]);
  const signedOut = await addAccount("codex", "测试未登录", ["gpt-fixture"]);
  await writeFile(path.join(signedOut.isolated_home, "signed-out"), "");
  const storage = path.join(agy.isolated_home, "antigravity-cli");
  await mkdir(storage);
  await writeFile(
    path.join(storage, "antigravity-oauth-token"),
    "local-fixture",
  );
  assert.equal(
    (await invoke("profile_status", { profileId: agy.id })).version,
    "Sonnet local fixture 1",
  );
  const task = await makeTask();
  await send(task, "历史任务");
  await waitState(task, "done");
  if (!baseline) {
    await send(task, "HOLD-account");
    await until(
      async () =>
        (await starts()).some((prompt) => prompt.includes("HOLD-account")),
      "running account fixture did not start",
    );
    await send(task, "保留的追问");
    await activate(task);
    assert.equal(
      await page
        .getByRole("button", { name: "选择模型", exact: true })
        .isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "切换账号与查看额度" }).click();
    assert.equal(
      await page
        .getByRole("menuitemcheckbox", { name: /Antigravity · 测试账号乙/ })
        .isDisabled(),
      true,
    );
    await page.getByRole("menuitem", { name: "用量与限制" }).click();
    await page.getByRole("tab", { name: "限制", exact: true }).click();
    assert.equal(
      await page
        .getByRole("article", { name: "Antigravity 测试账号乙" })
        .getByRole("button", { name: "切换到此账号" })
        .isDisabled(),
      true,
    );
    await invoke("stop_turn", {
      taskId: task.id,
      turnId: (await getTask(task.id)).turns.at(-1).id,
    });
    await waitState(task, "stop");
    assert.equal((await getTask(task.id)).queue.length, 1);
  }
  await invoke("edit_task", {
    taskId: task.id,
    edit: {
      kind: "draft",
      text: "待发送的草稿",
      refs: [{ kind: "file", path: "ref.txt" }],
    },
  });
  const before = await getTask(task.id);
  const stateOf = async () => {
    const current = await getTask(task.id);
    const { updated_at, unread, ...rest } = current;
    return rest;
  };
  const originalState = await stateOf();
  const original = await starts();
  await activate(task);
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "选择模型", exact: true });
  const group = picker.getByRole("group", {
    name: "Antigravity · 测试账号乙",
    exact: true,
  });
  const model = (name) => group.getByRole("option", { name, exact: true });
  await model("claude-fixture").waitFor();
  await page.waitForFunction(() =>
    document.querySelector('.mp-row[data-tip*="额度已用完"]'),
  );
  assert.equal(
    await model("gemini-fixture").getAttribute("aria-disabled"),
    "true",
  );
  assert.equal(
    await model("claude-fixture").getAttribute("aria-disabled"),
    baseline ? "true" : null,
  );
  assert.equal(
    await picker
      .getByRole("group", { name: "Codex · 测试未登录" })
      .getByRole("option")
      .first()
      .getAttribute("aria-disabled"),
    "true",
  );
  await screenshot(baseline ? "baseline-pools" : "fixed-pools");
  await page.keyboard.press("Escape");

  const dialog = page
    .getByRole("dialog")
    .filter({ hasText: "切换账号并交接上下文？" });
  const selectUsage = async () => {
    if (
      !(await page.getByRole("tab", { name: "限制", exact: true }).isVisible())
    ) {
      await page.getByRole("button", { name: "切换账号与查看额度" }).click();
      await page.getByRole("menuitem", { name: "用量与限制" }).click();
    }
    await page.getByRole("tab", { name: "限制", exact: true }).click();
    await page
      .getByRole("article", { name: "Antigravity 测试账号乙" })
      .getByRole("button", { name: "切换到此账号", exact: true })
      .click();
  };
  const entries = {
    picker: async () => {
      await page.getByRole("button", { name: "选择模型", exact: true }).click();
      await model("claude-fixture").click();
    },
    sidebar: async () => {
      await page.getByRole("button", { name: "切换账号与查看额度" }).click();
      await page
        .getByRole("menuitemcheckbox", { name: /Antigravity · 测试账号乙/ })
        .click();
    },
    usage: selectUsage,
    banner: async () =>
      page
        .getByRole("button", { name: "换到 Antigravity · 测试账号乙" })
        .click(),
  };
  if (baseline) {
    await selectUsage();
    assert.equal(await dialog.count(), 0);
    await until(
      async () => (await getTask(task.id)).profile_id === agy.id,
      "baseline usage did not switch",
    );
    await screenshot("baseline-usage");
    console.log(
      "baseline: usage switched immediately; Gemini exhaustion also disabled Claude",
    );
    return;
  }
  const selectCurrent = async (next) => {
    await page.getByRole("button", { name: "选择模型", exact: true }).click();
    await picker
      .getByRole("group", { name: "Codex · 测试账号甲", exact: true })
      .getByRole("option", { name: next, exact: true })
      .click();
    await until(
      async () => (await getTask(task.id)).model === next,
      "same account model did not update",
    );
    assert.equal(await dialog.count(), 0);
  };
  await selectCurrent("gpt-fixture-other");
  await selectCurrent("gpt-fixture");
  assert.deepEqual(await stateOf(), originalState);
  await page.clock.setSystemTime(new Date(Date.now() + 11 * 60_000));
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  assert.equal(
    await model("gemini-fixture").getAttribute("aria-disabled"),
    null,
  );
  await page.keyboard.press("Escape");
  await page.clock.setSystemTime(new Date());
  for (const patch of [
    { reset: true },
    { geminiShort: null, geminiWeek: null },
  ]) {
    await setQuota(patch);
    await invoke("refresh_usage_limits");
    await activate(task);
    await page.getByRole("button", { name: "选择模型", exact: true }).click();
    assert.equal(
      await model("gemini-fixture").getAttribute("aria-disabled"),
      null,
    );
    await page.keyboard.press("Escape");
  }
  await setQuota({});
  await invoke("refresh_usage_limits");
  for (const [name, entry] of Object.entries(entries)) {
    await activate(task);
    if (name === "banner") {
      await setQuota({ codexWeek: 100, geminiShort: 1, geminiWeek: 0 });
      await invoke("refresh_usage_limits");
      await activate(task);
      await page
        .getByRole("button", { name: "换到 Antigravity · 测试账号乙" })
        .waitFor();
    }
    await entry();
    await dialog.waitFor();
    assert.equal(await dialog.count(), 1);
    for (const text of [
      "Antigravity · 测试账号乙",
      "claude-fixture",
      "历史消息",
      "工具输入或结果",
      "变更路径",
      "历史引用",
      "历史图片",
    ]) {
      assert.ok((await dialog.textContent()).includes(text));
    }
    assert.deepEqual(await stateOf(), originalState);
    await screenshot("fixed-confirm-" + name);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    assert.deepEqual(await stateOf(), originalState);
    await entry();
    await dialog.getByRole("button", { name: "确认切换", exact: true }).click();
    await until(
      async () => (await getTask(task.id)).profile_id === agy.id,
      "account was not switched",
    );
    const updated = await getTask(task.id);
    assert.equal(updated.model, "claude-fixture");
    for (const key of ["draft", "refs", "queue", "turns", "mode", "dir"])
      assert.deepEqual(updated[key], before[key]);
    assert.deepEqual(await starts(), original);
    assert.equal(await dialog.count(), 0);
    console.log(
      name,
      "one named confirmation; cancel unchanged; confirmed switch preserved state and sent nothing",
    );
    await invoke("edit_task", {
      taskId: task.id,
      edit: {
        kind: "options",
        profile_id: before.profile_id,
        model: before.model,
        effort: before.effort,
        mode: before.mode,
        dir: before.dir,
      },
    });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

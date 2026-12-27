const { withDesktop } = require("./harness.cjs");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { mkdir, copyFile, rm, constants } = require("node:fs/promises");
const path = require("node:path");

if (!process.env.SONNET_TEST_CODEX_HOME)
  throw new Error(
    "请指定已登录的 SONNET_TEST_CODEX_HOME；此测试会调用真实模型",
  );

let expected;
withDesktop(
  async ({ page, profile }) => {
    const invoke = (command, args = {}) =>
      page.evaluate(
        ([cmd, input]) => window.__TAURI_INTERNALS__.invoke(cmd, input),
        [command, args],
      );
    const repo = path.join(profile, "repo");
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
    const account = await invoke("add_profile", {
      provider: "codex",
      label: "编辑重发验收",
      models: [],
    });
    assert.equal(
      account.isolated_home,
      path.join(profile, "data", "profiles", account.id),
    );
    const auth = path.join(account.isolated_home, "auth.json");
    await mkdir(account.isolated_home, { recursive: true });
    await copyFile(
      path.join(process.env.SONNET_TEST_CODEX_HOME, "auth.json"),
      auth,
      constants.COPYFILE_EXCL,
    );
    try {
      const status = await invoke("profile_status", { profileId: account.id });
      assert.equal(status.state, "connected");
      const model = process.env.SONNET_TEST_MODEL || "gpt-6.2-sol";
      assert.ok(status.models.some((item) => item.id === model));
      const ws = await invoke("open_workspace", { path: repo });
      const task = await invoke("create_task", { workspaceId: ws.id });
      const taskId = task.id;
      const read = () => invoke("get_task", { taskId });
      await invoke("edit_task", {
        taskId,
        edit: {
          kind: "options",
          profile_id: account.id,
          model,
          effort: null,
          mode: "ReadOnly",
          dir: "current",
        },
      });
      const { preferences } = await invoke("desktop_snapshot");
      await invoke("save_preferences", {
        preferences: { ...preferences, onboarded: true },
      });
      await invoke("set_active", { workspaceId: ws.id, taskId, visible: true });
      page.setDefaultTimeout(15000);
      const button = (name) => page.getByRole("button", { name, exact: true });
      await page.reload();
      await page.locator(".composer textarea").waitFor();
      await button("选择模型").click();
      await page.locator(".choice-picker").waitFor();
      console.log(
        "选择器初始状态",
        await page.locator(".choice-list").innerText(),
      );
      await page
        .locator(".choice-row button[aria-checked=true]:enabled")
        .first()
        .waitFor();
      await page.keyboard.press("Escape");
      const mark = () => randomBytes(5).toString("hex");
      const keep = mark(),
        remove = mark(),
        fresh = mark();
      const original = `Do not use any tools. Remember the anchor ${keep}. Reply only with the anchor.`;
      const obsolete = `Do not use any tools. Remember the temporary code ${remove}. Reply only with the temporary code.`;
      const revised = `Do not use any tools. New code: ${fresh}. Reply on one line with the anchor from my earlier message, then the new code, then any temporary code from earlier messages or NONE if there was no temporary code. Separate fields with a single space; no labels.`;
      const finish = async (prompt, count, state = "done") => {
        const deadline = Date.now() + 120000;
        let result = await read();
        while (
          result.turns.at(-1)?.prompt !== prompt ||
          ["run", "wait"].includes(result.state)
        ) {
          if (Date.now() >= deadline)
            throw new Error(
              `等待回复超时：${result.state}，共 ${result.turns.length} 轮`,
            );
          await new Promise((resolve) => setTimeout(resolve, 500));
          result = await read();
        }
        const last = result.turns.at(-1);
        console.log(
          model,
          result.state,
          result.turns.length,
          last.reply.trim().slice(0, 120),
        );
        assert.equal(result.state, state, last.error?.slice(0, 250));
        assert.equal(result.turns.length, count);
        assert.equal(last.model, model);
        assert.ok(last.native_session_id);
        return last;
      };
      const send = async (text, count) => {
        await page.locator(".composer textarea").fill(text);
        await button(count === 1 ? "开始" : "发送").click();
        return finish(text, count);
      };
      const first = await send(original, 1);
      assert.equal(first.reply.trim(), keep);
      const old = await send(obsolete, 2);
      assert.equal(old.reply.trim(), remove);
      const edit = async (replacement, count) => {
        await page.locator(".wb-prompt").last().hover();
        await button("编辑消息").last().click();
        await page.getByRole("textbox", { name: "编辑消息" }).fill(replacement);
        await button("编辑并重发").click();
        await page.locator(".dlg.show .dangerf").click();
        return finish(replacement, count);
      };
      const updated = await edit(revised, 2);
      assert.notEqual(updated.id, old.id);
      assert.notEqual(updated.native_session_id, old.native_session_id);
      assert.equal(updated.reply.trim(), `${keep} ${fresh} NONE`);
      await page.reload();
      await page.locator(".wb-user-text", { hasText: revised }).waitFor();
      const persisted = await read();
      assert.deepEqual(
        persisted.turns.map((t) => t.id),
        [first.id, updated.id],
      );
      assert.equal(persisted.turns[1].reply, updated.reply);
      assert.ok(!JSON.stringify(persisted.turns).includes(remove));
      assert.equal(persisted.draft, "");
      console.log("真实模型编辑重发、上下文隔离、重载持久化验证通过");
      const interrupted = `Do not use tools. Write the numbers 1 to 500 in order, one per line, starting with 1.`;
      await page.locator(".composer textarea").fill(interrupted);
      await button("发送").click();
      await page.locator('.composer [data-composer-action="stop"]').waitFor();
      assert.equal(await button("编辑消息").count(), 0);
      assert.equal(await button("撤回消息").count(), 0);
      assert.equal(await button("复制消息").count(), 3);
      const deadline = Date.now() + 60000;
      while (!(await read()).turns.at(-1).reply) {
        if (Date.now() > deadline) throw new Error("未收到流式回复");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await page.locator('.composer [data-composer-action="stop"]').click();
      const stopped = await finish(interrupted, 3, "stop");
      const corrected = `Do not use tools. Ignore any earlier output formatting rules. Reply only with the new code from the previous user message.`;
      const final = await edit(corrected, 3);
      assert.notEqual(final.id, stopped.id);
      assert.equal(final.reply.trim(), fresh);
      expected = {
        taskId,
        ids: [first.id, updated.id, final.id],
        corrected,
        reply: final.reply,
        remove,
        interrupted,
      };
      assert.equal(git("status", "--porcelain"), "");
      console.log("流式回复中停止、编辑并重新发送验证通过");
    } finally {
      await rm(auth, { force: true });
    }
  },
  "debug",
  async ({ page }) => {
    await page
      .locator(".wb-user-text", { hasText: expected.corrected })
      .waitFor({ timeout: 15000 });
    const persisted = await page.evaluate(
      (taskId) => window.__TAURI_INTERNALS__.invoke("get_task", { taskId }),
      expected.taskId,
    );
    assert.deepEqual(
      persisted.turns.map((t) => t.id),
      expected.ids,
    );
    assert.equal(persisted.turns.at(-1).reply, expected.reply);
    assert.ok(!JSON.stringify(persisted.turns).includes(expected.remove));
    assert.ok(!JSON.stringify(persisted.turns).includes(expected.interrupted));
    assert.equal(persisted.draft, "");
    console.log("桌面进程重启后消息与回复一致");
  },
).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

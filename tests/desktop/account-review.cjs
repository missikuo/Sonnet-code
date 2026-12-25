const assert = require("node:assert/strict");

module.exports = async function review({
  page,
  invoke,
  codex,
  addAccount,
  makeTask,
  getTask,
  send,
  waitState,
  activate,
  nav,
  screenshot,
  starts,
  until,
  baseline,
}) {
  const other = await addAccount("codex", "复核账号乙", ["gpt-fixture"]);
  const agy = await addAccount("antigravity", "复核账号丙", ["claude-fixture"]);
  for (const profile of [other, agy]) {
    const status = await invoke("profile_status", { profileId: profile.id });
    assert.equal(status.state, "connected");
    assert.equal(status.version, "Sonnet local fixture 1");
  }
  const parent = await makeTask();
  await send(parent, "PLAN-review 父会话资料", { mode: "ReadOnly" });
  await waitState(parent, "done");
  await activate(parent);
  const modelPicker = (scope = page.locator(".views")) =>
    scope.getByRole("button", { name: "选择模型", exact: true });
  const select = async (label, model, scope) => {
    await modelPicker(scope).click();
    await page
      .getByRole("group", { name: label, exact: true })
      .getByRole("option", { name: model, exact: true })
      .click();
  };
  const confirm = page.getByRole("dialog", { name: "切换账号并交接上下文？" });
  const confirmOnce = async () => {
    await confirm.waitFor();
    assert.equal(await confirm.count(), 1);
    await confirm.getByRole("button", { name: "确认切换" }).click();
    await confirm.waitFor({ state: "hidden" });
  };
  const selected = (task, profile) =>
    until(
      async () => (await getTask(task.id)).profile_id === profile.id,
      "expected selected account",
    );
  const stateOf = async (task) => {
    const { updated_at, unread, ...state } = await getTask(task.id);
    return state;
  };
  const stash = (task) =>
    invoke("edit_task", {
      taskId: task.id,
      edit: {
        kind: "draft",
        text: "复核草稿",
        refs: [{ kind: "file", path: "ref.txt" }],
      },
    });
  const guard = async (task, action) => {
    const before = await stateOf(task);
    const sent = await starts();
    await action();
    await page
      .getByRole("alert")
      .filter({ hasText: "账号与会话当前选择不一致" })
      .waitFor();
    assert.deepEqual(await stateOf(task), before);
    assert.deepEqual(await starts(), sent);
  };
  const sameProvider = "Codex · 复核账号乙";

  await page
    .locator(`.side .sess[data-task-id="${parent.id}"]`)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "新建旁聊" }).click();
  const pane = page.locator(".sthread");
  await pane.waitFor();
  const side = { id: await pane.getAttribute("data-thread-id") };
  const before = await stateOf(side);
  assert.equal(before.turns.length, 0);
  assert.equal(before.profile_id, codex.id);
  assert.equal(before.parent_id, parent.id);
  let sent = await starts();
  if (baseline) {
    await select("Antigravity · 复核账号丙", "claude-fixture", pane);
    await page.getByRole("alert").filter({ hasText: "只读" }).waitFor();
    await select(sameProvider, "gpt-fixture", pane);
    await selected(side, other);
    assert.equal(await confirm.count(), 0);
    await screenshot("review-baseline-side");
    console.log(
      "baseline side: cross-provider choice rejected despite being selectable; same-provider account silently changed",
    );
  } else {
    await select("Antigravity · 复核账号丙", "claude-fixture", pane);
    await confirm.waitFor();
    assert.equal(await confirm.count(), 1);
    for (const text of [
      "复核账号丙",
      "claude-fixture",
      "父会话",
      "标题",
      "分支",
      "消息",
      "工具",
      "变更",
    ]) {
      assert.ok((await confirm.textContent()).includes(text), text);
    }
    assert.deepEqual(await stateOf(side), before);
    await screenshot("review-fixed-side");
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    assert.deepEqual(await stateOf(side), before);
    await select("Antigravity · 复核账号丙", "claude-fixture", pane);
    await confirmOnce();
    await selected(side, agy);
    assert.equal((await getTask(side.id)).mode, "Ask");
    assert.equal((await getTask(side.id)).turns.length, 0);
    await select("Codex · 测试账号甲", "gpt-fixture", pane);
    await confirmOnce();
    await selected(side, codex);
    assert.equal((await getTask(side.id)).mode, "ReadOnly");
    assert.deepEqual(await starts(), sent);
    console.log(
      "side: parent scope and account confirmed once in each direction, cancellation unchanged, ReadOnly/Ask preserved, 0 sends",
    );
  }

  await activate(parent);
  await select(sameProvider, "gpt-fixture");
  await confirmOnce();
  await selected(parent, other);
  const execute = page.getByRole("button", { name: "执行计划", exact: true });
  if (baseline) {
    await execute.click();
    await selected(parent, codex);
    await until(
      async () => (await starts()).length > sent.length,
      "baseline plan not sent",
    );
    await waitState(parent, "done");
    console.log(
      "baseline plan: old account dispatched a new turn and became current",
    );
  } else {
    await stash(parent);
    await guard(parent, () => execute.click());
    const beforePlanRetry = await stateOf(parent);
    const beforePlanStarts = await starts();
    await assert.rejects(
      send(parent, "旧账号直接请求发送"),
      /账号与会话当前选择不一致/,
    );
    assert.deepEqual(await stateOf(parent), beforePlanRetry);
    assert.deepEqual(await starts(), beforePlanStarts);
  }

  const stopped = await makeTask();
  await send(stopped, "HOLD-review");
  await until(
    async () =>
      (await starts()).some((payload) => payload.includes("HOLD-review")),
    "hold fixture not started",
  );
  await send(stopped, "复核追问");
  await invoke("stop_turn", {
    taskId: stopped.id,
    turnId: (await getTask(stopped.id)).turns[0].id,
  });
  await waitState(stopped, "stop");
  await stash(stopped);
  await activate(stopped);
  await select(sameProvider, "gpt-fixture");
  await confirmOnce();
  await selected(stopped, other);
  await nav("并行看板").click();
  const retry = page
    .locator("#v-board .item")
    .filter({ hasText: "HOLD-review" })
    .getByRole("button", { name: "重试", exact: true });
  if (baseline) {
    sent = await starts();
    await retry.click();
    await selected(stopped, codex);
    await until(
      async () => (await starts()).length > sent.length,
      "baseline retry not sent",
    );
    console.log(
      "baseline board: retry silently returned to the old account and sent",
    );
    return;
  }
  await guard(stopped, () => retry.click());
  await screenshot("review-fixed-board");
  await activate(stopped);
  const stoppedTurn = page.locator("#v-work .wb-turn").first();
  await guard(stopped, () =>
    stoppedTurn
      .locator(".done-approve")
      .getByRole("button", { name: "重新执行" })
      .click(),
  );
  assert.equal((await getTask(stopped.id)).queue.length, 1);

  await send(parent, "乙账号新对话", { profileId: other.id, mode: "ReadOnly" });
  await waitState(parent, "done");
  await stash(parent);
  await activate(parent);
  await guard(parent, () =>
    page
      .locator('#v-work .wb-turn[data-turn="0"] button[aria-label="重新执行"]')
      .click({ force: true }),
  );
  await screenshot("review-fixed-history");
  const previousStarts = (await starts()).length;
  await page
    .locator('#v-work .wb-turn[data-turn="1"] button[aria-label="重新执行"]')
    .click({ force: true });
  await until(
    async () => (await starts()).length === previousStarts + 1,
    "same account retry did not dispatch",
  );
  await waitState(parent, "done");

  await send(side, "旁聊旧轮次", { mode: "ReadOnly" });
  await waitState(side, "done");
  await activate(parent);
  await page.locator(`.side .sess[data-task-id="${side.id}"]`).click();
  await pane.waitFor();
  await select(sameProvider, "gpt-fixture", pane);
  await confirmOnce();
  await selected(side, other);
  await stash(side);
  await guard(side, () =>
    pane
      .locator('.wb-turn button[aria-label="重新执行"]')
      .click({ force: true }),
  );

  const draft = await makeTask();
  await invoke("set_active", {
    workspaceId: (await invoke("desktop_snapshot")).active_workspace,
    taskId: draft.id,
    visible: true,
  });
  await page.reload();
  await page.locator(`.side .sess[data-task-id="${draft.id}"]`).click();
  sent = await starts();
  await select(sameProvider, "gpt-fixture");
  await selected(draft, other);
  assert.equal(await confirm.count(), 0);
  assert.deepEqual(await starts(), sent);
  console.log(
    "board, workbench, older history, side retry and execute plan blocked with no state change or sends; same-account retry and ordinary new draft checked",
  );
};

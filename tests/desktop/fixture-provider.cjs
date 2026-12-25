const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const args = process.argv.slice(2);
const agy = args.shift() === "agy";
const config = () =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "quota.json"), "utf8"));
const output = (record) => process.stdout.write(JSON.stringify(record) + "\n");
const models = agy
  ? ["gemini-fixture", "claude-fixture"]
  : ["gpt-fixture", "gpt-fixture-other"];

if (args.includes("--version")) {
  console.log("Sonnet local fixture 1");
} else if (args.includes("usage")) {
  const now = Date.now();
  const buckets = [
    ["gemini-5h", "5h", config().geminiShort],
    ["gemini-weekly", "weekly", config().geminiWeek],
    ["3p-5h", "5h", config().thirdParty],
  ].map(([id, window, remaining_fraction]) => ({
    id,
    window,
    remaining_fraction,
    reset_time: new Date(
      now + (config().reset ? -1000 : 3600_000),
    ).toISOString(),
  }));
  output({
    status: "SUCCESS",
    command: { name: "usage", data: { groups: [{ buckets }] } },
  });
} else {
  const turn = { id: "fixture-turn" };
  const threadId = "fixture-thread";
  const notify = (method, params) =>
    output({ jsonrpc: "2.0", method, params: { threadId, ...params } });
  const complete = (status) =>
    notify("turn/completed", { turn: { ...turn, status } });
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id == null || !method) return;
    const reply = (result) => output({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize":
        reply({ protocolVersion: 1, userAgent: "fixture" });
        break;
      case "account/read":
        reply({
          account: fs.existsSync(
            path.join(process.env.CODEX_HOME, "signed-out"),
          )
            ? null
            : {},
        });
        break;
      case "model/list":
        reply({
          data: models.map((model) => ({
            id: model,
            model,
            displayName: model,
          })),
        });
        break;
      case "account/rateLimits/read": {
        const reset = Math.trunc(Date.now() / 1000) + 3600;
        reply({
          rateLimits: {
            limitId: "codex",
            primary: {
              usedPercent: config().codexShort,
              windowDurationMins: 300,
              resetsAt: reset,
            },
            secondary: {
              usedPercent: config().codexWeek,
              windowDurationMins: 10080,
              resetsAt: reset,
            },
          },
        });
        break;
      }
      case "session/new":
        reply({
          sessionId: "fixture-acp",
          models: {
            availableModels: models.map((modelId) => ({
              modelId,
              name: modelId,
            })),
          },
        });
        break;
      case "thread/start":
      case "thread/resume":
        reply({
          thread: { id: threadId },
          model: params.model,
          approvalPolicy: params.approvalPolicy,
          approvalsReviewer: "user",
          sandbox: {
            type:
              params.sandbox === "workspace-write"
                ? "workspaceWrite"
                : "readOnly",
            networkAccess: false,
          },
        });
        break;
      case "turn/start": {
        const prompt = params.input
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n");
        fs.appendFileSync(
          path.join(__dirname, "starts.jsonl"),
          JSON.stringify(prompt) + "\n",
        );
        reply({ turn });
        notify("turn/started", { turn });
        if (!prompt.includes("HOLD-")) {
          if (prompt.includes("PLAN-review")) {
            notify("item/completed", {
              turnId: turn.id,
              item: { type: "plan", id: "fixture-plan", text: "隔离测试计划" },
            });
          }
          notify("item/agentMessage/delta", {
            turnId: turn.id,
            itemId: "result",
            delta: "fixture response",
          });
          complete("completed");
        }
        break;
      }
      case "turn/interrupt":
        reply({});
        complete("interrupted");
        break;
      default:
        output({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: method },
        });
    }
  });
}

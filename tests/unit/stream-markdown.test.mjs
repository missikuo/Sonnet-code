import assert from "node:assert/strict";
import test from "node:test";
import {
  FENCE_OPEN_RE,
  HEADING_RE,
  isTableSeparator,
  prepareStreamingMarkdown,
} from "../../src/features/workbench/streamMarkdown.ts";

test("prepareStreamingMarkdown hides partial headings with trailing whitespace", () => {
  for (const raw of ["#", "##", "## ", "###\t", "####   "]) {
    assert.equal(prepareStreamingMarkdown(raw), "", `expected empty for ${JSON.stringify(raw)}`);
    assert.equal(
      prepareStreamingMarkdown(`前一段\n\n${raw}`),
      "前一段\n",
      `expected trailing heading marker hidden for ${JSON.stringify(raw)}`,
    );
  }
  assert.equal(prepareStreamingMarkdown("## 标题"), "## 标题");
});

test("prepareStreamingMarkdown hides partial fences with extended info strings", () => {
  for (const raw of ["`", "``", "```", "```ts", "```c#", '```ts title="demo"']) {
    assert.equal(prepareStreamingMarkdown(raw), "", `expected empty for ${JSON.stringify(raw)}`);
  }
  assert.equal(prepareStreamingMarkdown("```inline```"), "```inline```");
  assert.equal(
    prepareStreamingMarkdown("```ts\nconst x = 1;\n``"),
    "```ts\nconst x = 1;",
  );
});

test("ReplyMarkdown block matchers and paragraph guards stay aligned without stalling", () => {
  const samples = [
    "# ",
    "## ",
    "###\t",
    "####   ",
    "```",
    "```c#",
    '```ts title="demo"',
    "```inline```",
    "## 标题\n正文\n### \n下一段\n```ts title=\"x\"\nconst a = 1;\n```\n结尾",
  ];
  for (const text of samples) {
    for (let k = 0; k <= text.length; k += 1) {
      const prepared = prepareStreamingMarkdown(text.slice(0, k));
      const lines = prepared.replace(/\r\n/g, "\n").split("\n");
      let i = 0;
      let steps = 0;
      while (i < lines.length) {
        steps += 1;
        assert.ok(steps <= lines.length + 1, `stalled at k=${k}, line=${JSON.stringify(lines[i])}`);
        const line = lines[i];
        if (FENCE_OPEN_RE.test(line)) {
          i += 1;
          while (i < lines.length && !/^```\s*$/.test(lines[i])) i += 1;
          if (i < lines.length) i += 1;
          continue;
        }
        if (!line.trim() || HEADING_RE.test(line)) {
          i += 1;
          continue;
        }
        if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
          i += 2;
          while (i < lines.length && lines[i].includes("|") && lines[i].trim()) i += 1;
          continue;
        }
        if (/^>\s?/.test(line)) {
          while (i < lines.length && /^>\s?/.test(lines[i])) i += 1;
          continue;
        }
        if (/^\s*[-*]\s+/.test(line)) {
          while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) i += 1;
          continue;
        }
        if (/^\s*\d+\.\s+/.test(line)) {
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) i += 1;
          continue;
        }
        const before = i;
        while (
          i < lines.length &&
          lines[i].trim() &&
          !FENCE_OPEN_RE.test(lines[i]) &&
          !HEADING_RE.test(lines[i]) &&
          !/^>\s?/.test(lines[i]) &&
          !/^\s*[-*]\s+/.test(lines[i]) &&
          !/^\s*\d+\.\s+/.test(lines[i])
        ) {
          if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
          i += 1;
        }
        assert.ok(i > before, `paragraph loop stalled on ${JSON.stringify(line)}`);
      }
    }
  }
});

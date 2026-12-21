import type { Comment, FileChange } from "../../ipc";

export type DiffLineKind = "add" | "del" | "ctx";

export interface DiffHunkHeader {
  kind: "hunk";
  text: string;
  key: string;
}

export interface DiffCodeLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
  lineIndex: number;
  key: string;
}

export type DiffEntry = DiffHunkHeader | DiffCodeLine;

export interface SideBySideHunkRow {
  kind: "hunk";
  text: string;
  key: string;
}

export interface SideBySidePairRow {
  kind: "pair";
  left: DiffCodeLine | null;
  right: DiffCodeLine | null;
  key: string;
}

export type SideBySideRow = SideBySideHunkRow | SideBySidePairRow;

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

export function splitPath(path: string): { name: string; dir: string } {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx === -1) {
    return { name: path, dir: "" };
  }
  return {
    name: normalized.slice(idx + 1),
    dir: normalized.slice(0, idx),
  };
}

/**
 * Parse unified diff hunks into structured entries with accurate old/new line numbers.
 * Accepts either an array of hunk strings or full `git diff` strings.
 */
export function parseUnifiedDiff(hunks: readonly string[]): DiffEntry[] {
  const entries: DiffEntry[] = [];
  let oldLine = 1;
  let newLine = 1;
  let lineIndex = 0;

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const rawBlock = hunks[hIdx];
    if (!rawBlock) continue;
    const rawLines = rawBlock.replace(/\r\n/g, "\n").split("\n");

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i];
      if (raw === undefined) continue;

      // Skip trailing empty string produced by splitting a newline-terminated hunk
      if (i === rawLines.length - 1 && raw === "") continue;

      // Skip git file-level headers when callers pass full `git diff` output
      if (
        raw.startsWith("diff --git ") ||
        raw.startsWith("index ") ||
        raw.startsWith("--- ") ||
        raw.startsWith("+++ ") ||
        raw.startsWith("new file mode ") ||
        raw.startsWith("deleted file mode ") ||
        raw.startsWith("old mode ") ||
        raw.startsWith("new mode ") ||
        raw.startsWith("similarity index ") ||
        raw.startsWith("rename from ") ||
        raw.startsWith("rename to ")
      ) {
        continue;
      }

      if (raw.startsWith("@@")) {
        const match = HUNK_HEADER_RE.exec(raw);
        if (match) {
          oldLine = Number.parseInt(match[1], 10);
          newLine = Number.parseInt(match[2], 10);
        }
        entries.push({
          kind: "hunk",
          text: raw,
          key: `h-${hIdx}-${i}`,
        });
        continue;
      }

      if (raw.startsWith("\\ ")) {
        entries.push({
          kind: "hunk",
          text: raw,
          key: `m-${hIdx}-${i}`,
        });
        continue;
      }

      if (raw.startsWith("+")) {
        entries.push({
          kind: "add",
          oldLine: null,
          newLine,
          text: raw.slice(1),
          lineIndex,
          key: `l-${lineIndex}`,
        });
        newLine += 1;
        lineIndex += 1;
        continue;
      }

      if (raw.startsWith("-")) {
        entries.push({
          kind: "del",
          oldLine,
          newLine: null,
          text: raw.slice(1),
          lineIndex,
          key: `l-${lineIndex}`,
        });
        oldLine += 1;
        lineIndex += 1;
        continue;
      }

      const content = raw.startsWith(" ") ? raw.slice(1) : raw;
      entries.push({
        kind: "ctx",
        oldLine,
        newLine,
        text: content,
        lineIndex,
        key: `l-${lineIndex}`,
      });
      oldLine += 1;
      newLine += 1;
      lineIndex += 1;
    }
  }

  return entries;
}

/**
 * Pair parsed unified diff entries into side-by-side rows.
 */
export function pairSideBySide(entries: readonly DiffEntry[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;

  while (i < entries.length) {
    const entry = entries[i];
    if (!entry) break;

    if (entry.kind === "hunk") {
      rows.push({ kind: "hunk", text: entry.text, key: entry.key });
      i += 1;
      continue;
    }

    if (entry.kind === "ctx") {
      rows.push({
        kind: "pair",
        left: entry,
        right: entry,
        key: `p-${entry.key}`,
      });
      i += 1;
      continue;
    }

    const dels: DiffCodeLine[] = [];
    const adds: DiffCodeLine[] = [];
    while (i < entries.length) {
      const cur = entries[i];
      if (!cur || (cur.kind !== "del" && cur.kind !== "add")) break;
      if (cur.kind === "del") dels.push(cur);
      else adds.push(cur);
      i += 1;
    }

    const count = Math.max(dels.length, adds.length);
    for (let j = 0; j < count; j++) {
      const left = dels[j] ?? null;
      const right = adds[j] ?? null;
      rows.push({
        kind: "pair",
        left,
        right,
        key: `p-${left?.key ?? "x"}-${right?.key ?? "x"}`,
      });
    }
  }

  return rows;
}

/**
 * Determine which diff line a comment anchors to, preferring `new_line`/`old_line`.
 */
export function commentMatchesLine(comment: Comment, line: DiffCodeLine): boolean {
  if (comment.new_line !== null && comment.old_line === null) {
    return line.newLine === comment.new_line && line.kind !== "del";
  }
  if (comment.old_line !== null && comment.new_line === null) {
    return line.oldLine === comment.old_line && line.kind !== "add";
  }
  if (comment.new_line !== null && comment.old_line !== null) {
    return line.newLine === comment.new_line && line.oldLine === comment.old_line;
  }
  return line.newLine === comment.line || line.oldLine === comment.line;
}

export interface Token {
  kind: "plain" | "keyword" | "string" | "comment" | "type" | "number";
  text: string;
}

const KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "import",
  "export",
  "from",
  "type",
  "interface",
  "class",
  "extends",
  "implements",
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "break",
  "continue",
  "async",
  "await",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "true",
  "false",
  "null",
  "undefined",
  "fn",
  "pub",
  "struct",
  "enum",
  "impl",
  "match",
  "mod",
  "use",
  "mut",
  "ref",
  "where",
  "def",
  "self",
]);

const TOKEN_RE =
  /(\/\/.*$|#(?![[{]).*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*\b)/;

/**
 * Lightweight, safe tokenizer for diff lines (rendered as React spans, never HTML strings).
 */
export function tokenizeLine(code: string): Token[] {
  if (!code) return [];
  const tokens: Token[] = [];
  let rest = code;

  while (rest.length > 0) {
    const match = TOKEN_RE.exec(rest);
    if (!match) {
      tokens.push({ kind: "plain", text: rest });
      break;
    }
    const idx = match.index;
    if (idx > 0) {
      tokens.push({ kind: "plain", text: rest.slice(0, idx) });
    }
    const value = match[0];
    let kind: Token["kind"] = "plain";
    if (value.startsWith("//") || value.startsWith("#")) {
      kind = "comment";
    } else if (value.startsWith('"') || value.startsWith("'") || value.startsWith("`")) {
      kind = "string";
    } else if (/^\d/.test(value)) {
      kind = "number";
    } else if (KEYWORDS.has(value)) {
      kind = "keyword";
    } else if (/^[A-Z]/.test(value)) {
      kind = "type";
    }
    tokens.push({ kind, text: value });
    rest = rest.slice(idx + value.length);
  }

  return tokens;
}

export function formatCommentTime(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatReviewPrompt(files: readonly FileChange[]): string {
  const lines: string[] = [];
  for (const file of files) {
    for (const comment of file.comments) {
      const lineNo = comment.new_line ?? comment.old_line ?? comment.line;
      const body = comment.text.trim();
      if (!body) continue;
      lines.push(`- ${file.path}:${lineNo} ${body}`);
    }
  }
  return `按审阅评论修改：\n${lines.join("\n")}`;
}

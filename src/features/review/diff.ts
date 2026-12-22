import type { Comment, FileChange } from "../../ipc";

export type DiffLineKind = "add" | "del" | "ctx";

export interface DiffHunkHeader {
  kind: "hunk";
  text: string;
  key: string;
}

export interface DiffNoticeEntry {
  kind: "binary";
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

export type DiffEntry = DiffHunkHeader | DiffNoticeEntry | DiffCodeLine;

export interface DiffMeta {
  binary: boolean;
  newFile: boolean;
  deletedFile: boolean;
  renamedFrom: string | null;
  renamedTo: string | null;
  modeChange: boolean;
}

export interface SideBySideHunkRow {
  kind: "hunk";
  text: string;
  key: string;
}

export interface SideBySideNoticeRow {
  kind: "binary";
  text: string;
  key: string;
}

export interface SideBySidePairRow {
  kind: "pair";
  left: DiffCodeLine | null;
  right: DiffCodeLine | null;
  key: string;
}

export type SideBySideRow =
  | SideBySideHunkRow
  | SideBySideNoticeRow
  | SideBySidePairRow;

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;
const BINARY_FILES_RE = /^Binary files .* differ$/;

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
 * Inspect git diff headers for binary, rename, mode-only, add, or delete metadata.
 */
export function parseDiffMeta(hunks: readonly string[]): DiffMeta {
  const meta: DiffMeta = {
    binary: false,
    newFile: false,
    deletedFile: false,
    renamedFrom: null,
    renamedTo: null,
    modeChange: false,
  };

  let inHunk = false;
  for (const rawBlock of hunks) {
    if (!rawBlock) continue;
    const rawLines = rawBlock.replace(/\r\n/g, "\n").split("\n");
    for (const raw of rawLines) {
      if (raw.startsWith("diff --git ")) {
        inHunk = false;
        continue;
      }
      if (raw.startsWith("@@")) {
        inHunk = true;
        continue;
      }
      if (inHunk) continue;
      if (BINARY_FILES_RE.test(raw) || raw === "GIT binary patch") {
        meta.binary = true;
      } else if (raw.startsWith("new file mode ")) {
        meta.newFile = true;
      } else if (raw.startsWith("deleted file mode ")) {
        meta.deletedFile = true;
      } else if (raw.startsWith("old mode ") || raw.startsWith("new mode ")) {
        meta.modeChange = true;
      } else if (raw.startsWith("rename from ")) {
        meta.renamedFrom = raw.slice("rename from ".length).trim();
      } else if (raw.startsWith("rename to ")) {
        meta.renamedTo = raw.slice("rename to ".length).trim();
      }
    }
  }

  return meta;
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
    let inHunk = false;
    let inBinaryPatch = false;

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i];
      if (raw === undefined) continue;

      if (i === rawLines.length - 1 && raw === "") continue;

      if (raw.startsWith("diff --git ")) {
        inHunk = false;
        inBinaryPatch = false;
        continue;
      }

      if (inBinaryPatch) {
        continue;
      }

      if (!inHunk) {
        if (BINARY_FILES_RE.test(raw)) {
          entries.push({
            kind: "binary",
            text: raw,
            key: `b-${hIdx}-${i}`,
          });
          continue;
        }
        if (raw === "GIT binary patch") {
          entries.push({
            kind: "binary",
            text: "二进制文件变更（不支持文本 diff 预览）",
            key: `bp-${hIdx}-${i}`,
          });
          inBinaryPatch = true;
          continue;
        }
        if (
          raw.startsWith("index ") ||
          raw.startsWith("--- ") ||
          raw.startsWith("+++ ") ||
          raw.startsWith("new file mode ") ||
          raw.startsWith("deleted file mode ") ||
          raw.startsWith("old mode ") ||
          raw.startsWith("new mode ") ||
          raw.startsWith("similarity index ") ||
          raw.startsWith("dissimilarity index ") ||
          raw.startsWith("rename from ") ||
          raw.startsWith("rename to ") ||
          raw.startsWith("copy from ") ||
          raw.startsWith("copy to ")
        ) {
          continue;
        }
      }

      if (raw.startsWith("@@")) {
        const match = HUNK_HEADER_RE.exec(raw);
        if (match) {
          oldLine = Number.parseInt(match[1], 10);
          newLine = Number.parseInt(match[2], 10);
        }
        inHunk = true;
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

    if (entry.kind === "binary") {
      rows.push({ kind: "binary", text: entry.text, key: entry.key });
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
export function commentMatchesLine(
  comment: Comment,
  line: DiffCodeLine,
): boolean {
  if (comment.new_line !== null && comment.old_line === null) {
    return line.newLine === comment.new_line && line.kind !== "del";
  }
  if (comment.old_line !== null && comment.new_line === null) {
    return line.oldLine === comment.old_line && line.kind !== "add";
  }
  if (comment.new_line !== null && comment.old_line !== null) {
    return (
      line.newLine === comment.new_line && line.oldLine === comment.old_line
    );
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

const HASH_COMMENT_EXT_RE =
  /\.(?:py|sh|bash|zsh|toml|ya?ml|ps1|psm1|rb|r|pl|ini|conf|cfg|env|gitignore|dockerignore|editorconfig)$/i;
const HASH_COMMENT_NAME_RE =
  /^(?:Dockerfile|Makefile|CMakeLists\.txt|\.env(?:\..*)?|\.gitignore)$/i;

const isHashCommentFile = (filePath?: string): boolean => {
  if (!filePath) return false;
  const { name } = splitPath(filePath);
  return HASH_COMMENT_EXT_RE.test(name) || HASH_COMMENT_NAME_RE.test(name);
};

/**
 * Lightweight, safe tokenizer for diff lines (rendered as React spans, never HTML strings).
 * Avoids treating CSS hex colors, JS private fields (`this.#foo`),
 * and Rust lifetimes (`'a`) as comments or unterminated strings.
 */
export function tokenizeLine(code: string, filePath?: string): Token[] {
  if (!code) return [];
  const allowHashComment = isHashCommentFile(filePath);
  const tokens: Token[] = [];
  let i = 0;

  const push = (kind: Token["kind"], text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind && kind === "plain") {
      prev.text += text;
    } else {
      tokens.push({ kind, text });
    }
  };

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    // Single-line `//` comment
    if (ch === "/" && next === "/") {
      push("comment", code.slice(i));
      break;
    }

    // Inline `/* ... */` block comment
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      push("comment", code.slice(i, stop));
      i = stop;
      continue;
    }

    // `#` comment only in hash-comment languages and only when not preceded by `.` or word char
    if (ch === "#" && allowHashComment) {
      const prevChar = i > 0 ? code[i - 1] : "";
      const isStartOrSpace = prevChar === "" || /\s/.test(prevChar);
      if (isStartOrSpace) {
        push("comment", code.slice(i));
        break;
      }
    }

    // Double-quoted or template string
    if (ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      push("string", code.slice(i, j));
      i = j;
      continue;
    }

    // Single-quoted string or char literal (skip Rust lifetimes like `'a` or `'static`)
    if (ch === "'") {
      // Rust lifetime: `'ident` not immediately closed by `'`
      const lifetimeMatch = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(code.slice(i));
      const closesRightAfter =
        lifetimeMatch !== null &&
        code[i + lifetimeMatch[0].length] === "'";
      if (lifetimeMatch && !closesRightAfter) {
        push("type", lifetimeMatch[0]);
        i += lifetimeMatch[0].length;
        continue;
      }
      // Look for closing quote on the same line
      let j = i + 1;
      let closed = false;
      while (j < code.length) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === "'") {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        push("string", code.slice(i, j));
        i = j;
      } else {
        push("plain", ch);
        i += 1;
      }
      continue;
    }

    // Hex color literal or JS private field (`#foo`) stays plain
    if (ch === "#") {
      const restMatch = /^#[A-Za-z0-9_]+/.exec(code.slice(i));
      if (restMatch) {
        push("plain", restMatch[0]);
        i += restMatch[0].length;
        continue;
      }
      push("plain", ch);
      i += 1;
      continue;
    }

    // Number literal
    if (ch >= "0" && ch <= "9") {
      const prevChar = i > 0 ? code[i - 1] : "";
      if (!/[A-Za-z_]/.test(prevChar)) {
        const numMatch = /^\d+(?:\.\d+)?/.exec(code.slice(i));
        if (numMatch) {
          push("number", numMatch[0]);
          i += numMatch[0].length;
          continue;
        }
      }
    }

    // Identifier / keyword / type
    if (/[A-Za-z_]/.test(ch)) {
      const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(code.slice(i));
      if (idMatch) {
        const word = idMatch[0];
        if (KEYWORDS.has(word)) {
          push("keyword", word);
        } else if (word[0] >= "A" && word[0] <= "Z") {
          push("type", word);
        } else {
          push("plain", word);
        }
        i += word.length;
        continue;
      }
    }

    push("plain", ch);
    i += 1;
  }

  return tokens;
}

/**
 * Emit RFC3339 ISO-8601 timestamp matching Rust `Comment.time: DateTime<Utc>`.
 */
export function formatCommentTime(date = new Date()): string {
  return date.toISOString();
}

/**
 * Format stored comment timestamps (RFC3339 ISO or legacy `"HH:mm"`) for local display.
 */
export function displayCommentTime(value: string): string {
  if (!value) return "";
  if (/^\d{1,2}:\d{2}$/.test(value)) return value;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  const d = new Date(parsed);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function formatReviewPrompt(files: readonly FileChange[]): string {
  const lines: string[] = [];
  for (const file of files) {
    for (const comment of file.comments) {
      const lineNo = comment.new_line ?? comment.old_line ?? comment.line;
      const body = comment.text.trim();
      if (!body || comment.sent_at) continue;
      lines.push(`- ${file.path}:${lineNo} ${body}${comment.context ? `\n  原文：${comment.context}` : ""}`);
    }
  }
  return `按审阅评论修改：\n${lines.join("\n")}`;
}

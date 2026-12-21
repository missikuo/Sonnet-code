import { useState, type ReactNode } from "react";
import { Icon } from "../../components/visual";
import { durationMs } from "../../styles/tokens";
import "./notes.css";

function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), durationMs.copied);
      })
      .catch(() => {
        // Ignore clipboard errors in restricted contexts.
      });
  };

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{language || "code"}</span>
        <button type="button" className="btn ghost" onClick={handleCopy}>
          <Icon name={copied ? "check" : "copy"} size={12} />
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * XSS-safe inline markdown parser. Never uses dangerouslySetInnerHTML.
 * Handles escapes, inline code, links (http/https only), nested bold/italic,
 * and strikethrough without italicizing arithmetic like `a * b * c`.
 */
function renderInline(text: string, keyPrefix: string, depth = 0): ReactNode[] {
  if (depth > 4) return [text];
  const nodes: ReactNode[] = [];
  let i = 0;
  let buf = "";
  let idx = 0;

  const flush = () => {
    if (buf) {
      nodes.push(buf);
      buf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Backslash escape for common Markdown punctuation
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|>]/.test(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code (highest priority, raw content)
    if (ch === "`") {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") tickLen++;
      const fence = "`".repeat(tickLen);
      const close = text.indexOf(fence, i + tickLen);
      if (close !== -1) {
        flush();
        nodes.push(
          <code key={`${keyPrefix}-c-${idx++}`}>
            {text.slice(i + tickLen, close)}
          </code>,
        );
        i = close + tickLen;
        continue;
      }
      buf += fence;
      i += tickLen;
      continue;
    }

    // Link [label](url) — strictly sanitized to http/https
    if (ch === "[") {
      const mid = text.indexOf("](", i + 1);
      if (mid !== -1) {
        const end = text.indexOf(")", mid + 2);
        if (end !== -1) {
          const label = text.slice(i + 1, mid);
          const urlRaw = text.slice(mid + 2, end);
          const safeHref = sanitizeUrl(urlRaw);
          if (safeHref) {
            flush();
            nodes.push(
              <a
                key={`${keyPrefix}-a-${idx++}`}
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="md-link"
              >
                {renderInline(label, `${keyPrefix}-al-${idx}`, depth + 1)}
              </a>,
            );
            i = end + 1;
            continue;
          }
        }
      }
    }

    // Strikethrough ~~text~~
    if (ch === "~" && text[i + 1] === "~") {
      const close = text.indexOf("~~", i + 2);
      if (close > i + 2) {
        flush();
        nodes.push(
          <span key={`${keyPrefix}-d-${idx++}`} className="md-del">
            {renderInline(text.slice(i + 2, close), `${keyPrefix}-dl-${idx}`, depth + 1)}
          </span>,
        );
        i = close + 2;
        continue;
      }
    }

    // Bold **text** (supports nested italic/code/links)
    if (ch === "*" && text[i + 1] === "*") {
      const nextChar = text[i + 2];
      if (nextChar && !/\s/.test(nextChar)) {
        let close = text.indexOf("**", i + 2);
        // Handle `**bold *italic***` / `***both***` by pairing the outermost `**`
        while (close > i + 2 && text[close + 2] === "*") {
          close += 1;
        }
        if (close > i + 2 && !/\s/.test(text[close - 1])) {
          flush();
          nodes.push(
            <strong key={`${keyPrefix}-b-${idx++}`}>
              {renderInline(text.slice(i + 2, close), `${keyPrefix}-bl-${idx}`, depth + 1)}
            </strong>,
          );
          i = close + 2;
          continue;
        }
      }
    }

    // Italic *text* — reject whitespace flanking so `a * b * c` stays literal
    if (ch === "*" && text[i + 1] !== "*") {
      const nextChar = text[i + 1];
      if (nextChar && !/\s/.test(nextChar)) {
        let close = i + 1;
        while (close < text.length) {
          if (
            text[close] === "*" &&
            text[close - 1] !== "\\" &&
            !/\s/.test(text[close - 1])
          ) {
            if (text[close + 1] === "*") {
              // Skip past ** pair belonging to an inner bold span
              close += 2;
              continue;
            }
            break;
          }
          close++;
        }
        if (close < text.length && text[close] === "*") {
          flush();
          nodes.push(
            <em key={`${keyPrefix}-e-${idx++}`}>
              {renderInline(text.slice(i + 1, close), `${keyPrefix}-el-${idx}`, depth + 1)}
            </em>,
          );
          i = close + 1;
          continue;
        }
      }
    }

    buf += ch;
    i++;
  }

  flush();
  return nodes;
}

const isTableSeparator = (line: string): boolean =>
  /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);

const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
};

const isHrLine = (line: string): boolean =>
  /^\s{0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/.test(line);

const isFenceLine = (line: string): RegExpExecArray | null =>
  /^\s{0,3}```([^\s`]*)?\s*$/.exec(line);

interface ListItem {
  indent: number;
  ordered: boolean;
  task: boolean | null;
  text: string;
  key: string;
  children: ListItem[];
}

function parseListBlock(
  lines: string[],
  start: number,
): { ordered: boolean; items: ListItem[]; nextIndex: number } {
  const firstMatch = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[start]);
  const rootOrdered = firstMatch ? /^\d+\.$/.test(firstMatch[2]) : false;
  const flat: Array<ListItem> = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    const match = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (!match) break;
    const indent = match[1].replace(/\t/g, "  ").length;
    const ordered = /^\d+\.$/.test(match[2]);
    let content = match[3];
    let task: boolean | null = null;
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(content);
    if (!ordered && taskMatch) {
      task = taskMatch[1].toLowerCase() === "x";
      content = taskMatch[2];
    }
    flat.push({
      indent,
      ordered,
      task,
      text: content,
      key: `li-${i}`,
      children: [],
    });
    i++;
  }

  // Group into nested tree using indent stack
  const roots: ListItem[] = [];
  const stack: ListItem[] = [];
  for (const item of flat) {
    while (stack.length > 0 && stack[stack.length - 1].indent >= item.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(item);
    } else {
      stack[stack.length - 1].children.push(item);
    }
    stack.push(item);
  }

  return { ordered: rootOrdered, items: roots, nextIndex: i };
}

function renderListItems(items: ListItem[]): ReactNode[] {
  return items.map((item) => {
    const childOrdered = item.children[0]?.ordered ?? false;
    return (
      <li key={item.key} className={item.task !== null ? "md-task-item" : undefined}>
        {item.task !== null && (
          <span
            className={`md-task-box${item.task ? " checked" : ""}`}
            aria-label={item.task ? "已完成" : "未完成"}
          />
        )}
        <span>
          {renderInline(item.text, item.key)}
          {item.children.length > 0 &&
            (childOrdered ? (
              <ol style={{ paddingLeft: 20, marginTop: 4 }}>
                {renderListItems(item.children)}
              </ol>
            ) : (
              <ul style={{ marginTop: 4 }}>{renderListItems(item.children)}</ul>
            ))}
        </span>
      </li>
    );
  });
}

export function MarkdownView({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const fenceOpen = isFenceLine(line);
    if (fenceOpen) {
      const lang = fenceOpen[1] ?? "";
      const codeLines: string[] = [];
      const start = i;
      i++;
      while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <CodeBlock key={`code-${start}`} language={lang} code={codeLines.join("\n")} />,
      );
      continue;
    }

    if (isHrLine(line)) {
      blocks.push(<hr key={`hr-${i}`} className="md-hr" />);
      i++;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], `h-${i}`);
      if (level === 1) {
        blocks.push(
          <h1
            key={`h-${i}`}
            style={{ fontSize: 19, fontWeight: 650, color: "var(--fg)", margin: "18px 0 8px" }}
          >
            {content}
          </h1>,
        );
      } else if (level === 2) {
        blocks.push(
          <h2
            key={`h-${i}`}
            style={{ fontSize: 16, fontWeight: 600, color: "var(--fg)", margin: "18px 0 6px" }}
          >
            {content}
          </h2>,
        );
      } else if (level === 3) {
        blocks.push(<h3 key={`h-${i}`}>{content}</h3>);
      } else {
        blocks.push(
          <h4
            key={`h-${i}`}
            style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg2)", margin: "14px 0 4px" }}
          >
            {content}
          </h4>,
        );
      }
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote key={`q-${start}`} className="md-blockquote">
          {quoteLines.map((qLine, qIdx) => (
            <span key={`ql-${start}-${qIdx}`}>
              {qIdx > 0 && <br />}
              {renderInline(qLine, `q-${start}-${qIdx}`)}
            </span>
          ))}
        </blockquote>,
      );
      continue;
    }

    // GFM table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const start = i;
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`tbl-${start}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={`th-${start}-${hIdx}`}>
                    {renderInline(h, `th-${start}-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={`tr-${start}-${rIdx}`}>
                  {headers.map((_, cIdx) => (
                    <td key={`td-${start}-${rIdx}-${cIdx}`}>
                      {renderInline(row[cIdx] ?? "", `td-${start}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Bullet / ordered / task list
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const start = i;
      const parsed = parseListBlock(lines, start);
      i = parsed.nextIndex;
      blocks.push(
        parsed.ordered ? (
          <ol key={`ol-${start}`} style={{ paddingLeft: 20 }}>
            {renderListItems(parsed.items)}
          </ol>
        ) : (
          <ul key={`ul-${start}`}>{renderListItems(parsed.items)}</ul>
        ),
      );
      continue;
    }

    const paraLines: string[] = [];
    const start = i;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !isFenceLine(lines[i]) &&
      !isHrLine(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${start}`}>
        {paraLines.map((pLine, idx) => (
          <span key={`pl-${start}-${idx}`}>
            {idx > 0 && <br />}
            {renderInline(pLine, `p-${start}-${idx}`)}
          </span>
        ))}
      </p>,
    );
  }

  return <div className="note">{blocks}</div>;
}

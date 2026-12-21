import type { ReactNode } from "react";

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  let idx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      nodes.push(token);
    }
    lastIndex = pattern.lastIndex;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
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

    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={`code-${i}`}
          style={{
            background: "var(--fill)",
            borderRadius: "var(--r)",
            padding: "10px 12px",
            margin: "10px 0",
            font: "12px/1.75 var(--mono)",
            color: "var(--fg2)",
            overflowX: "auto",
          }}
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], `h-${i}`);
      blocks.push(
        <h3
          key={`h-${i}`}
          style={
            level <= 2
              ? { fontSize: 15, fontWeight: 600, color: "var(--fg)", margin: "18px 0 6px" }
              : undefined
          }
        >
          {content}
        </h3>,
      );
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(
          <li key={`li-${i}`}>
            {renderInline(lines[i].replace(/^[-*]\s+/, ""), `li-${i}`)}
          </li>,
        );
        i++;
      }
      blocks.push(<ul key={`ul-${start}`}>{items}</ul>);
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(
          <li key={`oli-${i}`}>
            {renderInline(lines[i].replace(/^\d+\.\s+/, ""), `oli-${i}`)}
          </li>,
        );
        i++;
      }
      blocks.push(
        <ol key={`ol-${start}`} style={{ paddingLeft: 20 }}>
          {items}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    const start = i;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i])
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

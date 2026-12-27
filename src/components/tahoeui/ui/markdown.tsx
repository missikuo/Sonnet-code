"use client";
/* Sonnet 改动（npx tahoeui@latest update 会覆盖，更新前先备份本文件）：
   - 段落、列表项、表格单元格里的文件路径可点击打开代码视图（sonnet/fileLinks）；
   - 行内代码整段是路径时也可点；复制按钮中文。 */
import { isValidElement, type ComponentProps, type ReactNode } from "react";
import { Streamdown } from "streamdown";
import { cn } from "../lib/utils";
import { CopyButton, type MarkdownProps } from "./response";
import { LinkFiles, isFilePath, useOpenFile } from "../sonnet/fileLinks";

type El<T extends keyof React.JSX.IntrinsicElements> = ComponentProps<T> & { node?: unknown };

/* Sizes are inherited, so the same markdown reads at 16px in a reply and 13px in the thinking. */
const components: ComponentProps<typeof Streamdown>["components"] = {
  h1: ({ children }: El<"h1">) => <h3 className="mt-2 font-medium">{children}</h3>,
  h2: ({ children }: El<"h2">) => <h3 className="mt-2 font-medium">{children}</h3>,
  h3: ({ children }: El<"h3">) => <h4 className="mt-2 font-medium">{children}</h4>,
  h4: ({ children }: El<"h4">) => <h5 className="font-medium">{children}</h5>,
  p: ({ children }: El<"p">) => (
    <p>
      <LinkFiles>{children}</LinkFiles>
    </p>
  ),
  strong: ({ children }: El<"strong">) => <strong className="font-medium">{children}</strong>,
  ul: ({ children }: El<"ul">) => <ul className="grid list-disc gap-1 pl-5 marker:text-muted-foreground">{children}</ul>,
  ol: ({ children, start }: El<"ol">) => (
    <ol start={start} className="grid list-decimal gap-1 pl-5 tabular-nums marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ children }: El<"li">) => (
    <li className="pl-1">
      <LinkFiles>{children}</LinkFiles>
    </li>
  ),
  a: ({ children, href }: El<"a">) => (
    <a href={href} target="_blank" rel="noreferrer" className="underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">
      {children}
    </a>
  ),
  blockquote: ({ children }: El<"blockquote">) => <blockquote className="border-l-2 border-border pl-4 text-muted-foreground">{children}</blockquote>,
  img: ({ src, alt }: El<"img">) => <img src={src} alt={alt ?? ""} className="rounded-xl" />,
  hr: () => <hr className="border-t border-border" />,
  table: ({ children }: El<"table">) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-subtitle tabular-nums">{children}</table>
    </div>
  ),
  th: ({ children }: El<"th">) => <th className="whitespace-nowrap border-b border-border py-2 pr-6 font-normal text-muted-foreground">{children}</th>,
  td: ({ children }: El<"td">) => (
    <td className="border-b border-border py-2 pr-6">
      <LinkFiles>{children}</LinkFiles>
    </td>
  ),
  inlineCode: ({ children }: El<"code">) => <InlineCode>{children}</InlineCode>,
  // Overriding pre also stops Streamdown from telling block code apart, so pre draws the whole block.
  pre: ({ children }: El<"pre">) => <CodeBlock code={textOf(children)} />,
};

function InlineCode({ children }: { children?: ReactNode }) {
  const open = useOpenFile();
  const path = open ? isFilePath(children) : null;
  // tahoeui-allow: follows the size of the text around it
  const code = <code className={cn("rounded-sm bg-hover px-1 py-0.5 text-[0.875em]", path && "text-[color:var(--sonnet-accent)]")}>{children}</code>;
  if (!path) return code;
  return (
    <button type="button" className="hover:underline" onClick={() => open?.(path)}>
      {code}
    </button>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

function CodeBlock({ code }: { code: string }) {
  const text = code.replace(/\n$/, "");
  return (
    <div className="flex items-start rounded-xl bg-hover">
      <pre className="min-w-0 flex-1 overflow-x-auto py-3 pl-4 text-caption leading-5">
        <code>{text}</code>
      </pre>
      <CopyButton text={text} label="复制代码" className="m-2" />
    </div>
  );
}

/* A table is a table only once the line under its head is complete; until then its head would show as
   raw pipes. So a head at the end of a reply being written waits for its first row. */
const TABLE_HEAD = /(^|\n[ \t]*\n)[ \t]*\|[^\n]*(\n[|\s:-]*)?$/;

/** The markdown renderer. Response loads it when there is text to draw, so nothing else should import it. */
export default function Markdown({ text, streaming, caret }: MarkdownProps) {
  return (
    <Streamdown
      mode={streaming ? "streaming" : "static"}
      components={components}
      controls={false}
      linkSafety={{ enabled: false }}
      className={cn("grid min-w-0 gap-3 space-y-0 break-words", caret && "tahoeui-caret")}
    >
      {streaming ? text.replace(TABLE_HEAD, "$1") : text}
    </Streamdown>
  );
}

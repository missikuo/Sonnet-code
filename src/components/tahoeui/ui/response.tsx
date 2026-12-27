"use client";
/* Sonnet 改动（tahoeui update 会覆盖）：复制按钮文字改中文。 */
import { lazy, Suspense, useEffect, useState } from "react";
import { useIcons } from "../lib/icon-context";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { IconSwap } from "./icon-swap";
import { Tooltip } from "./tooltip";
import "./response.css";

export function CopyButton({ text, label = "复制", className }: { text: string; label?: string; className?: string }) {
  const { check: Check, copy: Copy } = useIcons();
  const [copies, setCopies] = useState(0);
  const copied = copies > 0;
  // Counted, so that a second press starts the wait again.
  useEffect(() => {
    if (!copies) return;
    const timer = window.setTimeout(() => setCopies(0), 1500);
    return () => window.clearTimeout(timer);
  }, [copies]);
  return (
    <Tooltip content={copied ? "已复制" : label}>
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={label}
        className={cn("shrink-0", className)}
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setCopies((count) => count + 1);
        }}
      >
        <IconSwap id={copied ? "check" : "copy"}>{copied ? <Check /> : <Copy />}</IconSwap>
        <span role="status" className="sr-only">
          {copied && "已复制"}
        </span>
      </Button>
    </Tooltip>
  );
}

export interface MarkdownProps {
  text: string;
  streaming?: boolean;
  /** Ends the text with a cursor. */
  caret?: boolean;
}

interface ResponseProps extends MarkdownProps {
  className?: string;
}

/* The renderer is larger than the rest of the chat together, so it arrives with the first text. Until
   then, and if it never does, Plain shows the words. */
const Markdown = lazy(() => import("./markdown").catch(() => ({ default: Plain })));

type Block = { kind: "p" | "heading" | "code" | "row"; text: string } | { kind: "ul" | "ol"; start: number; items: string[] };

/* Just enough markdown to lay the words out where the renderer will put them, with none of its symbols
   showing. A line may stop anywhere: the reply is still being written. */
function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let fenced = false;
  let joins = false;
  for (const line of text.split("\n")) {
    const last = blocks.at(-1);
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      joins = false;
      if (fenced) blocks.push({ kind: "code", text: "" });
      continue;
    }
    if (fenced && last?.kind === "code") {
      last.text += last.text ? `\n${line}` : line;
      continue;
    }
    // Empty lines, rules, the line under a table's head, and a marker with nothing after it yet.
    if (/^[\s|:*_>#-]*$/.test(line)) {
      joins = false;
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)/.exec(line);
    const item = /^\s*(?:[-*+]|(\d+)[.)])\s+(?:\[[ xX]\]\s+)?(.*)/.exec(line);
    if (heading) blocks.push({ kind: "heading", text: heading[1] });
    else if (item) {
      const kind = item[1] ? "ol" : "ul";
      if (last?.kind === kind) last.items.push(item[2]);
      else blocks.push({ kind, start: Number(item[1] ?? 1), items: [item[2]] });
    } else if (/^\s*\|/.test(line)) blocks.push({ kind: "row", text: line.replace(/^\s*\||\|\s*$/g, "").replace(/\s*\|\s*/g, " · ").trim() });
    else {
      const words = line.replace(/^[\s>]+/, "");
      if (joins && last?.kind === "p") last.text += ` ${words}`;
      else if (joins && last && "items" in last) last.items.push(`${last.items.pop()} ${words}`);
      else blocks.push({ kind: "p", text: words });
    }
    joins = !heading;
  }
  return blocks;
}

/** The words of a line. What stands between backticks is kept as it was written. */
const wordsOf = (line: string) =>
  line
    .split(/(`+[^`]+`+)/)
    .map((piece, i) =>
      i % 2
        ? piece.replace(/^`+|`+$/g, "")
        : piece
            .replace(/!?\[([^\]]*)\]\([^)]*\)?/g, "$1")
            .replace(/!?\[([^\]]*)\]?$/, "$1")
            .replace(/(\*\*|~~)(?=\S)/g, "")
            .replace(/(\S)(\*\*|~~)/g, "$1")
            .replace(/\*(\S|\S[^*]*\S)\*/g, "$1")
            .replace(/([^\x20-\x7e])\*(?=\S)/g, "$1") // Chinese puts no space before it
            .replace(/(^|[\s(])[*_]{1,2}(?=\S)/g, "$1")
            .replace(/([^\s*_])[*_]{1,2}(?=[\s.,;:!?)]|$)/g, "$1")
            .replace(/[*_~`\\]+$/, "")
            .replace(/`/g, "")
            .replace(/\\([!-/:-@[-`{-~])/g, "$1"),
    )
    .join("");

function Plain({ text, caret }: MarkdownProps) {
  return (
    <div className={cn("grid min-w-0 gap-3 break-words", caret && "tahoeui-caret")}>
      {toBlocks(text).map((block, i) => {
        if ("items" in block) {
          const List = block.kind;
          return (
            <List key={i} start={block.kind === "ol" ? block.start : undefined} className={cn("grid gap-1 pl-5 marker:text-muted-foreground", block.kind === "ol" ? "list-decimal tabular-nums" : "list-disc")}>
              {block.items.map((item, n) => (
                <li key={n} className="pl-1">
                  {wordsOf(item)}
                </li>
              ))}
            </List>
          );
        }
        if (block.kind === "heading")
          return (
            <h4 key={i} className="mt-2 font-medium">
              {wordsOf(block.text)}
            </h4>
          );
        if (block.kind === "code")
          return (
            <pre key={i} className="overflow-x-auto rounded-xl bg-hover px-4 py-3 text-caption leading-5">
              {block.text.replace(/\n`{1,2}$/, "")}
            </pre>
          );
        return <p key={i}>{wordsOf(block.text)}</p>;
      })}
    </div>
  );
}

/** Markdown that stays well formed while it streams. */
export function Response({ className, ...props }: ResponseProps) {
  // The type classes stay on our own element: Streamdown merges its className with a stock
  // tailwind-merge, which takes text-body for a colour and drops it.
  return (
    <div className={className}>
      <Suspense fallback={<Plain {...props} />}>
        <Markdown {...props} />
      </Suspense>
    </div>
  );
}

"use client";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { motion } from "motion/react";
import { Fragment, useState, type ReactNode } from "react";
import { useIcons } from "../lib/icon-context";
import { Light } from "../lib/light";
import { useShape } from "../lib/shape-context";
import { useSizeVariant } from "../lib/size-context";
import { spring } from "../lib/springs";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { Tooltip } from "./tooltip";
import { useLive } from "./conversation";
import { MessageScrollerItem } from "./message-scroller";
import { Reasoning } from "./reasoning";
import { CopyButton, Response } from "./response";
import { RowIndex, Rows } from "./step";
import { ToolCall, toolState, type AnyToolView, type ToolPart, type ToolViews } from "./tool-call";

type Part = UIMessage["parts"][number];
type Block =
  | { kind: "text"; text: string; streaming: boolean }
  | { kind: "reasoning"; text: string; streaming: boolean }
  | { kind: "tool"; part: ToolPart }
  | { kind: "other"; part: Part };

/* Providers split one stretch of thinking into several parts; a reader sees one thought. */
function toBlocks(parts: Part[], active: boolean): Block[] {
  const blocks: Block[] = [];
  for (const part of parts) {
    const last = blocks.at(-1);
    if (part.type === "step-start") continue;
    if (part.type === "reasoning") {
      const streaming = active && part.state === "streaming";
      if (last?.kind === "reasoning") blocks[blocks.length - 1] = { kind: "reasoning", text: `${last.text}\n\n${part.text}`, streaming };
      else blocks.push({ kind: "reasoning", text: part.text, streaming });
    } else if (part.type === "text") {
      if (part.text) blocks.push({ kind: "text", text: part.text, streaming: active && part.state === "streaming" });
    } else if (isToolUIPart(part)) blocks.push({ kind: "tool", part });
    else blocks.push({ kind: "other", part });
  }
  return blocks;
}

type Views = Record<string, AnyToolView | undefined> | undefined;

const isRunning = (block: Block, active: boolean, views: Views) =>
  block.kind === "tool"
    ? ["running", "waiting"].includes(toolState(block.part, active, views?.[getToolName(block.part)]))
    : block.kind !== "other" && block.streaming;

/** The call can only go on once a person has answered it, on the approval card or in the page. */
const needsPerson = (part: ToolPart, views: Views) => ["asking", "waiting"].includes(toolState(part, false, views?.[getToolName(part)]));

interface MessageProps<M extends UIMessage> {
  message: M;
  /** This reply is being written: it is the last message and status is "submitted" or "streaming". */
  active?: boolean;
  tools?: ToolViews<M>;
  /** Pass useChat's addToolApprovalResponse. */
  onApproval?: (response: { id: string; approved: boolean }) => void;
  /** Adds a regenerate button under the finished reply. */
  onRegenerate?: () => void;
  /** Draws the parts Message does not: files, sources, and your own data parts. */
  renderPart?: (part: M["parts"][number]) => ReactNode;
}

/** One message from useChat, whatever its parts. */
export function Message<M extends UIMessage>({ message, active = false, tools, onApproval, onRegenerate, renderPart }: MessageProps<M>) {
  const size = useSizeVariant();
  const type = size === "compact" ? "text-subtitle" : "text-reading";
  const text = message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
  if (message.role === "user") {
    return (
      <UserMessage className={type}>
        {message.parts.map((part, i) => (
          <Fragment key={i}>{part.type === "text" ? <p>{part.text}</p> : renderPart?.(part as M["parts"][number])}</Fragment>
        ))}
      </UserMessage>
    );
  }
  if (message.role !== "assistant") return null;

  const blocks = toBlocks(message.parts, active);
  const views = tools as Views;
  const lit = blocks.findIndex((block) => isRunning(block, active, views));
  const asking = blocks.some((block) => block.kind === "tool" && needsPerson(block.part, views));
  return (
    <Rows data-slot="message" data-role="assistant" aria-busy={active} className={cn("min-w-0", type)}>
      {blocks.map((block, i) => {
        if (block.kind === "text")
          return <Response key={i} text={block.text} streaming={block.streaming} caret={block.streaming} className={cn(i > 0 && "mt-3", i < blocks.length - 1 && "mb-3")} />;
        if (block.kind === "reasoning")
          return (
            <RowIndex key={i} value={i}>
              <Reasoning text={block.text} streaming={block.streaming} />
            </RowIndex>
          );
        if (block.kind === "tool")
          return (
            <RowIndex key={block.part.toolCallId} value={i}>
              <ToolCall part={block.part} view={views?.[getToolName(block.part)]} active={active} lit={i === lit} onApproval={onApproval} />
            </RowIndex>
          );
        return <Fragment key={i}>{renderPart?.(block.part as M["parts"][number])}</Fragment>;
      })}
      {active && lit === -1 && !asking && <Pending />}
      {!active && !asking && text && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={spring.slow}
          className="-ml-1.5 mt-2 flex gap-0.5"
        >
          <CopyButton text={text} label="Copy reply" />
          {onRegenerate && <Regenerate onClick={onRegenerate} />}
        </motion.div>
      )}
    </Rows>
  );
}

function UserMessage({ className, children }: { className: string; children: ReactNode }) {
  const shape = useShape();
  const live = useLive();
  // Decided once, as it mounts: a message just sent rises out of the corner nearest the composer, and
  // the ones the conversation opened with do not.
  const [sent] = useState(live);
  const bubble = (
    <motion.article
      initial={sent ? { opacity: 0, y: 8, scale: 0.96 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={spring.moderate}
      data-slot="message"
      data-role="user"
      className={cn(
        "ml-auto grid w-fit max-w-[85%] origin-bottom-right gap-2 whitespace-pre-wrap bg-active px-4 py-2 [overflow-wrap:anywhere]",
        shape.variant === "sharp" ? shape.container : "rounded-2xl",
        className,
      )}
    >
      {children}
    </motion.article>
  );
  // A turn starts 48px below the last one, so nothing of that one is left in the fade above it.
  return live === undefined ? bubble : <MessageScrollerItem anchor className="not-first:mt-6">{bubble}</MessageScrollerItem>;
}

function Regenerate({ onClick }: { onClick: () => void }) {
  const { "rotate-ccw": Icon } = useIcons();
  return (
    <Tooltip content="Try again">
      <Button variant="ghost" size="icon-compact" aria-label="Try again" onClick={onClick}>
        <Icon />
      </Button>
    </Tooltip>
  );
}

/** The reply has been asked for and nothing has arrived yet. */
export function Pending() {
  return (
    <div role="status" aria-label="Working" className="flex h-7 items-center">
      <span className="flex size-4 translate-y-px items-center justify-center">
        <Light />
      </span>
    </div>
  );
}

interface ReplyErrorProps {
  /** Pass useChat's regenerate. */
  onRetry: () => void;
  /** What went wrong, in words for the reader. useChat's error.message can hold server details. */
  children?: ReactNode;
}

/** For status "error": what arrived stays on screen, and this follows it. */
export function ReplyError({ onRetry, children = "The reply was cut off." }: ReplyErrorProps) {
  const { "circle-alert": Icon } = useIcons();
  return (
    <div role="alert" className="flex min-h-7 items-center gap-2 text-body">
      <span className="flex size-4 items-center justify-center text-destructive">
        <Icon size={14} strokeWidth={1.5} />
      </span>
      <span>{children}</span>
      <Button variant="secondary" size="compact" className="ml-2" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

/** The agent has stopped to ask. The next message has to wait for the answer. Pass the views as well
 *  when one of them has a waiting text. */
export const isAsking = <M extends UIMessage>(messages: M[], tools?: ToolViews<M>) =>
  messages.at(-1)?.parts.some((part) => isToolUIPart(part) && needsPerson(part, tools as Views)) ?? false;

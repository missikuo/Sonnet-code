/**
 * 把 Sonnet 的工具步骤（ipc ToolCall）转成 Tahoe ToolCall 认的 AI SDK 消息片段。
 * 只用 ai 包的类型，不引入它的运行时代码。
 */
import type { ToolCall as SonnetStep } from "../../../ipc";
import type { ToolPart } from "../ui/tool-call";

const FAILED = new Set(["failed"]);
const DECLINED = new Set(["declined", "rejected"]);

export function stepToPart(step: SonnetStep, opts: { live: boolean; title: string }): ToolPart {
  const base = {
    type: "dynamic-tool" as const,
    toolName: step.name,
    toolCallId: step.id,
    title: opts.title,
    input: step.input || undefined,
  };
  const status = step.status ?? "";
  if (FAILED.has(status)) return { ...base, state: "output-error", errorText: step.output ?? "" } as unknown as ToolPart;
  if (DECLINED.has(status))
    return { ...base, state: "output-denied", approval: { id: step.id, approved: false } } as unknown as ToolPart;
  // 运行中和已取消都是 input-available：Tahoe 按 active 区分「运行中 / 已停止」
  if (opts.live || status === "cancelled") return { ...base, state: "input-available" } as unknown as ToolPart;
  return { ...base, state: "output-available", output: step.output ?? "" } as unknown as ToolPart;
}

/** 审批卡用的占位片段：内容全部由 approval 覆盖提供。 */
export function approvalPart(id: string, name: string): ToolPart {
  return {
    type: "dynamic-tool",
    toolName: name,
    toolCallId: id,
    state: "approval-requested",
    input: undefined,
    approval: { id },
  } as unknown as ToolPart;
}

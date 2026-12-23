import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Reference, Task } from "./generated";
import type { ViewProps } from "../features/context";

/** 把一段文字暂存为会话附件引用（与「引用本轮」同一后端命令） */
export function stageExcerpt(taskId: string, name: string, text: string) {
  return invoke<Reference>("stage_excerpt", { taskId, name, text });
}

export async function quote(
  wb: ViewProps,
  source: Task,
  name: string,
  text: string,
  target: Task = source,
) {
  if (!isTauri()) return wb.notify("请在桌面端引用选区");
  if (!text.trim()) return wb.notify("请先选择内容");
  const attachment = await stageExcerpt(source.id, name, text);
  const event = new CustomEvent("sonnet:excerpt", {
    detail: { taskId: target.id, attachment },
    cancelable: true,
  });
  if (window.dispatchEvent(event)) {
    await wb.editTask(target.id, {
      kind: "draft",
      text: target.draft,
      refs: [...target.refs, attachment],
    });
    wb.openTask(target.id, "work");
  }
  wb.notify("已添加引用");
}

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { EVENT_NAME, type CoreEvent, type RuntimeInfo } from "./generated";

export type * from "./generated";
export { desktop, onTerminalOutput } from "./desktop";

export const runtimeInfo = () => invoke<RuntimeInfo>("runtime_info");

export const onDelta = (receive: (delta: CoreEvent) => void) =>
  listen<CoreEvent>(EVENT_NAME, ({ payload }) => receive(payload), {
    target: "main",
  });

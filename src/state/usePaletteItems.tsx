import { useMemo } from "react";
import type { PaletteItem } from "../components/ui";
import { Loader, stepAnimKind } from "../components/visual";
import { stateNames, type ViewProps } from "../features/context";
import type { Preferences, Task, Workspace } from "../ipc";
import { resolveTheme } from "./helpers";

interface PaletteDeps extends Pick<
  ViewProps,
  "navigate" | "newTask" | "openTask" | "pickWorkspace"
> {
  workspace: Workspace | null;
  themePreference: Preferences["theme"];
  sidebarActive: Task[];
  sidebarSettled: Task[];
  updatePreferences: (patch: Partial<Preferences>) => unknown;
}

/** 命令面板（Ctrl K）的条目：固定命令 + 当前项目的会话和笔记。 */
export function usePaletteItems({
  workspace,
  themePreference,
  sidebarActive,
  sidebarSettled,
  navigate,
  newTask,
  openTask,
  pickWorkspace,
  updatePreferences,
}: PaletteDeps): PaletteItem[] {
  return useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: "cmd-new",
        group: "命令",
        label: "新建会话",
        hint: "Ctrl N",
        run: () => newTask(),
      },
      {
        id: "cmd-board",
        group: "命令",
        label: "打开并行看板",
        run: () => navigate("board"),
      },
      {
        id: "cmd-inbox",
        group: "命令",
        label: "打开收件箱",
        run: () => navigate("inbox"),
      },
      {
        id: "cmd-usage",
        group: "命令",
        label: "查看用量与额度",
        run: () => navigate("usage"),
      },
      {
        id: "cmd-notes",
        group: "命令",
        label: "打开笔记",
        run: () => navigate("notes"),
      },
      {
        id: "cmd-auto",
        group: "命令",
        label: "打开自动化",
        run: () => navigate("auto"),
      },
      {
        id: "cmd-settings",
        group: "命令",
        label: "打开设置",
        hint: "Ctrl ,",
        run: () => navigate("settings"),
      },
      {
        id: "cmd-theme",
        group: "命令",
        label: "切换深浅主题",
        run: () =>
          updatePreferences({
            theme: resolveTheme(themePreference) === "dark" ? "light" : "dark",
          }),
      },
      {
        id: "cmd-open-ws",
        group: "命令",
        label: "打开项目文件夹…",
        run: () => pickWorkspace(),
      },
    ];
    if (workspace) {
      for (const t of [...sidebarActive, ...sidebarSettled]) {
        const lastTurn = t.turns[t.turns.length - 1];
        const leading =
          t.state === "run" ||
          t.state === "ask" ||
          t.state === "failed" ||
          t.state === "stop" ? (
            <Loader kind={stepAnimKind(t.state, t.title, lastTurn)} size={13} />
          ) : undefined;
        items.push({
          id: `task-${t.id}`,
          group: "会话",
          label: t.title,
          detail: t.branch || stateNames[t.state],
          leading,
          run: () => openTask(t.id, "work"),
        });
      }
      for (const n of workspace.notes) {
        items.push({
          id: `note-${n.id}`,
          group: "笔记",
          label: n.title,
          run: () => navigate("notes"),
        });
      }
    }
    return items;
  }, [
    navigate,
    newTask,
    openTask,
    pickWorkspace,
    sidebarActive,
    sidebarSettled,
    themePreference,
    updatePreferences,
    workspace,
  ]);
}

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
  /** 当前打开的会话；有它时命令面板列出「当前会话」动作（与侧栏右键菜单同一组） */
  task: Task | null;
  taskActions: {
    toggleSettle: (task: Task) => void | Promise<unknown>;
    togglePin: (task: Task) => void | Promise<unknown>;
    toggleUnread: (task: Task) => void | Promise<unknown>;
    startRename: (task: Task) => void | Promise<unknown>;
    copyTaskId: (task: Task) => void | Promise<unknown>;
    deleteTask: (task: Task) => void | Promise<unknown>;
  };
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
  task,
  taskActions,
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
    if (task && task.turns.length > 0) {
      const g = "当前会话";
      const title = task.title || "新会话";
      if (!task.parent_id && task.state !== "closed") {
        items.push({
          id: "thread-settle",
          group: g,
          label: task.settled ? "移回进行中" : "沉淀",
          detail: title,
          hint: "Ctrl Shift S",
          run: () => taskActions.toggleSettle(task),
        });
      }
      items.push(
        {
          id: "thread-pin",
          group: g,
          label: task.group === "已置顶" ? "取消置顶" : "置顶",
          detail: title,
          run: () => taskActions.togglePin(task),
        },
        {
          id: "thread-unread",
          group: g,
          label: task.unread ? "标为已读" : "标为未读",
          detail: title,
          run: () => taskActions.toggleUnread(task),
        },
        {
          id: "thread-rename",
          group: g,
          label: "重命名…",
          detail: title,
          hint: "F2",
          run: () => taskActions.startRename(task),
        },
        {
          id: "thread-copy-id",
          group: g,
          label: "复制会话 ID",
          detail: title,
          run: () => taskActions.copyTaskId(task),
        },
      );
      if (!["run", "ask", "wait"].includes(task.state)) {
        items.push({
          id: "thread-delete",
          group: g,
          label: "删除会话…",
          detail: title,
          run: () => taskActions.deleteTask(task),
        });
      }
    }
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
    task,
    taskActions,
    themePreference,
    updatePreferences,
    workspace,
  ]);
}

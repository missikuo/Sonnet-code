import { TButton } from "../../components/tahoeui/sonnet/controls";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Icon } from "../../components/visual";
import type { Task } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { live, type MenuEntry, type ViewProps } from "../context";
import { isNewTask } from "./utils";

const shortRef = (name: string) => name.replace(/^refs\/(heads|remotes)\//, "");

export function BranchPicker({
  wb,
  task,
  disabled,
}: {
  wb: ViewProps;
  task: Task;
  disabled?: boolean;
}) {
  const [base, setBase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  useEffect(() => {
    let current = true;
    setLocal(undefined);
    if (task.dir === "current" && isTauri()) {
      void desktop
        .gitRefs(task.id)
        .then((refs) => {
          if (current) setLocal(refs.find((ref) => ref.current)?.name);
        })
        .catch(() => {});
    }
    return () => {
      current = false;
    };
  }, [task.id, task.dir, task.branch]);
  const draftTree =
    task.dir === "tree" &&
    isNewTask(task) &&
    !task.branch.startsWith("sonnet/task-");
  useEffect(() => {
    let current = true;
    setBase(null);
    if (draftTree && isTauri())
      void desktop
        .gitWorktreeBase(task.id)
        .then((value) => {
          if (current) setBase(value);
        })
        .catch(wb.reportError);
    return () => {
      current = false;
    };
  }, [task.id, draftTree]);

  const switchTo = async (name: string, create: boolean, from?: string) => {
    if (
      !(await wb.confirm(
        "切换本地分支",
        `将${create ? "新建并" : ""}切换到 ${name}，共享此项目目录的会话也会受影响。`,
        "切换",
      ))
    )
      return;
    setBusy(true);
    try {
      const branch = await desktop.gitSwitchBranch(task.id, name, create, from);
      setLocal(branch);
      await wb.refreshTask(task.id);
    } finally {
      setBusy(false);
    }
  };
  const open = async (anchor: HTMLElement) => {
    if (!isTauri()) return wb.notify("请在桌面端选择 Git 分支");
    const refs = await desktop.gitRefs(task.id);
    if (!anchor.isConnected) return;
    const locked =
      live(task) || task.state === "closed" || task.kind !== "root";
    const entries: MenuEntry[] = [];
    const chooseBase = async (ref: string) =>
      setBase(await desktop.gitWorktreeBase(task.id, ref));
    if (draftTree) {
      entries.push({
        label: "从当前检出创建",
        hint: "HEAD",
        checked: !base,
        run: () => chooseBase(""),
      });
    } else if (task.dir === "current") {
      entries.push({
        label: "新建分支并切换…",
        icon: <Icon name="plus" />,
        disabled: locked,
        run: async () => {
          const name = (await wb.prompt("新建分支名称", "", "继续"))?.trim();
          if (name) await switchTo(name, true);
        },
      });
    } else {
      entries.push({
        label: "复制当前分支名",
        icon: <Icon name="copy" />,
        run: () => navigator.clipboard.writeText(task.branch),
      });
    }
    for (const remote of [false, true]) {
      const group = refs.filter((item) => item.remote === remote);
      if (!group.length) continue;
      const source = remote ? "远端分支" : "本地分支";
      entries.push({
        heading: true,
        label:
          task.dir === "tree" && !draftTree
            ? `从${source}新建工作树会话`
            : source,
      });
      for (const item of group) {
        const ref = `refs/${remote ? "remotes" : "heads"}/${item.name}`;
        entries.push({
          label: item.name,
          hint:
            item.ahead || item.behind
              ? `↑${item.ahead} ↓${item.behind}`
              : item.last_commit.slice(0, 7),
          checked: draftTree
            ? base
              ? base === ref || base === item.name
              : item.current
            : item.current,
          disabled: locked || (task.dir === "current" && item.current),
          run: async () => {
            if (draftTree) return chooseBase(ref);
            if (task.dir === "tree") return wb.newTask(ref);
            await switchTo(
              remote ? item.name.replace(/^[^/]+\//, "") : item.name,
              remote,
              remote ? ref : undefined,
            );
          },
        });
      }
    }
    entries[0].searchPlaceholder = draftTree
      ? "搜索工作树基准分支"
      : "搜索分支";
    wb.menu(anchor, entries);
  };
  const label = draftTree
    ? `基于 ${base ? shortRef(base) : "HEAD"}`
    : local || task.branch || "当前分支";
  return (
    <TButton variant="ghost" size="compact" data-layout="sonnet"
      type="button"
      className="branch-picker"
      disabled={busy || disabled}
      aria-label={draftTree ? "选择工作树基准分支" : "分支操作"}
      data-tip={label}
      onClick={(event) => void open(event.currentTarget).catch(wb.reportError)}
    >
      <Icon name="branch" size={13} />
      <span>{label}</span>
      <Icon name="down" size={11} />
    </TButton>
  );
}

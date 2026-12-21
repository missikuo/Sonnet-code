import type { MouseEvent } from "react";
import { Icon, Meter } from "../../components/visual";
import type { Task, Workspace } from "../../ipc";
import { providerNames, type MenuEntry, type ProjectScript } from "../context";
import type { WorkbenchProps } from "./types";
import {
  DEFAULT_HIDDEN_DETAILS,
  DETAIL_ITEMS,
  diffTotals,
  estimateContextPct,
  findLimitsForProfile,
  findProfile,
  fmtDuration,
  fmtMmss,
  getElapsedSeconds,
  invokeOpenExternal,
  limitLevelClass,
} from "./utils";

interface DetailsCardProps {
  wb: WorkbenchProps;
  task: Task;
  workspace: Workspace;
  visible: boolean | "auto" | "on" | "off";
  nowMs: number;
}

const SCRIPTS: ProjectScript[] = ["dev", "test", "build"];

export function DetailsCard({
  wb,
  task,
  workspace,
  visible,
  nowMs,
}: DetailsCardProps) {
  const hidden = new Set(wb.snapshot.preferences.hidden_details);
  const show = (key: string) => !hidden.has(key);

  const toggleItem = async (key: string) => {
    const next = new Set(wb.snapshot.preferences.hidden_details);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    try {
      await wb.updatePreferences({ hidden_details: Array.from(next) });
    } catch (err) {
      wb.reportError(err);
    }
  };

  const openConfigMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      { heading: true, label: "在会话详情中显示" },
      ...DETAIL_ITEMS.map((item) => ({
        label: item.label,
        checked: show(item.key),
        run: () => toggleItem(item.key),
      })),
      {
        label: "恢复默认值",
        run: async () => {
          try {
            await wb.updatePreferences({
              hidden_details: DEFAULT_HIDDEN_DETAILS,
            });
          } catch (err) {
            wb.reportError(err);
          }
        },
      },
    ];
    wb.menu(anchor, entries);
  };

  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    openConfigMenu(e.currentTarget);
  };

  const openDirMenu = (anchor: HTMLElement) => {
    const canSwitch = task.state === "draft" && task.turns.length === 0;
    const entries: MenuEntry[] = [
      { heading: true, label: "工作目录" },
      {
        label: "当前目录",
        hint: workspace.path,
        checked: task.dir === "current",
        disabled: !canSwitch,
        run: () =>
          wb.editTask(task.id, {
            kind: "options",
            profile_id: task.profile_id,
            model: task.model,
            mode: task.mode,
            dir: "current",
          }),
      },
      {
        label:
          task.dir === "tree" && !canSwitch
            ? `独立工作树 · ${task.branch}`
            : "独立工作树",
        hint: "隔离分支，适合并行任务",
        checked: task.dir === "tree",
        disabled: !canSwitch,
        run: () =>
          wb.editTask(task.id, {
            kind: "options",
            profile_id: task.profile_id,
            model: task.model,
            mode: task.mode,
            dir: "tree",
          }),
      },
      {
        label: "在资源管理器中打开",
        icon: <Icon name="folder" />,
        run: () => invokeOpenExternal(wb, task.id, "folder"),
      },
      {
        label: "在终端中打开",
        icon: <Icon name="term" />,
        run: () => wb.showTerminal(true),
      },
    ];
    wb.menu(anchor, entries);
  };

  const profile = findProfile(wb.snapshot, task.profile_id);
  const { session, weekly } = findLimitsForProfile(
    wb.snapshot,
    profile?.id ?? null,
  );
  const totals = diffTotals(task.files);
  const ctxPct = estimateContextPct(task);
  const enabledAutos = workspace.automations.filter((a) => a.enabled).length;
  const elapsed = getElapsedSeconds(task, nowMs);
  const editorName = wb.snapshot.preferences.editor || "VS Code";

  const rows: React.ReactNode[] = [];

  if (show("env")) {
    rows.push(
      <div
        key="env"
        className="t3r wb-clickable"
        data-act="env"
        onClick={() => void invokeOpenExternal(wb, task.id, "folder")}
      >
        <Icon name="folder" />
        <span className="t3l">环境</span>
        <span className="t3v">本机 · Windows</span>
      </div>,
    );
  }

  if (show("wt")) {
    rows.push(
      <div
        key="wt"
        className="t3r wb-clickable"
        data-menu="wt"
        onClick={(e) => openDirMenu(e.currentTarget)}
      >
        <Icon name="layers" />
        <span className="t3l">{task.dir === "tree" ? "工作树" : "本地检出"}</span>
        <span className="t3v">
          <span className="mono">
            {task.dir === "tree"
              ? task.branch.replace(/\//g, "-")
              : workspace.name}
          </span>
          <Icon name="down" className="dd wb-t3-dd" />
        </span>
      </div>,
    );
  }

  if (show("editor")) {
    rows.push(
      <div
        key="editor"
        className="t3r wb-clickable"
        data-act="editor"
        onClick={() => void invokeOpenExternal(wb, task.id, "editor")}
      >
        <Icon name="edit" />
        <span className="t3l">在编辑器中打开</span>
        <span className="t3v">{editorName}</span>
      </div>,
    );
  }

  if (show("scripts")) {
    rows.push(
      <div key="scripts" className="t3r t3col">
        <Icon name="term" />
        <span className="t3l">项目脚本</span>
        <span className="t3chips">
          {SCRIPTS.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => wb.showTerminal(true, name)}
            >
              {name}
            </button>
          ))}
        </span>
      </div>,
    );
  }

  if (show("branch")) {
    rows.push(
      <div
        key="branch"
        className="t3r wb-clickable"
        data-act="branch"
        onClick={() => wb.showInspector("history")}
      >
        <Icon name="branch" />
        <span className="t3l">分支与 PR</span>
        <span className="t3v">
          <span className="mono">{task.branch}</span>
          {task.dir === "tree" && <span className="t3pr">→ main</span>}
        </span>
      </div>,
    );
  }

  if (show("git")) {
    rows.push(
      <div key="git" className="t3r t3col">
        <Icon name="commit" />
        <span className="t3l">Git 操作</span>
        <span className="t3chips">
          <button type="button" onClick={() => wb.showInspector("changes")}>
            提交
          </button>
          <button type="button" onClick={() => wb.showInspector("history")}>
            历史
          </button>
          <button
            type="button"
            onClick={() => wb.showInspector("checkpoints")}
          >
            转折点
          </button>
        </span>
      </div>,
    );
  }

  if (show("repo")) {
    rows.push(
      <div
        key="repo"
        className="t3r wb-clickable"
        data-act="repo"
        onClick={() => void invokeOpenExternal(wb, task.id, "folder")}
      >
        <Icon name="folder" />
        <span className="t3l">仓库</span>
        <span className="t3v">
          <span className="mono">{workspace.name}</span>
        </span>
      </div>,
    );
  }

  if (show("changes")) {
    rows.push(
      <div
        key="changes"
        className="t3r wb-clickable"
        data-act="changes"
        onClick={() => wb.showInspector("changes")}
      >
        <Icon name="file" />
        <span className="t3l">更改</span>
        <span className="t3v">
          {task.files.length > 0 ? (
            <>
              <span>{task.files.length} 个文件</span>
              <span className="mono">
                <span className="wb-add">+{totals.plus}</span>{" "}
                <span className="wb-del">−{totals.minus}</span>
              </span>
            </>
          ) : (
            <span className="mut">无</span>
          )}
        </span>
      </div>,
    );
  }

  if (show("server")) {
    rows.push(
      <div key="server" className="t3r">
        <Icon name="globe" />
        <span className="t3l">服务器</span>
        <span className="t3v">
          <span className="mut">未运行</span>
        </span>
      </div>,
    );
  }

  if (show("auto")) {
    rows.push(
      <div
        key="auto"
        className="t3r wb-clickable"
        data-go="auto"
        onClick={() => wb.navigate("auto")}
      >
        <Icon name="clock" />
        <span className="t3l">自动化</span>
        <span className="t3v">{enabledAutos} 个启用</span>
      </div>,
    );
  }

  if (show("rel")) {
    rows.push(
      <div key="rel" className="t3r">
        <Icon name="rel" />
        <span className="t3l">会话关系</span>
        <span className="t3v">
          <span className="mut">独立会话</span>
        </span>
      </div>,
    );
  }

  if (show("side")) {
    rows.push(
      <div key="side" className="t3r">
        <Icon name="comment" />
        <span className="t3l">侧聊</span>
        <span className="t3v">
          <span className="mut">无</span>
        </span>
      </div>,
    );
  }

  if (show("tasks")) {
    rows.push(
      <div key="tasks" className="t3r">
        <Icon name="review" />
        <span className="t3l">智能体任务</span>
        <span className="t3v">
          {task.state === "run" ? (
            <>
              <Meter active />
              <span className="mono">{fmtMmss(elapsed)}</span>
            </>
          ) : task.state === "ask" ? (
            <span className="wb-btn-warn">等待审批</span>
          ) : (
            <span>
              {task.turns.length} 轮 · {fmtDuration(task.elapsed)}
            </span>
          )}
        </span>
      </div>,
    );
  }

  if (show("limits")) {
    const limitRows = [
      { label: "5 小时", win: session },
      { label: "本周", win: weekly },
    ];
    rows.push(
      <div
        key="limits-head"
        className="t3r t3col wb-clickable"
        data-go="usage"
        onClick={() => wb.navigate("usage")}
      >
        <Icon name="gauge" />
        <span className="t3l">用量限制</span>
        <span className="t3v mut">
          {profile
            ? `${providerNames[profile.provider]} · ${profile.label}`
            : "未绑定账号"}
        </span>
      </div>,
      <div key="limits-bars" className="t3bars">
        {limitRows.map(({ label, win }) => {
          const pct = win?.remaining_pct ?? null;
          const level = limitLevelClass(pct);
          return (
            <div className="sq" key={label}>
              <span>{label}</span>
              <div className={`sqb ${level}`.trim()}>
                {pct !== null && <i style={{ width: `${pct}%` }} />}
                {win?.pace_pct !== null && win?.pace_pct !== undefined && (
                  <em style={{ left: `${win.pace_pct}%` }} />
                )}
              </div>
              <b className={level}>{pct === null ? "—" : `${pct}%`}</b>
            </div>
          );
        })}
      </div>,
    );
  }

  if (show("ctx")) {
    rows.push(
      <div key="ctx-head" className="t3r t3col">
        <Icon name="layers" />
        <span className="t3l">上下文窗口</span>
        <span className="t3v mono">估算 ~{Math.round(ctxPct * 2)}k / 200k</span>
      </div>,
      <div key="ctx-bar" className="t3bars">
        <div className="sq">
          <span />
          <div className="sqb">
            <i style={{ width: `${ctxPct}%` }} />
          </div>
          <b>{ctxPct}%</b>
        </div>
      </div>,
    );
  }

  if (show("load")) {
    rows.push(
      <div key="load" className="t3r">
        <Icon name="gauge" />
        <span className="t3l">机器负载</span>
        <span className="t3v mut">未采集</span>
      </div>,
    );
  }

  const dcardClass =
    visible === "auto"
      ? "dcard t3card"
      : visible === true || visible === "on"
        ? "dcard t3card on"
        : "dcard t3card off";

  return (
    <div
      className={dcardClass}
      id="dcard"
      onContextMenu={handleContextMenu}
    >
      <div className="t3h">
        <span>会话详情</span>
        <button
          type="button"
          className="ib"
          aria-label="选择显示的内容"
          data-tip="选择显示的内容"
          onClick={(e) => openConfigMenu(e.currentTarget)}
        >
          <Icon name="more" />
        </button>
      </div>
      {rows.length > 0 ? (
        rows
      ) : (
        <div className="blank">所有项目都已隐藏</div>
      )}
    </div>
  );
}

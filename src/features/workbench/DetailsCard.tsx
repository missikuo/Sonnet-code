import { MiddleEllipsis } from "../../components/ui";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Icon, Loader, stepAnimKind } from "../../components/visual";
import { durationMs } from "../../styles/tokens";
import {
  desktop,
  type DevServerInfo,
  type HostDiagnostics,
  type ProjectScriptInfo,
  type Task,
  type Workspace,
} from "../../ipc";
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
  onClose?: () => void;
}

const SCRIPTS: ProjectScript[] = ["dev", "test", "build"];

function handleRowKey(e: KeyboardEvent<HTMLDivElement>, run: () => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    run();
  }
}

export function DetailsCard({
  wb,
  task,
  workspace,
  visible,
  nowMs,
  onClose,
}: DetailsCardProps) {
  const hidden = new Set(wb.snapshot.preferences.hidden_details);
  const show = (key: string) => !hidden.has(key);
  const [detectedScripts, setDetectedScripts] = useState<ProjectScriptInfo[]>([]);
  const [devServers, setDevServers] = useState<DevServerInfo[]>([]);
  const [hostLoad, setHostLoad] = useState<HostDiagnostics | null>(null);
  const showServer = show("server");
  const showLoad = show("load");

  useEffect(() => {
    if (!isTauri()) {
      setDetectedScripts([]);
      setDevServers([]);
      return;
    }
    let alive = true;
    desktop.projectScripts(task.id).then(
      (items) => {
        if (alive) setDetectedScripts(items);
      },
      () => {
        if (alive) setDetectedScripts([]);
      },
    );
    if (showServer) {
      desktop.detectDevServers(task.id).then(
        (items) => {
          if (alive) setDevServers(items);
        },
        () => {
          if (alive) setDevServers([]);
        },
      );
    }
    return () => {
      alive = false;
    };
  }, [task.id, showServer]);

  useEffect(() => {
    if (!isTauri() || !showLoad) return;
    let alive = true;
    const poll = () => {
      if (document.hidden) return;
      desktop.hostDiagnostics().then(
        (diag) => {
          if (alive) setHostLoad(diag);
        },
        () => {
          if (alive) setHostLoad(null);
        },
      );
    };
    poll();
    const timer = window.setInterval(poll, durationMs.hostLoadRefresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [showLoad]);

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

  const configurableItems = DETAIL_ITEMS;

  const openConfigMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      { heading: true, label: "在会话详情中显示" },
      ...configurableItems.map((item) => ({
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

  const canSwitchDir = task.state === "draft" && task.turns.length === 0;

  const openDirMenu = (anchor: HTMLElement) => {
    const entries: MenuEntry[] = [
      { heading: true, label: "工作目录" },
      {
        label: "当前目录",
        hint: workspace.path,
        checked: task.dir === "current",
        disabled: !canSwitchDir,
        run: () =>
          wb.editTask(task.id, {
            kind: "options",
            profile_id: task.profile_id,
            model: task.model,
            effort: task.effort,
            mode: task.mode,
            dir: "current",
          }),
      },
      {
        label:
          task.dir === "tree" && !canSwitchDir
            ? `独立工作树 · ${task.branch}`
            : "独立工作树",
        hint: "隔离分支，适合并行任务",
        checked: task.dir === "tree",
        disabled: !canSwitchDir,
        run: () =>
          wb.editTask(task.id, {
            kind: "options",
            profile_id: task.profile_id,
            model: task.model,
            effort: task.effort,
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
    task.model,
  );
  const totals = diffTotals(task.files);
  const contextUsage = estimateContextPct(task);
  const enabledAutos = workspace.automations.filter((a) => a.enabled).length;
  const elapsed = getElapsedSeconds(task, nowMs);
  const lastTurn = task.turns[task.turns.length - 1];
  const editorName = wb.snapshot.preferences.editor || "VS Code";

  const card1: ReactNode[] = [];
  const card2: ReactNode[] = [];
  const card3: ReactNode[] = [];
  const card4: ReactNode[] = [];

  if (show("env")) {
    const run = () => void invokeOpenExternal(wb, task.id, "folder");
    card1.push(
      <div
        key="env"
        className="t3r wb-clickable"
        data-act="env"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="folder" />
        <span className="t3l">环境</span>
        <span className="t3v">本机 · Windows</span>
      </div>,
    );
  }

  if (show("editor")) {
    const run = () => void invokeOpenExternal(wb, task.id, "editor");
    card1.push(
      <div
        key="editor"
        className="t3r wb-clickable"
        data-act="editor"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="edit" />
        <span className="t3l">在编辑器中打开</span>
        <span className="t3v wb-t3-trunc">{editorName}</span>
      </div>,
    );
  }

  if (show("wt")) {
    const wtLabel =
      task.dir === "tree"
        ? task.branch || "独立工作树"
        : workspace.name;
    card1.push(
      <div
        key="wt"
        className="t3r wb-clickable"
        data-menu="wt"
        role="button"
        tabIndex={0}
        onClick={(e) => openDirMenu(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openDirMenu(e.currentTarget);
          }
        }}
      >
        <Icon name="layers" />
        <span className="t3l">{task.dir === "tree" ? "工作树" : "本地检出"}</span>
        <span className="t3v">
          <span className="mono wb-t3-trunc">{wtLabel}</span>
          {canSwitchDir && <Icon name="down" className="dd wb-t3-dd" />}
        </span>
      </div>,
    );
  }

  if (show("repo")) {
    const run = () => void invokeOpenExternal(wb, task.id, "folder");
    card1.push(
      <div
        key="repo"
        className="t3r wb-clickable"
        data-act="repo"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="folder" />
        <span className="t3l">仓库</span>
        <span className="t3v">
          <span className="mono wb-t3-trunc">{workspace.name}</span>
        </span>
      </div>,
    );
  }

  if (show("scripts")) {
    card1.push(
      <div key="scripts" className="t3r t3col">
        <Icon name="term" />
        <span className="t3l">项目脚本</span>
        <span className="t3chips">
          {detectedScripts.length > 0
            ? detectedScripts.slice(0, 6).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-tip={`${item.command} (${item.source})`}
                  onClick={() => wb.showTerminal(true, "dev", item.command)}
                >
                  {item.label}
                </button>
              ))
            : SCRIPTS.map((name) => (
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
    const run = () => wb.showInspector("prs");
    card2.push(
      <div
        key="branch"
        className="t3r wb-clickable"
        data-act="branch"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="branch" />
        <span className="t3l">分支与 PR</span>
        <span className="t3v">
          {task.branch ? (
            <MiddleEllipsis className="mono wb-t3-trunc" kind="branch" text={task.branch} />
          ) : (
            <span className="mono wb-t3-trunc">未创建</span>
          )}
          {task.dir === "tree" && task.branch && (
            <span className="t3pr wb-t3-pr">→ main</span>
          )}
        </span>
      </div>,
    );
  }

  if (show("changes")) {
    const run = () => wb.showInspector("changes");
    card2.push(
      <div
        key="changes"
        className="t3r wb-clickable"
        data-act="changes"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="file" />
        <span className="t3l">更改</span>
        <span className="t3v">
          {task.files.length > 0 ? (
            <>
              <span>{task.files.length} 个文件</span>
              <span className="mono wb-t3-pr">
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

  if (show("git")) {
    card2.push(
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

  if (show("auto")) {
    const run = () => wb.navigate("auto");
    card3.push(
      <div
        key="auto"
        className="t3r wb-clickable"
        data-go="auto"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="clock" />
        <span className="t3l">自动化</span>
        <span className="t3v">{enabledAutos} 个启用</span>
      </div>,
    );
  }

  if (showServer) {
    const primary = devServers[0] ?? null;
    const copyUrl = () => {
      if (!primary) return;
      void navigator.clipboard
        .writeText(primary.url)
        .then(() => wb.notify(`已复制开发地址 ${primary.url}`))
        .catch(() => {});
    };
    card3.push(
      <div
        key="server"
        className={primary ? "t3r wb-clickable" : "t3r"}
        role={primary ? "button" : undefined}
        tabIndex={primary ? 0 : undefined}
        data-tip={primary ? `点击复制 ${primary.url}` : "从终端输出自动识别本地开发服务器"}
        onClick={primary ? copyUrl : undefined}
        onKeyDown={primary ? (e) => handleRowKey(e, copyUrl) : undefined}
      >
        <Icon name="term" />
        <span className="t3l">服务器</span>
        <span className="t3v mono">
          {primary ? (
            devServers.length > 1 ? `:${primary.port} (+${devServers.length - 1})` : `:${primary.port}`
          ) : (
            <span className="mut">未检测</span>
          )}
        </span>
      </div>,
    );
  }

  if (showLoad) {
    card4.push(
      <div key="load" className="t3r">
        <Icon name="gauge" />
        <span className="t3l">机器负载</span>
        <span className="t3v mono">
          {hostLoad ? (
            `${hostLoad.memory_load_pct}% RAM · ${Math.round(hostLoad.process_working_set_bytes / (1024 * 1024))} MB`
          ) : (
            <span className="mut">未采集</span>
          )}
        </span>
      </div>,
    );
  }

  const parentTask = task.parent_id
    ? workspace.tasks.find((t) => t.id === task.parent_id) ?? null
    : null;
  const childTasks = workspace.tasks.filter((t) => t.parent_id === task.id);

  if (show("rel") && (parentTask || childTasks.length > 0)) {
    if (parentTask) {
      const run = () => wb.openTask(parentTask.id, "work");
      card3.push(
        <div
          key="parent"
          className="t3r wb-clickable"
          role="button"
          tabIndex={0}
          onClick={run}
          onKeyDown={(e) => handleRowKey(e, run)}
        >
          <Icon name="rel" />
          <span className="t3l">父会话</span>
          <span className="t3v wb-t3-trunc">{parentTask.title || "新会话"}</span>
        </div>,
      );
    } else {
      card3.push(
        <div key="rel" className="t3r">
          <Icon name="rel" />
          <span className="t3l">关联会话</span>
          <span className="t3v">{childTasks.length} 个</span>
        </div>,
      );
    }
  }

  if (show("side") && !task.parent_id && wb.createChildTask) {
    const sideCount = childTasks.filter((c) => c.kind === "side").length;
    const run = () => void wb.createChildTask?.(task.id, "side");
    card3.push(
      <div
        key="side"
        className="t3r wb-clickable"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="comment" />
        <span className="t3l">旁聊</span>
        <span className="t3v">{sideCount > 0 ? `${sideCount} 个 · 新建` : "新建"}</span>
      </div>,
    );
  }

  if (show("tasks")) {
    card3.push(
      <div key="tasks" className="t3r">
        <Icon name="review" />
        <span className="t3l">智能体任务</span>
        <span className="t3v">
          {task.state === "run" ? (
            <>
              <Loader kind={stepAnimKind(task.state, task.title, lastTurn)} size={14} />
              <span className="mono">{fmtMmss(elapsed)}</span>
            </>
          ) : task.state === "ask" ? (
            <>
              <Loader kind="waiting" size={14} />
              <span className="wb-btn-warn">等待审批</span>
            </>
          ) : task.state === "failed" ? (
            <>
              <Loader kind="failed" size={14} />
              <span className="wb-btn-bad">执行失败</span>
            </>
          ) : (
            <span>
              {task.turns.length} 轮 · {fmtDuration(task.elapsed)}
            </span>
          )}
        </span>
      </div>,
    );
  }

  if (show("ctx")) {
    card4.push(
      <div key="ctx-head" className="t3r t3col">
        <Icon name="layers" />
        <span className="t3l">上下文窗口</span>
        <span
          className="t3v mono"
          data-tip={
            contextUsage.used == null || contextUsage.window == null
              ? undefined
              : `${contextUsage.used.toLocaleString()} / ${contextUsage.window.toLocaleString()} Token`
          }
        >
          {contextUsage.used == null || contextUsage.window == null
            ? "未知"
            : `${contextUsage.estimated ? "约 " : ""}${compactTokens(contextUsage.used)} / ${compactTokens(contextUsage.window)}`}
        </span>
      </div>,
      <div key="ctx-bar" className="t3bars">
        <div className="sq">
          <span>已用</span>
          <div className="sqb">
            <i style={{ width: `${contextUsage.percent ?? 0}%` }} />
          </div>
          <b>{contextUsage.percent == null ? "—" : `${contextUsage.percent}%`}</b>
        </div>
      </div>,
    );
  }

  if (show("limits")) {
    const limitRows = [
      { label: "5 小时", win: session },
      { label: "本周", win: weekly },
    ];
    const run = () => wb.navigate("usage");
    card4.push(
      <div
        key="limits-head"
        className="t3r t3col wb-clickable"
        data-go="usage"
        role="button"
        tabIndex={0}
        onClick={run}
        onKeyDown={(e) => handleRowKey(e, run)}
      >
        <Icon name="gauge" />
        <span className="t3l">用量限制</span>
        <span className="t3v mut wb-t3-trunc">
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

  // 两张卡：「代码在哪、改了什么」和「运行情况与额度」，减少卡片堆叠。
  const groups = [
    { id: "workspace", rows: [...card1, ...card2] },
    { id: "activity", rows: [...card3, ...card4] },
  ].filter((group) => group.rows.length > 0);

  const headerBar = (
    <div className="t3h">
      <span>会话详情</span>
      <div className="wb-dcard-acts">
        <button
          type="button"
          className="ib"
          aria-label="选择显示的内容"
          data-tip="选择显示的内容"
          onClick={(e) => openConfigMenu(e.currentTarget)}
        >
          <Icon name="more" />
        </button>
        {onClose && (
          <button
            type="button"
            className="ib wb-dcard-close"
            aria-label="关闭会话详情"
            data-tip="关闭会话详情"
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
    </div>
  );

  const dstackClass =
    visible === "auto"
      ? "dstack"
      : visible === true || visible === "on"
        ? "dstack on"
        : "dstack off";

  return (
    <div
      className={dstackClass}
      id="dcard"
      onContextMenu={handleContextMenu}
    >
      {groups.length > 0 ? (
        groups.map((group, idx) => (
          <div className="t3card" key={group.id}>
            {idx === 0 && headerBar}
            {group.rows}
          </div>
        ))
      ) : (
        <div className="t3card">
          {headerBar}
          <div className="blank">所有项目都已隐藏</div>
        </div>
      )}
    </div>
  );
}

/** 卡片空间有限：46,820 → 46.8K，200,000 → 200K；完整数字放在悬停提示里。 */
function compactTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
  }
  return `${Number((n / 1_000_000).toFixed(1))}M`;
}

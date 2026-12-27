import { TButton, TInput } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MiddleEllipsis } from "../../components/ui";
import { Icon, Loader } from "../../components/visual";
import type { ApprovalMode, TaskDir, Workspace, WorkspaceConfig, WorkspaceConfigInput } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { profileModels } from "../../ipc/accounts";
import { live, providerNames, type ViewProps } from "../context";
import { APPROVAL_MODE_OPTIONS, EDITOR_OPTIONS, FULL_ACCESS_WARNING } from "./constants";
import { ChoiceButton, CommitInput, SetRow, type ChoiceOption } from "./rows";
import { ImportSessions } from "./ImportSessions";
import "./projects.css";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function emptyConfig(workspaceId: string): WorkspaceConfig {
  return {
    workspace_id: workspaceId,
    display_name: null,
    icon: null,
    default_profile_id: null,
    default_model: null,
    default_effort: null,
    default_mode: null,
    default_dir: null,
    default_base_branch: null,
    worktree_init_script: null,
    editor: null,
    git_identity_name: null,
    git_identity_email: null,
    allowed_mcp_servers: null,
    allowed_skills: null,
    extra_repos: [],
    env_keys: [],
    detected_base_branch: null,
  };
}

/** 当前配置 → 保存用的完整输入（后端按整份覆盖；环境变量只在显式增删时带上） */
function toInput(cfg: WorkspaceConfig): WorkspaceConfigInput {
  return {
    display_name: cfg.display_name,
    icon: cfg.icon,
    default_profile_id: cfg.default_profile_id,
    default_model: cfg.default_model,
    default_effort: cfg.default_effort,
    default_mode: cfg.default_mode,
    default_dir: cfg.default_dir,
    default_base_branch: cfg.default_base_branch,
    worktree_init_script: cfg.worktree_init_script,
    editor: cfg.editor,
    git_identity_name: cfg.git_identity_name,
    git_identity_email: cfg.git_identity_email,
    allowed_mcp_servers: cfg.allowed_mcp_servers,
    allowed_skills: cfg.allowed_skills,
    extra_repos: cfg.extra_repos,
    env_vars: null,
    remove_env_keys: [],
  };
}

/** 乐观更新：先把改动套到当前配置上，保存失败再退回 */
function applyInput(cfg: WorkspaceConfig, input: WorkspaceConfigInput): WorkspaceConfig {
  const blank = (v: string | null) => (v && v.trim() ? v.trim() : null);
  const keys = new Set(cfg.env_keys);
  for (const k of input.remove_env_keys) keys.delete(k);
  for (const k of Object.keys(input.env_vars ?? {})) keys.add(k);
  return {
    ...cfg,
    display_name: blank(input.display_name),
    default_profile_id: input.default_profile_id,
    default_model: blank(input.default_model),
    default_effort: blank(input.default_effort),
    default_mode: input.default_mode,
    default_dir: input.default_dir,
    default_base_branch: blank(input.default_base_branch),
    worktree_init_script: blank(input.worktree_init_script),
    editor: blank(input.editor),
    git_identity_name: blank(input.git_identity_name),
    git_identity_email: blank(input.git_identity_email),
    env_keys: Array.from(keys).sort(),
  };
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function ProjectsPage({
  props,
  globalDefaults,
  startInImport,
}: {
  props: ViewProps;
  /** 全局默认值（新会话默认独立工作树、默认编辑器）由设置页渲染，放在列表页单独一节 */
  globalDefaults: ReactNode;
  startInImport?: boolean;
}) {
  const workspaces = props.snapshot.workspaces;
  const [mode, setMode] = useState<"list" | "import">(startInImport ? "import" : "list");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [configs, setConfigs] = useState<Record<string, WorkspaceConfig>>({});
  const configsRef = useRef(configs);
  configsRef.current = configs;
  const [saving, setSaving] = useState(0);
  const queues = useRef(new Map<string, Promise<unknown>>());

  useEffect(() => {
    if (startInImport) setMode("import");
  }, [startInImport]);

  // 读取每个项目的配置（列表要显示默认分支）；浏览器预览没有后端，用空配置
  const wsKey = workspaces.map((w) => w.id).join(",");
  useEffect(() => {
    let alive = true;
    for (const ws of workspaces) {
      if (configsRef.current[ws.id]) continue;
      if (!isTauriRuntime()) {
        setConfigs((c) => ({ ...c, [ws.id]: emptyConfig(ws.id) }));
        continue;
      }
      desktop.workspaceConfig(ws.id).then(
        (cfg) => {
          if (alive) setConfigs((c) => ({ ...c, [ws.id]: cfg }));
        },
        () => {
          if (alive) setConfigs((c) => ({ ...c, [ws.id]: emptyConfig(ws.id) }));
        },
      );
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsKey]);

  // 被移除（或在别处消失）的项目详情页自动回到列表
  useEffect(() => {
    if (detailId && !workspaces.some((w) => w.id === detailId)) setDetailId(null);
  }, [detailId, workspaces]);

  /** 逐字段自动保存：同一项目的保存串行执行，后一次总是基于前一次的结果；失败时退回并报错 */
  const save = useCallback(
    (wsId: string, patch: Partial<WorkspaceConfigInput>, what: string) => {
      const run = async () => {
        const base = configsRef.current[wsId];
        if (!base) return;
        const input = { ...toInput(base), ...patch };
        const optimistic = applyInput(base, input);
        configsRef.current = { ...configsRef.current, [wsId]: optimistic };
        setConfigs(configsRef.current);
        setSaving((n) => n + 1);
        try {
          const saved = isTauriRuntime()
            ? await desktop.saveWorkspaceConfig(wsId, input)
            : optimistic;
          configsRef.current = { ...configsRef.current, [wsId]: saved };
          setConfigs(configsRef.current);
        } catch (error) {
          configsRef.current = { ...configsRef.current, [wsId]: base };
          setConfigs(configsRef.current);
          const msg = error instanceof Error ? error.message : String(error);
          props.reportError(new Error(`「${what}」未保存：${msg}`));
        } finally {
          setSaving((n) => n - 1);
        }
      };
      const prev = queues.current.get(wsId) ?? Promise.resolve();
      const next = prev.then(run, run);
      queues.current.set(wsId, next);
      return next;
    },
    [props],
  );

  const rename = async (ws: Workspace, name: string) => {
    try {
      await props.editWorkspace({ kind: "rename", name }, ws.id);
      props.notify(name.trim() ? `已重命名为「${name.trim()}」` : "已恢复为文件夹名");
    } catch (error) {
      props.reportError(error);
    }
  };

  const promptRename = async (ws: Workspace) => {
    const next = await props.prompt("重命名项目", ws.name, "保存");
    if (next !== null && next.trim() !== ws.name) await rename(ws, next);
  };

  const remove = async (ws: Workspace) => {
    const running = ws.tasks.filter(live).length;
    if (running > 0) {
      props.reportError(
        new Error(`「${ws.name}」还有 ${running} 个会话正在运行、待审批或排队，先停止它们再移除`),
      );
      return;
    }
    const ok = await props.confirm(
      `移除项目「${ws.name}」？`,
      `只是从 Sonnet 的项目列表里取消登记：不会删除文件夹 ${ws.path} 中的任何文件，也不会删除它的工作树和 ${ws.tasks.length} 个历史会话。以后再添加同一个文件夹，项目设置和历史会话会一起回来。`,
      "移除项目",
      true,
    );
    if (!ok) return;
    try {
      await props.removeWorkspace?.(ws.id);
      if (detailId === ws.id) setDetailId(null);
      props.notify(
        `已移除项目「${ws.name}」`,
        isTauriRuntime() && props.syncWorkspaces
          ? async () => {
              await desktop.openWorkspace(ws.path);
              await props.syncWorkspaces?.();
            }
          : undefined,
      );
    } catch (error) {
      props.reportError(error);
    }
  };

  const projectMenu = (anchor: HTMLElement, ws: Workspace) => {
    const running = ws.tasks.filter(live).length;
    props.menu(anchor, [
      ...(props.workspace?.id !== ws.id
        ? [{ label: "切换到此项目", icon: <Icon name="folder" size={14} />, run: () => props.switchWorkspace(ws.id) }]
        : []),
      { label: "项目设置", icon: <Icon name="gear" size={14} />, run: () => setDetailId(ws.id) },
      { label: "重命名…", icon: <Icon name="edit" size={14} />, run: () => void promptRename(ws) },
      { label: "", separator: true },
      {
        label: "移除项目…",
        icon: <Icon name="trash" size={14} />,
        danger: true,
        disabled: running > 0 || !props.removeWorkspace,
        hint: running > 0 ? `${running} 个会话运行中` : undefined,
        run: () => void remove(ws),
      },
    ]);
  };

  if (mode === "import") {
    return (
      <ImportSessions
        props={props}
        onBack={() => {
          setMode("list");
          if (startInImport) props.navigate("settings", "workspace");
        }}
      />
    );
  }

  const detail = detailId ? workspaces.find((w) => w.id === detailId) ?? null : null;
  if (detail) {
    return (
      <ProjectDetail
        key={detail.id}
        props={props}
        ws={detail}
        config={configs[detail.id] ?? null}
        saving={saving > 0}
        save={(patch, what) => void save(detail.id, patch, what)}
        onBack={() => setDetailId(null)}
        onRename={(name) => void rename(detail, name)}
        onRemove={() => void remove(detail)}
      />
    );
  }

  return (
    <>
      <div className="scard">
        <SetRow
          title="添加项目"
          description="选择本机已有的文件夹登记为项目，不会改动文件夹里的内容"
        >
          <TButton
            type="button"
            variant="secondary" size="compact"
            onClick={() => void props.pickWorkspace().catch(props.reportError)}
          >
            <Icon name="folder" size={13} />
            选择文件夹…
          </TButton>
        </SetRow>
        <SetRow
          title="导入其他智能体的会话"
          description="扫描本机 Codex / Pi 的历史对话，按项目分组后批量导入"
        >
          <TButton type="button" variant="secondary" size="compact" onClick={() => setMode("import")}>
            <Icon name="download" size={13} />
            导入…
          </TButton>
        </SetRow>
      </div>

      <div className="scard-label">你的项目 · {workspaces.length}</div>
      {workspaces.length === 0 ? (
        <div className="scard scard-pad txt-note">
          还没有项目。点上方「选择文件夹…」添加第一个。
        </div>
      ) : (
        <div className="scard">
          {workspaces.map((ws) => {
            const cfg = configs[ws.id];
            const branch = cfg?.default_base_branch ?? cfg?.detected_base_branch ?? null;
            const running = ws.tasks.filter(live).length;
            return (
              <div key={ws.id} className="scrow set-proj-row">
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  type="button"
                  className="set-proj-main"
                  aria-label={`${ws.name} 项目设置`}
                  onClick={() => setDetailId(ws.id)}
                >
                  <span className="set-proj-icon" aria-hidden="true">
                    <Icon name="folder" size={14} />
                  </span>
                  <span className="set-proj-text">
                    <span className="set-proj-name">
                      <b>{ws.name}</b>
                      {props.workspace?.id === ws.id && <span className="tag t-run">当前</span>}
                      {running > 0 && <span className="tag t-wait">{running} 个运行中</span>}
                    </span>
                    <span className="set-proj-meta">
                      <MiddleEllipsis className="mono" text={ws.path} />
                    </span>
                  </span>
                  <span className="set-proj-side">
                    {branch && (
                      <span className="set-proj-branch mono" data-tip={cfg?.default_base_branch ? "项目设置的基准分支" : "仓库默认分支"}>
                        <Icon name="branch" size={12} />
                        {branch}
                      </span>
                    )}
                    <span className="set-proj-count">{ws.tasks.length} 个会话</span>
                    <Icon name="chev" size={13} />
                  </span>
                </TButton>
                <TButton
                  type="button"
                  variant="ghost" size="icon-compact" className="set-proj-more"
                  aria-label={`${ws.name} 更多操作`}
                  aria-haspopup="menu"
                  onClick={(event) => projectMenu(event.currentTarget, ws)}
                >
                  <Icon name="more" size={14} />
                </TButton>
              </div>
            );
          })}
        </div>
      )}

      <div className="scard-label">所有项目的默认值</div>
      {globalDefaults}
      <p className="hint">
        单个项目可以在它的设置里覆盖这些默认值。优先级：全局默认 &lt; 项目设置 &lt; 会话设置 &lt; 本次发送的选择。
      </p>
    </>
  );
}

function ProjectDetail({
  props,
  ws,
  config,
  saving,
  save,
  onBack,
  onRename,
  onRemove,
}: {
  props: ViewProps;
  ws: Workspace;
  config: WorkspaceConfig | null;
  saving: boolean;
  save: (patch: Partial<WorkspaceConfigInput>, what: string) => void;
  onBack: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const prefs = props.snapshot.preferences;
  const profiles = props.snapshot.profiles;
  const running = ws.tasks.filter(live).length;
  const [envKey, setEnvKey] = useState("");
  const [envValue, setEnvValue] = useState("");

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === config?.default_profile_id) ?? null,
    [profiles, config?.default_profile_id],
  );
  const accountOptions: ChoiceOption<string>[] = profiles.map((p) => ({
    value: p.id,
    label: `${providerNames[p.provider]} · ${p.label}`,
  }));
  const modelOptions: ChoiceOption<string>[] = useMemo(() => {
    const scope = selectedProfile ? [selectedProfile] : profiles;
    const out: ChoiceOption<string>[] = [];
    for (const p of scope) {
      const models = profileModels(p);
      if (models.length === 0) continue;
      if (!selectedProfile) out.push({ value: `#${p.id}`, label: `${providerNames[p.provider]} · ${p.label}`, heading: true });
      for (const m of models) out.push({ value: m.id, label: m.label });
    }
    return out;
  }, [profiles, selectedProfile]);
  const modeLabel = (m: ApprovalMode) => APPROVAL_MODE_OPTIONS.find((o) => o.value === m)?.label ?? m;
  const dirOptions: ChoiceOption<TaskDir>[] = [
    { value: "tree", label: "独立工作树" },
    { value: "current", label: "当前目录" },
  ];
  const globalDir = prefs.worktree ? "独立工作树" : "当前目录";
  const globalEditor = prefs.editor || "VS Code";
  const detectedBranch = config?.detected_base_branch ?? null;

  if (!config) {
    return (
      <>
        <DetailHead ws={ws} onBack={onBack} saving={false} />
        <div className="scard scard-pad">
          <div className="wb-code-note">
            <Loader kind="reading" size={13} />
            <span>正在读取项目设置…</span>
          </div>
        </div>
      </>
    );
  }

  const addEnv = () => {
    const key = envKey.trim();
    if (!key) return;
    save({ env_vars: { [key]: envValue } }, `环境变量 ${key}`);
    setEnvKey("");
    setEnvValue("");
  };

  return (
    <>
      <DetailHead ws={ws} onBack={onBack} saving={saving} />

      <div className="scard">
        <SetRow title="名称" description={`留空则使用文件夹名「${folderName(ws.path)}」`}>
          <CommitInput label="项目名称" value={ws.name} placeholder={folderName(ws.path)} onCommit={onRename} />
        </SetRow>
        <SetRow title="位置" description="项目所在的文件夹；要换位置，请移除后重新添加">
          <MiddleEllipsis className="mono set-proj-path" text={ws.path} />
        </SetRow>
      </div>

      <div className="scard-label">新会话默认值</div>
      <p className="set-section-note">
        没改过的项显示「跟随全局」，改动立即保存；点标题旁的 <Icon name="undo" size={11} /> 恢复跟随全局。
      </p>
      <div className="scard">
        <SetRow
          title="账号"
          description="在这个项目里新建会话时默认使用的账号"
          overridden={config.default_profile_id !== null}
          onReset={() => save({ default_profile_id: null, default_model: null }, "账号")}
        >
          <ChoiceButton
            props={props}
            label="账号"
            value={config.default_profile_id}
            options={accountOptions}
            inheritLabel="上次使用的账号"
            onChange={(next) => {
              const nextProfile = profiles.find((p) => p.id === next);
              const keepModel =
                nextProfile && config.default_model
                  ? profileModels(nextProfile).some((m) => m.id === config.default_model)
                  : false;
              save({ default_profile_id: next, default_model: keepModel ? config.default_model : null }, "账号");
            }}
          />
        </SetRow>
        <SetRow
          title="模型"
          description={
            modelOptions.length === 0
              ? "还没有读到可选模型：先登录账号，或在「智能体提供方」里给账号加自定义模型"
              : selectedProfile
                ? "可选模型来自上面的账号"
                : "未指定账号时，按模型匹配可用的账号"
          }
          overridden={config.default_model !== null}
          onReset={() => save({ default_model: null }, "模型")}
        >
          <ChoiceButton
            props={props}
            label="模型"
            value={config.default_model}
            options={modelOptions}
            inheritLabel="账号默认"
            disabled={modelOptions.length === 0}
            onChange={(next) => save({ default_model: next }, "模型")}
          />
        </SetRow>
        <SetRow
          title="推理力度"
          description="模型不支持所选档位时按模型默认"
          overridden={config.default_effort !== null}
          onReset={() => save({ default_effort: null }, "推理力度")}
        >
          <ChoiceButton
            props={props}
            label="推理力度"
            value={config.default_effort}
            options={EFFORT_LEVELS.map((lvl) => ({ value: lvl, label: lvl }))}
            inheritLabel="模型默认"
            onChange={(next) => save({ default_effort: next }, "推理力度")}
          />
        </SetRow>
        <SetRow
          title="审批模式"
          description={
            config.default_mode === "FullAccess" ? (
              <span className="mode-warn" role="note">{FULL_ACCESS_WARNING}</span>
            ) : (
              "执行命令与写入文件前的默认策略"
            )
          }
          overridden={config.default_mode !== null}
          onReset={() => save({ default_mode: null }, "审批模式")}
        >
          <ChoiceButton<ApprovalMode>
            props={props}
            label="审批模式"
            value={config.default_mode}
            options={APPROVAL_MODE_OPTIONS}
            inheritLabel={modeLabel(prefs.default_mode)}
            onChange={(next) => save({ default_mode: next }, "审批模式")}
          />
        </SetRow>
        <SetRow
          title="工作目录"
          description="新会话在独立工作树里改动，还是直接改当前目录"
          overridden={config.default_dir !== null}
          onReset={() => save({ default_dir: null }, "工作目录")}
        >
          <ChoiceButton<TaskDir>
            props={props}
            label="工作目录"
            value={config.default_dir}
            options={dirOptions}
            inheritLabel={globalDir}
            onChange={(next) => save({ default_dir: next }, "工作目录")}
          />
        </SetRow>
      </div>

      <div className="scard-label">Git 与工作树</div>
      <div className="scard">
        <SetRow
          title="基准分支"
          description={detectedBranch ? `新工作树从这个分支切出；留空使用仓库默认（${detectedBranch}）` : "新工作树从这个分支切出；留空使用仓库默认分支"}
          overridden={config.default_base_branch !== null}
          onReset={() => save({ default_base_branch: null }, "基准分支")}
        >
          <CommitInput
            label="基准分支"
            mono
            value={config.default_base_branch ?? ""}
            placeholder={detectedBranch ? `仓库默认 · ${detectedBranch}` : "仓库默认"}
            onCommit={(next) => save({ default_base_branch: next.trim() || null }, "基准分支")}
          />
        </SetRow>
        <SetRow
          title="Git 用户名"
          description="仅在本项目的提交中使用；留空沿用 Git 全局配置"
          overridden={config.git_identity_name !== null}
          onReset={() => save({ git_identity_name: null }, "Git 用户名")}
        >
          <CommitInput
            label="Git 用户名"
            value={config.git_identity_name ?? ""}
            placeholder="沿用 Git 全局配置"
            onCommit={(next) => save({ git_identity_name: next.trim() || null }, "Git 用户名")}
          />
        </SetRow>
        <SetRow
          title="Git 邮箱"
          description="仅在本项目的提交中使用；留空沿用 Git 全局配置"
          overridden={config.git_identity_email !== null}
          onReset={() => save({ git_identity_email: null }, "Git 邮箱")}
        >
          <CommitInput
            label="Git 邮箱"
            value={config.git_identity_email ?? ""}
            placeholder="沿用 Git 全局配置"
            onCommit={(next) => save({ git_identity_email: next.trim() || null }, "Git 邮箱")}
          />
        </SetRow>
        <SetRow
          stack
          title="工作树初始化脚本"
          description="每次新建工作树后在其中运行，例如安装依赖；Ctrl + Enter 或移开焦点即保存"
          overridden={config.worktree_init_script !== null}
          onReset={() => save({ worktree_init_script: null }, "工作树初始化脚本")}
        >
          <CommitInput
            label="工作树初始化脚本"
            multiline
            mono
            value={config.worktree_init_script ?? ""}
            placeholder="例如 pnpm install --frozen-lockfile"
            onCommit={(next) => save({ worktree_init_script: next.trim() || null }, "工作树初始化脚本")}
          />
        </SetRow>
      </div>

      <div className="scard-label">编辑器与环境</div>
      <div className="scard">
        <SetRow
          title="编辑器"
          description="「在编辑器中打开」使用的外部程序"
          overridden={config.editor !== null}
          onReset={() => save({ editor: null }, "编辑器")}
        >
          <ChoiceButton
            props={props}
            label="编辑器"
            value={config.editor}
            options={EDITOR_OPTIONS.map((ed) => ({ value: ed, label: ed }))}
            inheritLabel={globalEditor}
            onChange={(next) => save({ editor: next }, "编辑器")}
          />
        </SetRow>
        <SetRow
          stack
          title="环境变量"
          description="注入这个项目的会话与终端。只显示变量名，值保存后不会再显示"
        >
          {config.env_keys.length > 0 && (
            <div className="set-tags flat">
              {config.env_keys.map((key) => (
                <span key={key} className="set-tag mono">
                  <span>{key}</span>
                  <TButton variant="ghost" size="compact"
                    type="button"
                    aria-label={`删除环境变量 ${key}`}
                    onClick={() => save({ remove_env_keys: [key] }, `删除环境变量 ${key}`)}
                  >
                    <Icon name="x" size={10} />
                  </TButton>
                </span>
              ))}
            </div>
          )}
          <form
            className="set-env-add"
            onSubmit={(event) => {
              event.preventDefault();
              addEnv();
            }}
          >
            <TInput
              className="sm mono"
              aria-label="变量名"
              placeholder="变量名，例如 OPENAI_BASE_URL"
              spellCheck={false}
              value={envKey}
              onChange={(event) => setEnvKey(event.target.value)}
            />
            <TInput
              className="sm"
              type="password"
              aria-label="变量值"
              placeholder="值"
              value={envValue}
              onChange={(event) => setEnvValue(event.target.value)}
            />
            <TButton type="submit" variant="secondary" size="compact" disabled={!envKey.trim()}>
              <Icon name="plus" size={12} />
              添加
            </TButton>
          </form>
        </SetRow>
      </div>

      <div className="scard-label">移除</div>
      <div className="scard">
        <SetRow
          title="移除项目"
          description={
            running > 0
              ? `还有 ${running} 个会话正在运行、待审批或排队，先停止它们才能移除`
              : "只取消登记，不删除文件夹、工作树或历史会话；再次添加同一文件夹即可恢复"
          }
        >
          <TButton
            type="button"
            variant="destructive" size="compact"
            disabled={running > 0 || !props.removeWorkspace}
            onClick={onRemove}
          >
            移除项目…
          </TButton>
        </SetRow>
      </div>
    </>
  );
}

function DetailHead({ ws, onBack, saving }: { ws: Workspace; onBack: () => void; saving: boolean }) {
  return (
    <div className="set-crumb">
      <TButton type="button" variant="ghost" size="compact" className="set-crumb-back" onClick={onBack}>
        <Icon name="chev" size={12} className="flip" />
        项目
      </TButton>
      <span className="set-crumb-sep" aria-hidden="true">/</span>
      <b>{ws.name}</b>
      <span className="sp" />
      <span className="set-crumb-status" role="status">
        {saving ? "保存中…" : "改动自动保存"}
      </span>
    </div>
  );
}

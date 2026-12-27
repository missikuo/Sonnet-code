import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useEffect, useMemo, useState } from "react";
import { Checkbox, MiddleEllipsis, Segmented } from "../../components/ui";
import { Icon, Loader, ProviderLogo } from "../../components/visual";
import type { ExternalSessionDetail, ExternalSessionSummary, Provider, ProviderProfile, Workspace } from "../../ipc";
import { desktop } from "../../ipc/desktop";
import { profileModels } from "../../ipc/accounts";
import { providerNames, type ViewProps } from "../context";
import { ChoiceButton, SetRow, type ChoiceOption } from "./rows";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** 扫描上限：足够覆盖常见的本机历史，又不至于一次读太多文件 */
const SCAN_LIMIT = 200;
const NEW_PROJECT = "__new__";

/** Windows 路径比较：不分大小写、统一分隔符、去掉末尾分隔符 */
const normPath = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** 会话目录所属的项目：完全相同优先，否则取最深的上级目录 */
function matchWorkspace(cwd: string | null, workspaces: Workspace[]): Workspace | null {
  if (!cwd) return null;
  const target = normPath(cwd);
  let best: Workspace | null = null;
  for (const ws of workspaces) {
    const root = normPath(ws.path);
    if (target === root || target.startsWith(root + "\\")) {
      if (!best || root.length > normPath(best.path).length) best = ws;
    }
  }
  return best;
}

function formatTime(iso: string | null): string {
  if (!iso) return "时间未知";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

interface Group {
  key: string;
  cwd: string | null;
  items: ExternalSessionSummary[];
  matched: Workspace | null;
}

type Result = { ok: number; failed: Array<{ title: string; reason: string }> };

export function ImportSessions({ props, onBack }: { props: ViewProps; onBack: () => void }) {
  const workspaces = props.snapshot.workspaces;
  const profiles = props.snapshot.profiles;
  const [sessions, setSessions] = useState<ExternalSessionSummary[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [source, setSource] = useState<"all" | Provider>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targets, setTargets] = useState<Record<string, string | null>>({});
  const [accounts, setAccounts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ id: string; detail: ExternalSessionDetail | null } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const scan = async () => {
    if (!isTauriRuntime()) return;
    setScanning(true);
    setScanError(null);
    setResult(null);
    setPreview(null);
    try {
      const items = await desktop.scanExternalSessions(undefined, SCAN_LIMIT);
      setSessions(items);
      setSelected(new Set());
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
    } finally {
      setScanning(false);
    }
  };

  // 进入导入页就扫描一次（只读，不改原文件）
  useEffect(() => {
    void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 每条会话用哪个账号：会话自带的账号优先，否则同提供方的第一个；没有同提供方账号时为空 */
  const accountFor = (item: ExternalSessionSummary): ProviderProfile | null => {
    const chosen = accounts[item.source_id] ?? item.profile_id;
    const own = profiles.find((p) => p.id === chosen && p.provider === item.provider);
    return own ?? profiles.find((p) => p.provider === item.provider) ?? null;
  };

  const visible = useMemo(
    () => (sessions ?? []).filter((s) => source === "all" || s.provider === source),
    [sessions, source],
  );

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    // 落在已有项目里（含子目录）的会话归到该项目；其余按会话目录分组
    for (const item of visible) {
      const matched = matchWorkspace(item.cwd, workspaces);
      const key = matched ? `ws:${matched.id}` : item.cwd ? normPath(item.cwd) : "";
      let group = map.get(key);
      if (!group) {
        group = { key, cwd: matched ? matched.path : item.cwd, items: [], matched };
        map.set(key, group);
      }
      group.items.push(item);
    }
    // 已有项目的分组在前，未知目录放最后
    return Array.from(map.values()).sort((a, b) => {
      if (!a.cwd !== !b.cwd) return a.cwd ? -1 : 1;
      if (!a.matched !== !b.matched) return a.matched ? -1 : 1;
      return (a.cwd ?? "").localeCompare(b.cwd ?? "");
    });
  }, [visible, workspaces]);

  const targetOf = (group: Group): string | null =>
    group.key in targets ? targets[group.key] : group.matched?.id ?? null;

  const importable = (item: ExternalSessionSummary) => !item.already_imported && accountFor(item) !== null;
  const selectable = visible.filter(importable);
  const picked = selectable.filter((item) => selected.has(item.source_id));
  const missingTarget = groups.filter(
    (g) => targetOf(g) === null && g.items.some((i) => selected.has(i.source_id) && importable(i)),
  );

  const toggle = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const openPreview = async (item: ExternalSessionSummary) => {
    if (preview?.id === item.source_id) {
      setPreview(null);
      return;
    }
    setPreview({ id: item.source_id, detail: null });
    try {
      const detail = await desktop.previewExternalSession(item.path);
      setPreview((p) => (p?.id === item.source_id ? { id: item.source_id, detail } : p));
    } catch (error) {
      setPreview(null);
      props.reportError(error);
    }
  };

  const runImport = async () => {
    if (missingTarget.length > 0 || picked.length === 0) return;
    const failed: Result["failed"] = [];
    let ok = 0;
    setResult(null);
    setProgress({ done: 0, total: picked.length });
    const imported = new Set<string>();
    for (const group of groups) {
      const items = group.items.filter((i) => picked.includes(i));
      if (items.length === 0) continue;
      let wsId = targetOf(group);
      if (wsId === NEW_PROJECT && group.cwd) {
        try {
          wsId = (await desktop.openWorkspace(group.cwd)).id;
        } catch (error) {
          const reason = `无法把 ${group.cwd} 添加为项目：${error instanceof Error ? error.message : String(error)}`;
          for (const item of items) failed.push({ title: item.title, reason });
          setProgress((p) => (p ? { ...p, done: p.done + items.length } : p));
          continue;
        }
      }
      for (const item of items) {
        const profile = accountFor(item);
        const model = item.model ?? (profile ? profileModels(profile)[0]?.id ?? profile.models[0] : undefined);
        try {
          if (!wsId || !profile) throw new Error("缺少目标项目或账号");
          if (!model) throw new Error(`无法确定模型：会话没有记录模型，账号「${profile.label}」也没有可用模型`);
          await desktop.importExternalSession(wsId, item.path, profile.id, model);
          imported.add(item.source_id);
          ok += 1;
        } catch (error) {
          failed.push({ title: item.title, reason: error instanceof Error ? error.message : String(error) });
        }
        setProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
      }
    }
    setSessions((prev) =>
      prev ? prev.map((s) => (imported.has(s.source_id) ? { ...s, already_imported: true } : s)) : prev,
    );
    setSelected(new Set());
    setProgress(null);
    setResult({ ok, failed });
    await props.syncWorkspaces?.().catch(props.reportError);
    if (ok > 0) props.notify(`已导入 ${ok} 个会话${failed.length ? `，${failed.length} 个失败` : ""}`);
  };

  const providerCount = (p: Provider) => (sessions ?? []).filter((s) => s.provider === p).length;
  const showAntigravityNote =
    profiles.some((p) => p.provider === "antigravity") || props.snapshot.detected.includes("antigravity");
  const missingProviders = Array.from(
    new Set(visible.filter((s) => !s.already_imported && !profiles.some((p) => p.provider === s.provider)).map((s) => s.provider)),
  );

  return (
    <>
      <div className="set-crumb">
        <TButton type="button" variant="ghost" size="compact" className="set-crumb-back" onClick={onBack}>
          <Icon name="chev" size={12} className="flip" />
          项目
        </TButton>
        <span className="set-crumb-sep" aria-hidden="true">/</span>
        <b>导入会话</b>
      </div>

      <div className="scard">
        <SetRow
          title="扫描本机"
          description={
            isTauriRuntime()
              ? "读取本机 Codex 与 Pi 的会话记录，只读，不会修改原文件；已导入过的会话会标出来，不会重复计入用量"
              : "扫描与导入需要在桌面端运行"
          }
        >
          {isTauriRuntime() && (
            <TButton type="button" variant="secondary" size="compact" disabled={scanning || progress !== null} onClick={() => void scan()}>
              {scanning ? <Loader kind="searching" size={12} /> : <Icon name="retry" size={12} />}
              {scanning ? "扫描中…" : sessions ? "重新扫描" : "扫描"}
            </TButton>
          )}
        </SetRow>
        {showAntigravityNote && (
          <div className="set-imp-note">Antigravity 的会话库是二进制格式，暂不支持导入。</div>
        )}
      </div>

      {scanError && <div className="set-field-err flush" role="alert">{scanError}</div>}

      {sessions && sessions.length === 0 && !scanning && (
        <div className="scard scard-pad txt-note">没有在本机找到 Codex 或 Pi 的历史会话。</div>
      )}

      {sessions && sessions.length > 0 && (
        <>
          <div className="scard set-imp-bar">
            <Checkbox
              checked={selectable.length > 0 && picked.length === selectable.length}
              disabled={selectable.length === 0 || progress !== null}
              onToggle={() =>
                toggle(
                  selectable.map((i) => i.source_id),
                  picked.length !== selectable.length,
                )
              }
            >
              全选（{selectable.length} 个可导入）
            </Checkbox>
            <Segmented label="按来源筛选">
              {(["all", "codex", "pi"] as const).map((value) => (
                <TButton variant="ghost" size="compact" data-layout="sonnet"
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={source === value}
                  className={source === value ? "on" : ""}
                  onClick={() => setSource(value)}
                >
                  {value === "all" ? `全部 ${sessions.length}` : `${providerNames[value]} ${providerCount(value)}`}
                </TButton>
              ))}
            </Segmented>
            <span className="sp" />
            <TButton
              type="button"
              variant="primary" size="compact"
              disabled={picked.length === 0 || missingTarget.length > 0 || progress !== null}
              onClick={() => void runImport()}
            >
              {progress ? <Loader kind="coding" size={12} /> : <Icon name="download" size={12} />}
              {progress ? `导入中 ${progress.done}/${progress.total}` : `导入所选 · ${picked.length}`}
            </TButton>
          </div>
          {missingTarget.length > 0 && (
            <div className="set-field-err flush" role="alert">
              还有 {missingTarget.length} 组会话没选导入到哪个项目。
            </div>
          )}
          {missingProviders.length > 0 && (
            <div className="set-imp-warn" role="note">
              <span>
                还没有配置 {missingProviders.map((p) => providerNames[p]).join(" / ")} 账号，这些会话暂时无法导入。
              </span>
              <TButton type="button" variant="ghost" size="compact" onClick={() => props.navigate("settings", "accounts")}>
                去添加账号
              </TButton>
            </div>
          )}
          {result && result.failed.length > 0 && (
            <div className="scard scard-pad set-imp-result" role="alert">
              <b>{result.failed.length} 个会话没有导入：</b>
              <ul>
                {result.failed.map((f, i) => (
                  <li key={i}>
                    <span>{f.title}</span> — {f.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {groups.map((group) => {
            const ids = group.items.filter(importable).map((i) => i.source_id);
            const allOn = ids.length > 0 && ids.every((id) => selected.has(id));
            const target = targetOf(group);
            const targetOptions: ChoiceOption<string>[] = [
              ...workspaces.map((ws) => ({
                value: ws.id,
                label: ws.name,
                hint: group.matched?.id === ws.id ? "路径匹配" : undefined,
              })),
              ...(group.cwd && !group.matched
                ? [{ value: NEW_PROJECT, label: `添加为新项目「${folderName(group.cwd)}」` }]
                : []),
            ];
            return (
              <div key={group.key || "unknown"} className="scard set-imp-group">
                <div className="scrow set-imp-head">
                  <Checkbox
                    checked={allOn}
                    disabled={ids.length === 0 || progress !== null}
                    onToggle={() => toggle(ids, !allOn)}
                  >
                    <span className="set-imp-folder">
                      <b>{group.matched ? group.matched.name : group.cwd ? folderName(group.cwd) : "目录未知"}</b>
                      <small>{group.items.length} 个会话</small>
                    </span>
                  </Checkbox>
                  {group.cwd && <MiddleEllipsis className="mono set-imp-path" text={group.cwd} />}
                  <span className="sp" />
                  <span className="set-imp-to">导入到</span>
                  <ChoiceButton
                    props={props}
                    label="导入到"
                    value={target}
                    options={targetOptions}
                    placeholder="选择项目…"
                    onChange={(next) => setTargets((t) => ({ ...t, [group.key]: next }))}
                  />
                  {target === null && <span className="tag t-wait">请选择</span>}
                </div>
                {group.items.map((item) => {
                  const profile = accountFor(item);
                  const sameProvider = profiles.filter((p) => p.provider === item.provider);
                  const fromSession = profile && profile.id === item.profile_id;
                  return (
                    <div key={item.source_id} className={`set-imp-item${item.already_imported ? " done" : ""}`}>
                      <div className="set-imp-row">
                        <Checkbox
                          checked={selected.has(item.source_id)}
                          disabled={!importable(item) || progress !== null}
                          onToggle={() => toggle([item.source_id], !selected.has(item.source_id))}
                        >
                          <span className="set-imp-title">
                            <ProviderLogo provider={item.provider} size={14} />
                            <b>{item.title}</b>
                            {item.already_imported && <span className="tag t-done">已导入</span>}
                          </span>
                        </Checkbox>
                        <span className="set-imp-meta">
                          {formatTime(item.updated_at)} · {item.message_count} 条
                          {item.model && <span className="mono"> · {item.model}</span>}
                        </span>
                        <span className="sp" />
                        {profile && sameProvider.length < 2 ? (
                          <span className="set-imp-acct" data-tip={fromSession ? "会话记录所在的账号" : "没有找到会话原来的账号，按同提供方的账号导入"}>
                            <span className="set-imp-acct-l">账号</span>
                            <span className="set-imp-acct-v">
                              {providerNames[profile.provider]} · {profile.label}
                            </span>
                          </span>
                        ) : profile ? (
                          <span className="set-imp-acct" data-tip={fromSession ? "会话记录所在的账号" : "没有找到会话原来的账号，按同提供方的账号导入"}>
                            <span className="set-imp-acct-l">账号</span>
                            <ChoiceButton
                              props={props}
                              label={`「${item.title}」导入后使用的账号`}
                              value={profile.id}
                              disabled={item.already_imported}
                              options={sameProvider.map((p) => ({
                                value: p.id,
                                label: `${providerNames[p.provider]} · ${p.label}`,
                                hint: p.id === item.profile_id ? "会话所在账号" : undefined,
                              }))}
                              onChange={(next) => next && setAccounts((a) => ({ ...a, [item.source_id]: next }))}
                            />
                          </span>
                        ) : (
                          <span className="tag t-wait">未配置 {providerNames[item.provider]} 账号</span>
                        )}
                        <TButton
                          type="button"
                          variant="ghost" size="compact"
                          aria-expanded={preview?.id === item.source_id}
                          onClick={() => void openPreview(item)}
                        >
                          {preview?.id === item.source_id ? "收起" : "预览"}
                        </TButton>
                      </div>
                      {preview?.id === item.source_id && (
                        <div className="set-imp-preview">
                          {!preview.detail ? (
                            <div className="wb-code-note">
                              <Loader kind="reading" size={12} />
                              <span>正在读取…</span>
                            </div>
                          ) : (
                            preview.detail.messages.slice(-8).map((m, idx) => (
                              <div className="set-imp-msg" key={idx}>
                                <span className="tag t-queue">{m.role === "user" ? "用户" : "助手"}</span>
                                <span>{m.text.slice(0, 320)}</span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

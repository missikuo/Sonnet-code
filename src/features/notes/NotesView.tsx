import { FluidList } from "../../components/tahoeui/sonnet/FluidList";
import { TButton, TInput, TTextarea } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TabList, Segmented, hasOpenOverlay } from "../../components/ui";
import { Icon, Loader } from "../../components/visual";
import type { Note } from "../../ipc";
import type { ViewProps } from "../context";
import { EmptyArt } from "../../components/illustrations/Illustrations";
import { MarkdownView } from "./MarkdownView";
import "../../styles/pages.css";
import "./notes.css";

type EditState =
  | { mode: "none" }
  | { mode: "new"; title: string; body: string }
  | { mode: "edit"; id: string; title: string; body: string };

type EditorTab = "write" | "split" | "preview";


function isEditDirty(
  current: EditState,
  initial: { title: string; body: string } | null,
): boolean {
  if (current.mode === "none" || !initial) return false;
  return current.title !== initial.title || current.body !== initial.body;
}

function formatEditedAt(value: string): string {
  if (!value) return "刚刚";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  const diff = Date.now() - parsed;
  if (diff >= 0 && diff < 60_000) return "刚刚";
  return new Date(parsed).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const RECENT_MS = 7 * 86_400_000;

export function NotesView(props: ViewProps) {
  const { workspace, task } = props;
  const notes = workspace?.notes ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [recentOnly, setRecentOnly] = useState(false);
  const [edit, setEdit] = useState<EditState>({ mode: "none" });
  const [editorTab, setEditorTab] = useState<EditorTab>("write");
  const [saving, setSaving] = useState(false);
  const initialDraftRef = useRef<{ title: string; body: string } | null>(null);
  const prevWorkspaceIdRef = useRef<string | undefined>(workspace?.id);
  const titleRef = useRef<HTMLInputElement>(null);

  const recentCutoff = Date.now() - RECENT_MS;
  const isRecent = (note: Note) => {
    const at = Date.parse(note.edited_at);
    return !Number.isNaN(at) && at >= recentCutoff;
  };
  const recentCount = notes.filter(isRecent).length;

  const filteredNotes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const cutoff = Date.now() - RECENT_MS;
    return notes.filter((note) => {
      if (recentOnly) {
        const at = Date.parse(note.edited_at);
        if (Number.isNaN(at) || at < cutoff) return false;
      }
      if (!needle) return true;
      return (
        note.title.toLowerCase().includes(needle) ||
        note.body_md.toLowerCase().includes(needle)
      );
    });
  }, [notes, query, recentOnly]);

  const activeNote: Note | null =
    filteredNotes.find((note) => note.id === selectedId) ??
    notes.find((note) => note.id === selectedId) ??
    filteredNotes[0] ??
    null;

  const isDirty = isEditDirty(edit, initialDraftRef.current);

  useEffect(() => {
    if (prevWorkspaceIdRef.current !== workspace?.id) {
      if (isEditDirty(edit, initialDraftRef.current)) {
        props.notify("切换工作区时已放弃未保存的笔记更改");
      }
      prevWorkspaceIdRef.current = workspace?.id;
      setEdit({ mode: "none" });
      setSelectedId(null);
      setQuery("");
      initialDraftRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.id]);

  useEffect(() => {
    if (edit.mode !== "none") {
      titleRef.current?.focus();
    }
  }, [edit.mode]);

  const confirmDiscardIfDirty = useCallback(async (): Promise<boolean> => {
    if (!isEditDirty(edit, initialDraftRef.current)) return true;
    return props.confirm(
      "放弃未保存更改",
      "当前笔记有未保存的编辑，确定放弃吗？",
      "放弃更改",
      true,
    );
  }, [edit, props]);

  const startNew = async () => {
    if (!(await confirmDiscardIfDirty())) return;
    initialDraftRef.current = { title: "", body: "" };
    setEditorTab("write");
    setEdit({ mode: "new", title: "", body: "" });
  };

  const startEdit = (note: Note) => {
    setSelectedId(note.id);
    initialDraftRef.current = { title: note.title, body: note.body_md };
    setEditorTab("write");
    setEdit({ mode: "edit", id: note.id, title: note.title, body: note.body_md });
  };

  const selectNote = async (id: string) => {
    if (edit.mode !== "none" && !(await confirmDiscardIfDirty())) return;
    setSelectedId(id);
    setEdit({ mode: "none" });
    initialDraftRef.current = null;
  };

  const cancelEdit = useCallback(async () => {
    if (!(await confirmDiscardIfDirty())) return;
    setEdit({ mode: "none" });
    initialDraftRef.current = null;
  }, [confirmDiscardIfDirty]);

  const saveEdit = useCallback(async () => {
    if (!workspace || edit.mode === "none" || saving) return;
    const title = edit.title.trim() || "未命名笔记";
    const note: Note = {
      id: edit.mode === "new" ? crypto.randomUUID() : edit.id,
      title,
      body_md: edit.body,
      edited_at: new Date().toISOString(),
    };
    setSaving(true);
    try {
      await props.editWorkspace({ kind: "save_note", note });
      setSelectedId(note.id);
      setEdit({ mode: "none" });
      initialDraftRef.current = null;
      props.notify(`已保存笔记『${note.title}』`);
    } catch (error) {
      props.reportError(error);
    } finally {
      setSaving(false);
    }
  }, [edit, props, saving, workspace]);

  // View-level Ctrl+S / Escape while editing (works even if focus leaves .detail)
  useEffect(() => {
    if (edit.mode === "none") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (hasOpenOverlay()) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        void saveEdit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void cancelEdit();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancelEdit, edit.mode, saveEdit]);

  // 删除可撤销：直接执行并给 6 秒「撤销」，不再先弹确认（与自动化删除一致，vibedesign 014 / 009）
  const deleteNote = async (note: Note) => {
    try {
      await props.editWorkspace({ kind: "delete_note", id: note.id });
      if (edit.mode === "edit" && edit.id === note.id) {
        setEdit({ mode: "none" });
        initialDraftRef.current = null;
      }
      if (selectedId === note.id) {
        const remaining = notes.filter((item) => item.id !== note.id);
        setSelectedId(remaining[0]?.id ?? null);
      }
      props.notify(`已删除笔记『${note.title}』`, async () => {
        try {
          await props.editWorkspace({ kind: "save_note", note });
          setSelectedId(note.id);
        } catch (error) {
          props.reportError(error);
        }
      });
    } catch (error) {
      props.reportError(error);
    }
  };

  const referenceInTask = async (note: Note) => {
    if (!task) {
      props.notify("请先打开或新建一个会话");
      return;
    }
    const already = task.refs.some(
      (ref) => ref.kind === "note" && ref.id === note.id,
    );
    if (!already) {
      try {
        await props.editTask(task.id, {
          kind: "draft",
          text: task.draft,
          refs: [...task.refs, { kind: "note", id: note.id }],
        });
      } catch (error) {
        props.reportError(error);
        return;
      }
    }
    props.notify(`已在当前会话引用『${note.title}』`);
    props.navigate("work");
  };

  const header = (
    <div className="vhead">
      <h1>笔记</h1>
      <p>
        {notes.length} 篇
        <span className="meta-sep" aria-hidden="true">·</span>
        所有会话可用 @ 引用
      </p>
      <span className="sp" />
      <div className="acts">
        <TButton
          type="button"
          variant="secondary" size="compact"
          disabled={!workspace}
          onClick={() => void startNew()}
        >
          <Icon name="plus" />
          新建笔记
        </TButton>
      </div>
    </div>
  );

  if (!workspace) {
    return (
      <section className="view split show isempty" id="v-notes">
        {header}
        <div className="emptyblock on">
          <div>
            <EmptyArt slot="notes" fallback={<Loader kind="coding" size={52} />} />
            <b>尚未打开工作区</b>
            <p>笔记按工作区隔离保存，先选择一个项目文件夹。</p>
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => void props.pickWorkspace().catch(props.reportError)}
            >
              选择项目
            </TButton>
          </div>
        </div>
      </section>
    );
  }

  if (notes.length === 0 && edit.mode === "none") {
    return (
      <section className="view split show isempty" id="v-notes">
        {header}
        <div className="emptyblock on">
          <div>
            <EmptyArt slot="notes" fallback={<Loader kind="coding" size={52} />} />
            <b>还没有笔记</b>
            <p>把规范、约定写在这里，会话里用 @ 引用。</p>
            <TButton type="button" variant="secondary" size="compact" onClick={() => void startNew()}>
              新建笔记
            </TButton>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="view split show" id="v-notes">
      {header}
      <div className="pbar">
        <TabList className="ptabs edge-fade" label="笔记范围">
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="tab"
            aria-selected={!recentOnly}
            className={!recentOnly ? "on" : ""}
            onClick={() => setRecentOnly(false)}
          >
            全部 <em>{notes.length}</em>
          </TButton>
          <TButton variant="ghost" size="compact" data-layout="sonnet"
            type="button"
            role="tab"
            aria-selected={recentOnly}
            className={recentOnly ? "on" : ""}
            onClick={() => setRecentOnly(true)}
          >
            最近 7 天 <em>{recentCount}</em>
          </TButton>
        </TabList>
      </div>
      <FluidList rowSelector=".notes-row" className="list rowl">
        <div className="notes-search-wrap">
          <div className="notes-search">
            <Icon name="search" size={13} />
            <label htmlFor="notes-search-input" className="notes-sr-only">
              搜索笔记
            </label>
            <TInput
              id="notes-search-input"
              type="search"
              placeholder="搜索标题或正文…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <TButton
                type="button"
                variant="ghost" size="icon-compact"
                aria-label="清除搜索"
                onClick={() => setQuery("")}
              >
                <Icon name="x" size={12} />
              </TButton>
            )}
          </div>
        </div>

        {filteredNotes.length === 0 ? (
          <div className="notes-no-match">
            <div>没有匹配的笔记</div>
            <TButton
              type="button"
              variant="ghost" size="compact"
              style={{ marginTop: "var(--space-2)" }}
              onClick={() => setQuery("")}
            >
              清除筛选
            </TButton>
          </div>
        ) : (
          filteredNotes.map((note) => {
            const isSelected = edit.mode !== "new" && activeNote?.id === note.id;
            const preview = notePreview(note.body_md);
            return (
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                key={note.id}
                type="button"
                className={`notes-row ${isSelected ? "act" : ""}`}
                aria-current={isSelected ? "true" : undefined}
                onClick={() => void selectNote(note.id)}
              >
                <span className="picon">
                  <Icon name="note" />
                </span>
                <div className="notes-row-body">
                  <div className="prow-title" data-tip={note.title}>
                    {note.title}
                  </div>
                  <div className="prow-sub">{preview}</div>
                </div>
              </TButton>
            );
          })
        )}
      </FluidList>

      {edit.mode !== "none" ? (
        <div className="detail">
          <div className="notes-editor-head">
            <label htmlFor="ntitle" className="notes-sr-only">
              笔记标题
            </label>
            <TInput
              ref={titleRef}
              
              id="ntitle"
              placeholder="笔记标题"
              value={edit.title}
              onChange={(event) =>
                setEdit((prev) =>
                  prev.mode === "none" ? prev : { ...prev, title: event.target.value },
                )
              }
            />
            <Segmented label="编辑模式">
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                type="button"
                role="radio"
                aria-checked={editorTab === "write"}
                className={editorTab === "write" ? "on" : ""}
                onClick={() => setEditorTab("write")}
              >
                编辑
              </TButton>
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                type="button"
                role="radio"
                aria-checked={editorTab === "split"}
                className={editorTab === "split" ? "on" : ""}
                onClick={() => setEditorTab("split")}
              >
                分栏
              </TButton>
              <TButton variant="ghost" size="compact" data-layout="sonnet"
                type="button"
                role="radio"
                aria-checked={editorTab === "preview"}
                className={editorTab === "preview" ? "on" : ""}
                onClick={() => setEditorTab("preview")}
              >
                预览
              </TButton>
            </Segmented>
          </div>

          <label htmlFor="nbody" className="notes-sr-only">
            笔记 Markdown 正文
          </label>

          {editorTab === "write" && (
            <TTextarea
              className="tarea"
              id="nbody"
              placeholder="输入 Markdown 内容…"
              value={edit.body}
              onChange={(event) =>
                setEdit((prev) =>
                  prev.mode === "none" ? prev : { ...prev, body: event.target.value },
                )
              }
            />
          )}

          {editorTab === "preview" && (
            <div className="notes-preview-box" style={{ maxWidth: 680 }}>
              {edit.body.trim() ? (
                <MarkdownView text={edit.body} />
              ) : (
                <div className="txt-note">暂无内容</div>
              )}
            </div>
          )}

          {editorTab === "split" && (
            <div className="notes-split-body">
              <TTextarea
                className="tarea"
                id="nbody"
                placeholder="输入 Markdown 内容…"
                value={edit.body}
                onChange={(event) =>
                  setEdit((prev) =>
                    prev.mode === "none" ? prev : { ...prev, body: event.target.value },
                  )
                }
              />
              <div className="notes-preview-box">
                {edit.body.trim() ? (
                  <MarkdownView text={edit.body} />
                ) : (
                  <div className="txt-note">暂无内容</div>
                )}
              </div>
            </div>
          )}

          <div
            className="inline-acts"
            style={{ maxWidth: editorTab === "split" ? 900 : 680, marginTop: "var(--space-3)" }}
          >
            {edit.mode === "edit" && activeNote && (
              <TButton
                type="button"
                variant="destructive" size="compact"
                onClick={() => void deleteNote(activeNote)}
              >
                删除笔记
              </TButton>
            )}
            {isDirty && (
              <span className="notes-dirty">
                有未保存更改
              </span>
            )}
            <span className="sp" />
            <TButton type="button" variant="ghost" size="compact" onClick={() => void cancelEdit()}>
              取消 <kbd>Esc</kbd>
            </TButton>
            <TButton
              type="button"
              variant="primary" size="compact"
              disabled={saving}
              onClick={() => void saveEdit()}
            >
              {saving && <Loader kind="coding" size={13} />}
              {saving ? "保存中…" : "保存笔记"}{" "}
              <kbd className="kbd-hint">Ctrl S</kbd>
            </TButton>
          </div>
        </div>
      ) : activeNote ? (
        <div className="detail">
          <h2 className="notes-detail-title">{activeNote.title}</h2>
          <div className="meta">编辑于 {formatEditedAt(activeNote.edited_at)}</div>
          <MarkdownView text={activeNote.body_md} />
          <div className="inline-acts notes-detail-actions">
            <TButton
              type="button"
              variant="secondary" size="compact"
              onClick={() => startEdit(activeNote)}
            >
              <Icon name="edit" size={13} />
              编辑
            </TButton>
            <span
              className="notes-ref-wrap"
              data-tip={!task ? "请先打开或新建一个会话" : undefined}
            >
              <TButton
                type="button"
                variant="secondary" size="compact"
                disabled={!task}
                onClick={() => void referenceInTask(activeNote)}
              >
                <Icon name="at" size={13} />
                在当前会话中引用
              </TButton>
            </span>
            <span className="sp" />
            <TButton
              type="button"
              variant="destructive" size="compact"
              onClick={() => void deleteNote(activeNote)}
            >
              删除
            </TButton>
          </div>
        </div>
      ) : (
        <div className="detail">
          <div className="empty-art-detail txt-note notes-empty-detail">
            <EmptyArt slot="notes" />
            <span>选择左侧笔记或新建一篇笔记。</span>
          </div>
        </div>
      )}
    </section>
  );
}

/** 列表摘要：取第一行非空文字，去掉 Markdown 标记（# 标题、列表符号、引用、强调）。 */
function notePreview(body: string): string {
  const line = body.split("\n").find((l) => l.trim() !== "");
  if (!line) return "空白笔记";
  const text = line
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, "")
    .replace(/[*_`~]/g, "")
    .trim();
  return text || "空白笔记";
}

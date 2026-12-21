import { useEffect, useRef, useState } from "react";
import { Icon } from "../../components/visual";
import type { Note } from "../../ipc";
import type { ViewProps } from "../context";
import { MarkdownView } from "./MarkdownView";

type EditState =
  | { mode: "none" }
  | { mode: "new"; title: string; body: string }
  | { mode: "edit"; id: string; title: string; body: string };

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

export function NotesView(props: ViewProps) {
  const { workspace, task } = props;
  const notes = workspace?.notes ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditState>({ mode: "none" });
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const activeNote: Note | null =
    notes.find((note) => note.id === selectedId) ?? notes[0] ?? null;

  useEffect(() => {
    setEdit({ mode: "none" });
    setSelectedId(null);
  }, [workspace?.id]);

  useEffect(() => {
    if (edit.mode !== "none") {
      titleRef.current?.focus();
    }
  }, [edit.mode]);

  const startNew = () => {
    setEdit({ mode: "new", title: "", body: "" });
  };

  const startEdit = (note: Note) => {
    setSelectedId(note.id);
    setEdit({ mode: "edit", id: note.id, title: note.title, body: note.body_md });
  };

  const cancelEdit = () => {
    setEdit({ mode: "none" });
  };

  const saveEdit = async () => {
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
      props.notify(`已保存笔记『${note.title}』`);
    } catch (error) {
      props.reportError(error);
    } finally {
      setSaving(false);
    }
  };

  const deleteNote = async (note: Note) => {
    const ok = await props.confirm(
      "删除笔记",
      `将删除『${note.title}』。你可以在 6 秒内撤销。`,
      "删除",
      true,
    );
    if (!ok) return;
    try {
      await props.editWorkspace({ kind: "delete_note", id: note.id });
      if (edit.mode === "edit" && edit.id === note.id) {
        setEdit({ mode: "none" });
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

  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      void saveEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    }
  };

  const header = (
    <div className="vhead">
      <h1>笔记</h1>
      <p>{notes.length} 篇 · 所有会话可用 @ 引用</p>
      <span className="sp" />
      <div className="acts">
        <button
          type="button"
          className="btn sec"
          disabled={!workspace}
          onClick={startNew}
        >
          <Icon name="plus" />
          新建笔记
        </button>
      </div>
    </div>
  );

  if (!workspace) {
    return (
      <section className="view split show isempty" id="v-notes">
        {header}
        <div className="emptyblock" style={{ display: "flex" }}>
          <div>
            <Icon name="note" />
            <b>尚未打开工作区</b>
            <p>笔记按工作区隔离保存，先选择一个项目文件夹。</p>
            <button
              type="button"
              className="btn sec"
              onClick={() => void props.pickWorkspace().catch(props.reportError)}
            >
              选择项目
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (notes.length === 0 && edit.mode === "none") {
    return (
      <section className="view split show isempty" id="v-notes">
        {header}
        <div className="emptyblock" style={{ display: "flex" }}>
          <div>
            <Icon name="note" />
            <b>还没有笔记</b>
            <p>把规范、约定写在这里，会话里用 @ 引用。</p>
            <button type="button" className="btn sec" onClick={startNew}>
              新建笔记
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="view split show" id="v-notes">
      {header}
      <div className="list rowl">
        {notes.map((note) => {
          const isSelected =
            edit.mode !== "new" && activeNote?.id === note.id;
          const preview =
            note.body_md.split("\n").find((line) => line.trim() !== "") ?? "空白笔记";
          return (
            <div
              key={note.id}
              className={`li ${isSelected ? "act" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => {
                setSelectedId(note.id);
                setEdit({ mode: "none" });
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelectedId(note.id);
                  setEdit({ mode: "none" });
                }
              }}
            >
              <span className="vg">
                <Icon name="note" />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="t1">{note.title}</div>
                <div
                  className="t2"
                  style={{
                    fontFamily: "var(--font)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {preview}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {edit.mode !== "none" ? (
        <div className="detail" onKeyDown={handleEditorKeyDown}>
          <input
            ref={titleRef}
            className="tinput"
            id="ntitle"
            placeholder="笔记标题"
            value={edit.title}
            onChange={(event) =>
              setEdit((prev) =>
                prev.mode === "none" ? prev : { ...prev, title: event.target.value },
              )
            }
          />
          <textarea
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
          <div className="inline-acts" style={{ maxWidth: 680 }}>
            {edit.mode === "edit" && activeNote && (
              <button
                type="button"
                className="btn ghost danger"
                onClick={() => void deleteNote(activeNote)}
              >
                删除笔记
              </button>
            )}
            <span style={{ flex: 1 }} />
            <button type="button" className="btn ghost" onClick={cancelEdit}>
              取消 <kbd>Esc</kbd>
            </button>
            <button
              type="button"
              className="btn pri"
              disabled={saving}
              onClick={() => void saveEdit()}
            >
              保存笔记 <kbd style={{ color: "inherit", opacity: 0.72 }}>Ctrl S</kbd>
            </button>
          </div>
        </div>
      ) : activeNote ? (
        <div className="detail">
          <h2>{activeNote.title}</h2>
          <div className="meta">编辑于 {formatEditedAt(activeNote.edited_at)}</div>
          <MarkdownView text={activeNote.body_md} />
          <div className="inline-acts" style={{ marginTop: 18 }}>
            <button
              type="button"
              className="btn sec"
              onClick={() => startEdit(activeNote)}
            >
              编辑
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={!task}
              onClick={() => void referenceInTask(activeNote)}
            >
              在当前会话中引用
            </button>
            <button
              type="button"
              className="btn ghost danger"
              onClick={() => void deleteNote(activeNote)}
            >
              删除
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

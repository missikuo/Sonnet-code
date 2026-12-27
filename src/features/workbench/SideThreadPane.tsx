// 右侧面板里的子会话对话（T3 SideThreadPane）：完整消息列表；旁聊带自己的输入框，子代理只读。
import { TButton } from "../../components/tahoeui/sonnet/controls";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/visual";
import type { Reference, Task } from "../../ipc";
import { live, stateNames } from "../context";
import { durationMs } from "../../styles/tokens";
import { ChildGlyph, childKindLabel, childTitle } from "./ChildCards";
import { Composer } from "./Composer";
import { SubagentReadOnlyBar } from "./SubagentViews";
import { TurnItem } from "./TurnItem";
import type { WorkbenchProps } from "./types";
import { asBoolOrVoid, getElapsedSeconds, invokeStopTurn } from "./utils";

/** 右侧面板的子会话标签：完整对话 + 输入框（子代理换成只读条）；「在主区打开」切到完整视图 */
export function SideThreadPane({ wb, child }: { wb: WorkbenchProps; child: Task }) {
  const [draft, setDraft] = useState(child.draft);
  const [refs, setRefs] = useState<Reference[]>(child.refs);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const threadRef = useRef<HTMLDivElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const editTaskRef = useRef(wb.editTask);
  editTaskRef.current = wb.editTask;
  const refreshRef = useRef(wb.refreshTask);
  refreshRef.current = wb.refreshTask;
  const lastTurnId = child.turns.at(-1)?.id;
  // 子代理由 Agent 驱动，标签只读（T3 provider-native 子代理）；旁聊保留自己的输入框
  const readOnly = child.kind === "subagent";
  const turnCount = child.turns.length;

  // 打开标签时取一次完整窗口（侧栏快照里的子会话可能只带最近一轮）
  useEffect(() => {
    void refreshRef.current(child.id).catch(() => undefined);
  }, [child.id]);

  // 后端推进轮次并清空草稿时，同步本地输入框
  const seenTurn = useRef(lastTurnId);
  useEffect(() => {
    if (seenTurn.current === lastTurnId) return;
    seenTurn.current = lastTurnId;
    setDraft(child.draft);
    setRefs(child.refs);
  }, [child.draft, child.refs, lastTurnId]);

  useEffect(() => {
    if (child.state !== "run") return;
    const id = window.setInterval(() => setNowMs(Date.now()), durationMs.elapsedRefresh);
    return () => window.clearInterval(id);
  }, [child.state]);

  const lastReplyLen = child.turns.at(-1)?.reply.length ?? 0;
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turnCount, lastReplyLen, child.state]);

  const saveDraft = useCallback(
    (text: string, nextRefs: Reference[]) => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = null;
        void editTaskRef.current(child.id, { kind: "draft", text, refs: nextRefs }).catch(() => undefined);
      }, durationMs.draftSave);
    },
    [child.id],
  );
  useEffect(
    () => () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    },
    [],
  );

  // 引用选区（sonnet:excerpt）落到这个子会话时，直接进本标签的输入框，不切走主区
  useEffect(() => {
    const append = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId: string; attachment: Reference }>).detail;
      if (detail.taskId !== child.id || readOnly) return;
      event.preventDefault();
      setRefs((prev) => {
        const next = [...prev, detail.attachment];
        saveDraft(draft, next);
        return next;
      });
    };
    window.addEventListener("sonnet:excerpt", append);
    return () => window.removeEventListener("sonnet:excerpt", append);
  }, [child.id, draft, saveDraft, readOnly]);

  const elapsedSeconds = getElapsedSeconds(child, nowMs);
  const last = child.turns.at(-1);

  return (
    <div className="sthread" data-thread-id={child.id}>
      <div className="sthread-head">
        <span className="sthread-g">
          <ChildGlyph child={child} />
        </span>
        <span className={`ckind ${child.kind === "side" ? "sidetag" : "subagent"}`}>{childKindLabel(child)}</span>
        <b className="sthread-t">{childTitle(child)}</b>
        <span className="sthread-s">{stateNames[child.state]}</span>
        <span className="sp" />
        <TButton
          type="button"
          variant="ghost" size="icon-compact"
          aria-label="在主区打开"
          data-tip="在主区打开完整视图"
          onClick={() => wb.openTask(child.id, "work")}
        >
          <Icon name="external" size={14} />
        </TButton>
      </div>
      <div className="sthread-list" ref={threadRef}>
        {child.turns.length === 0 ? (
          <div className="blank sthread-empty">
            {child.kind === "side"
              ? "旁聊带着父会话的上下文，只回答问题、不改文件。"
              : "子代理由 Agent 分派，在独立工作树里执行，结果会回到父会话。"}
          </div>
        ) : (
          child.turns.map((turn, index) => (
            <TurnItem
              key={turn.id}
              wb={wb}
              task={child}
              turn={turn}
              index={index}
              isLast={index === child.turns.length - 1}
              elapsedSeconds={elapsedSeconds}
              inPanel
              onRevise={async () => {
                wb.notify("在主区打开后可以编辑或撤回消息");
                return false;
              }}
              onRetry={() =>
                void wb
                  .send({
                    task_id: child.id,
                    prompt: turn.prompt,
                    refs: turn.refs,
                    profile_id: turn.profile_id,
                    model: turn.model,
                    effort: turn.effort,
                    mode: child.mode,
                    dir: child.dir,
                    conflict: null,
                  })
                  .catch(wb.reportError)
              }
            />
          ))
        )}
      </div>
      {readOnly ? (
        <div className="sthread-comp">
          <SubagentReadOnlyBar wb={wb} child={child} />
        </div>
      ) : (
        <div className="sthread-comp">
          <Composer
            wb={wb}
            task={child}
            draft={draft}
            refs={refs}
            onDraftChange={(text) => {
              setDraft(text);
              saveDraft(text, refs);
            }}
            onRefsChange={(next) => {
              setRefs(next);
              saveDraft(draft, next);
            }}
            onSendPrompt={async (input) => {
              if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
              const { delivery, ...rest } = input;
              const ok = asBoolOrVoid(await wb.send({ task_id: child.id, ...rest, conflict: null }, delivery));
              if (ok !== false) {
                setDraft("");
                setRefs([]);
              }
              return ok;
            }}
            onStop={
              live(child) && last
                ? () => void invokeStopTurn(wb, child.id, last.id).catch(wb.reportError)
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}

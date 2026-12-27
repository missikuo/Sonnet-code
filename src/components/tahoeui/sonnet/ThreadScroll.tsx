/**
 * Tahoe UI 实验：Sonnet 会话的消息滚动改用 Tahoe 的 Conversation。
 * - 跟随最新、发送后这一轮滑到顶部、滚开后出现「回到最新」都由 Tahoe 负责；
 * - Sonnet 只需要：滚动元素本身（scrollerRef，给转折点轨道 / 测试用，并挂上 id="w-thread"）、
 *   是否在底部（onAtEndChange，驱动输入框自动收起）、以及「回到最新」（apiRef.scrollToEnd）。
 * - 原来的虚拟列表去掉了：Tahoe 的 Conversation 不做虚拟化，很长的会话会全部渲染。
 */
import { useEffect, type MutableRefObject, type ReactNode } from "react";
import { Conversation } from "../ui/conversation";
import { MessageScrollerItem, useMessageScroller } from "../ui/message-scroller";

export interface ThreadScrollApi {
  scrollToEnd: () => void;
}

function Bridge({ apiRef, onAtEndChange }: { apiRef: MutableRefObject<ThreadScrollApi | null>; onAtEndChange: (atEnd: boolean) => void }) {
  const { atEnd, scrollToEnd } = useMessageScroller();
  apiRef.current = { scrollToEnd };
  useEffect(() => onAtEndChange(atEnd), [atEnd, onAtEndChange]);
  return null;
}

export function ThreadScroll({
  children,
  className,
  label,
  viewportId,
  scrollerRef,
  apiRef,
  onAtEndChange,
}: {
  children: ReactNode;
  className?: string;
  label: string;
  viewportId: string;
  scrollerRef: MutableRefObject<HTMLDivElement | null>;
  apiRef: MutableRefObject<ThreadScrollApi | null>;
  onAtEndChange: (atEnd: boolean) => void;
}) {
  return (
    <Conversation
      className={className}
      label={label}
      frameRef={(frame) => {
        const viewport = frame?.querySelector<HTMLDivElement>(':scope > [role="region"]') ?? null;
        if (viewport) viewport.id = viewportId;
        scrollerRef.current = viewport;
      }}
    >
      <Bridge apiRef={apiRef} onAtEndChange={onAtEndChange} />
      {children}
    </Conversation>
  );
}

/** 一轮对话：Tahoe 的锚点行，新一轮出现时滑到视图顶部，回复在它下面长出来 */
ThreadScroll.Turn = function ThreadTurn({ children }: { children: ReactNode }) {
  return <MessageScrollerItem anchor>{children}</MessageScrollerItem>;
};

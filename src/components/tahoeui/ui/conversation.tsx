"use client";
/* Sonnet 改动（tahoeui update 会覆盖）：Conversation 多收 label（滚动区域的读屏名）和 frameRef（拿到外框，Sonnet 由此找到滚动元素）；回到最新按钮的读屏名改中文。 */
import { AnimatePresence, motion } from "motion/react";
import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useIcons } from "../lib/icon-context";
import { LightTrack } from "../lib/light";
import { spring } from "../lib/springs";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { MessageScroller, MessageScrollerContent, useMessageScroller } from "./message-scroller";

/* Undefined outside a conversation. False while it opens, so the messages it opens with are simply there. */
const LiveContext = createContext<boolean | undefined>(undefined);
export const useLive = () => useContext(LiveContext);

/** The scrolling thread. A message you send glides to the top and the reply grows under it; once the
 *  reply fills the view, the view follows it, until you scroll away. */
export function Conversation({ children, className, label, frameRef }: { children: ReactNode; className?: string; label?: string; frameRef?: (el: HTMLElement | null) => void }) {
  const [live, setLive] = useState(false);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const opened = requestAnimationFrame(() => setLive(true));
    return () => cancelAnimationFrame(opened);
  }, []);
  return (
    <LiveContext value={live}>
      {/* The sent message stops 48px down, clear of the fade at the top edge. */}
      <MessageScroller ref={(el) => { setFrame(el); frameRef?.(el); }} label={label} peek={48} className={cn("[container-type:inline-size]", className)} viewportClassName="scroll-fade [scrollbar-width:thin]">
        {/* Measured from the frame, not from what a scrollbar leaves of it: the 40rem column lines up with
            whatever stands above and below, and the scrollbar takes its room from the padding. */}
        <MessageScrollerContent className="relative grid grid-cols-[minmax(0,1fr)] gap-6 pl-[max(1rem,50cqw-20rem)] pr-[calc(max(1rem,50cqw-20rem)-100cqw+100%)] py-12">
          <LightTrack>{children}</LightTrack>
        </MessageScrollerContent>
        {/* On the frame, not in the scrolled content, whose edge fades. */}
        {frame && createPortal(<JumpToEnd />, frame)}
      </MessageScroller>
    </LiveContext>
  );
}

function JumpToEnd() {
  const { atEnd, scrollToEnd } = useMessageScroller();
  const { "arrow-down": Down } = useIcons();
  const away = { opacity: 0, y: 4, scale: 0.9 };
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
      <AnimatePresence initial={false}>
        {!atEnd && (
          <motion.div
            initial={away}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ ...away, transition: spring.moderate.exit }}
            transition={spring.moderate}
            className="pointer-events-auto rounded-full bg-surface-3 shadow-surface-3"
          >
            <Button variant="ghost" size="icon-compact" aria-label="回到最新" onClick={scrollToEnd}>
              <Down />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

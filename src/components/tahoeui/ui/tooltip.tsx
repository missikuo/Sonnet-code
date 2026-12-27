"use client";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  Tooltip as TooltipPrimitive,
  TooltipContent as TooltipContentPrimitive,
  TooltipTrigger,
} from "@ui-sdk/react/tooltip";
import {
  animate,
  motion,
  motionValue,
  useReducedMotion,
  type MotionValue,
} from "motion/react";
import { cn } from "../lib/utils";
import { KeyCaps, ariaKeyShortcuts } from "../lib/key-cap";
import { spring, exitFallbackMs } from "../lib/springs";
import { fontWeights } from "../lib/font-weight";
import { useShape } from "../lib/shape-context";

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

const DEFAULT_DELAY = 200;

const TooltipDelayContext = createContext(DEFAULT_DELAY);

interface TooltipProviderProps {
  children: ReactNode;
  /** Hover delay before tooltips open, in ms. Defaults to 200. */
  delayDuration?: number;
}

/** One hover delay for every Tooltip inside. UI SDK already lets a neighbour open at once while
 *  another tooltip is showing, so there is nothing else to share. */
function TooltipProvider({ children, delayDuration = DEFAULT_DELAY }: TooltipProviderProps) {
  return <TooltipDelayContext value={delayDuration}>{children}</TooltipDelayContext>;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type TooltipSide = "top" | "right" | "bottom" | "left";

interface TooltipProps {
  content: ReactNode;
  /** A keystroke shown after the label as a key cap, e.g. "Esc". The bubble
   *  keeps the height of a tooltip without one. A combo ("⇧⌘O") draws one
   *  cap per key; a key with a space in its name goes in an array
   *  (["Page Up"]). Empty means no cap. */
  shortcut?: string | readonly string[];
  children: ReactElement;
  side?: TooltipSide;
  sideOffset?: number;
  /** Hover delay before this tooltip opens, in ms. Defaults to 200, or to the
   *  ambient TooltipProvider's delayDuration when one is present. */
  delayDuration?: number;
  className?: string;
  /** Joined to className: here the bubble is its own positioned element. A z-index has no effect,
   *  since tooltips open in the browser's top layer, above everything on the page. */
  contentClassName?: string;
  /** When true, forces the tooltip open. When false, forces it closed. When undefined, uses default hover/focus behavior. */
  forceOpen?: boolean;
  /** Follow the cursor along one axis while hovering the trigger — for tall
   *  or wide triggers (the Sidebar rail) where a centered tooltip sits far
   *  from the pointer. The other axis stays anchored by `side`. */
  followCursor?: "x" | "y";
  /** Called when the tooltip's internal open state changes (before forceOpen is applied). */
  onOpenChange?: (open: boolean) => void;
  /** Whether the pointer can move onto the bubble and keep it open
   *  (default). Pass false where the bubble covers something else to reach,
   *  as over the next row of a list: the pointer then passes through it and
   *  the tooltip closes with its trigger. */
  hoverable?: boolean;
}

// The bubble's label: inverted text at caption size. Trim recenters it; the
// padding bump only applies where text-box is supported, keeping the same
// overall height (~24px) as untrimmed browsers.
const bubbleText =
  "text-background text-[length:var(--fs-caption,12px)] leading-[var(--lh-caption,16px)] px-2 py-1 [text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both]:py-2";

/** A keystroke in the bubble's inverted colors, one cap per key. Negative
 *  margins keep the caps out of the row's height, so they never make a
 *  bubble taller. */
function TooltipShortcut({
  children,
  className,
}: {
  children: string | readonly string[];
  className?: string;
}) {
  return (
    <KeyCaps
      aria-hidden
      keys={children}
      tone="inverted"
      className={cn("-my-[5px]", className)}
    />
  );
}

// ---------------------------------------------------------------------------
// TooltipGroup
// ---------------------------------------------------------------------------

// How long a grouped tooltip stays up after it closes, so the pointer can
// cross the gap to a neighbor without the bubble blinking out.
const GROUP_HOLD_MS = 150;
const GROUP_EXIT_MS = GROUP_HOLD_MS + exitFallbackMs(spring.fast);

/** The bubble a group is showing: what the next one takes over from. */
interface GroupEntry {
  shape: HTMLElement;
  content: () => ReactNode;
  isOpen: () => boolean;
  release: () => void;
  leave: () => void;
}

interface GroupStore {
  get: () => GroupEntry | null;
  set: (entry: GroupEntry | null) => void;
  /** The side the group's bubbles sit on, once one has been placed. */
  side: () => TooltipSide | null;
  setSide: (side: TooltipSide | null) => void;
}

function createGroupStore(): GroupStore {
  let shown: GroupEntry | null = null;
  let side: TooltipSide | null = null;
  return {
    get: () => shown,
    set: (entry) => {
      shown = entry;
    },
    side: () => side,
    setSide: (next) => {
      side = next;
    },
  };
}

// Where the primitive put a bubble, which is not always the side it was
// asked for: one that doesn't fit flips to the opposite side.
const placedSide = (el: HTMLElement) =>
  (el.closest<HTMLElement>("[data-side]")?.dataset.side as
    | TooltipSide
    | undefined) ?? null;

const TooltipGroupStoreContext = createContext<GroupStore | null>(null);

interface TooltipGroupProps {
  children: ReactNode;
  /** Hover delay before the first tooltip opens, in ms. Defaults to 200. */
  delayDuration?: number;
}

function createBubbleValues() {
  return {
    opacity: motionValue(0),
    slide: motionValue(0),
    left: motionValue(0),
    right: motionValue(0),
    top: motionValue(0),
    bottom: motionValue(0),
    rideX: motionValue(0),
    rideY: motionValue(0),
    label: motionValue(1),
    previous: motionValue(0),
  };
}

type BubbleTransition = { type?: "spring"; duration: number; bounce?: number };

// A grouped tooltip's bubble. The first one in enters like any tooltip. One
// that opens while a neighbor's is still up starts from that bubble's shape
// and glides to its own: each tooltip keeps its own popup, placed by the
// primitive, and the dark shape and the label are handed from one to the
// next, so the row reads as a single bubble. A closed one stays in the page to
// name its trigger, so it starts out released.
function GroupBubble({
  store,
  open,
  content,
  side,
  className,
}: {
  store: GroupStore;
  open: boolean;
  content: ReactNode;
  side: TooltipSide;
  className?: string;
}) {
  const shape = useShape();
  const reduceMotion = useReducedMotion();
  const boxRef = useRef<HTMLDivElement>(null);
  const shapeRef = useRef<HTMLDivElement>(null);
  const [previous, setPrevious] = useState<ReactNode>(null);
  const [mv] = useState(createBubbleValues);
  const latest = useRef({ open, content, side, reduceMotion });
  const live = useRef<{
    entry: GroupEntry | null;
    runs: { stop: () => void }[];
    hold?: ReturnType<typeof setTimeout>;
    /** Nothing of it is on screen: not opened yet, or replaced by a neighbour. */
    released: boolean;
  }>({ entry: null, runs: [], released: true });

  useLayoutEffect(() => {
    latest.current = { open, content, side, reduceMotion };
  });

  useLayoutEffect(() => {
    const box = boxRef.current;
    const shapeEl = shapeRef.current;
    if (!box || !shapeEl) return;
    const state = live.current;

    const settle = () => {
      clearTimeout(state.hold);
      for (const run of state.runs) run.stop();
      state.runs = [];
    };
    const play = (
      value: MotionValue<number>,
      to: number,
      transition: BubbleTransition,
      onComplete?: () => void
    ) => {
      state.runs.push(animate(value, to, { ...transition, onComplete }));
    };

    const me = (state.entry ??= {
      shape: shapeEl,
      content: () => latest.current.content,
      isOpen: () => latest.current.open,
      // The next bubble took this one's place: gone at once, no fade.
      release: () => {
        settle();
        state.released = true;
        mv.opacity.set(0);
      },
      // The next bubble opened on another side: fade out now, no hold.
      leave: () => {
        settle();
        exit();
      },
    });

    // The tooltip's own entrance: fade in, 4px toward the trigger.
    const enter = () => {
      const { side: from, reduceMotion: still } = latest.current;
      for (const value of [mv.left, mv.right, mv.top, mv.bottom, mv.rideX, mv.rideY]) {
        value.set(0);
      }
      mv.label.set(1);
      mv.previous.set(0);
      mv.slide.set(still ? 0 : from === "top" || from === "left" ? 4 : -4);
      play(mv.slide, 0, spring.fast);
      play(mv.opacity, 1, spring.fast);
    };

    // Start as the bubble being replaced, then spring to this one's own box.
    // Insets move the shape (a scale would bend its corners), the labels ride
    // its center and crossfade.
    const glide = (from: GroupEntry) => {
      const a = from.shape.getBoundingClientRect();
      const previousContent = from.content();
      from.release();
      const b = box.getBoundingClientRect();
      // Client rects are in screen pixels; a scaled ancestor shrinks them.
      const scale = b.width / box.offsetWidth || 1;
      flushSync(() => setPrevious(previousContent));
      const moves: [MotionValue<number>, number][] = [
        [mv.left, (a.left - b.left) / scale],
        [mv.right, (b.right - a.right) / scale],
        [mv.top, (a.top - b.top) / scale],
        [mv.bottom, (b.bottom - a.bottom) / scale],
        [mv.rideX, (a.left + a.right - b.left - b.right) / 2 / scale],
        [mv.rideY, (a.top + a.bottom - b.top - b.bottom) / 2 / scale],
      ];
      for (const [value, start] of moves) {
        if (latest.current.reduceMotion) {
          value.set(0);
        } else {
          value.set(start);
          play(value, 0, spring.fast);
        }
      }
      mv.slide.set(0);
      mv.opacity.set(1);
      mv.label.set(0);
      play(mv.label, 1, spring.fast);
      mv.previous.set(1);
      play(mv.previous, 0, spring.fast.exit, () => setPrevious(null));
    };

    const exit = () => {
      // A neighbor that opens from here on enters on its own.
      if (store.get() === me) store.set(null);
      play(mv.opacity, 0, spring.fast.exit);
    };

    if (open) {
      settle();
      state.released = false;
      const shown = store.get();
      if (!shown) {
        enter();
        store.set(me);
        // Placed a microtask after the commit: the group's side from here on.
        const frame = requestAnimationFrame(() => {
          store.setSide(placedSide(box));
        });
        return () => cancelAnimationFrame(frame);
      }
      if (shown === me) {
        // Reopened during its own hold: it never left.
        play(mv.slide, 0, spring.fast);
        play(mv.opacity, 1, spring.fast);
        return;
      }
      // A neighbor is showing. Stay hidden until the primitive has placed
      // this popup (a microtask after the commit), then take over from it.
      mv.opacity.set(0);
      const frame = requestAnimationFrame(() => {
        const from = store.get();
        const placed = placedSide(box);
        store.set(me);
        store.setSide(placed);
        if (!from || from === me || from.isOpen() || !from.shape.isConnected) {
          enter();
        } else if (placedSide(from.shape) === placed) {
          glide(from);
        } else {
          // This one flipped to the other side of its trigger. A glide from
          // there would cross the button, so the two swap with a fade, and
          // the group stays on this side.
          from.leave();
          enter();
        }
      });
      return () => cancelAnimationFrame(frame);
    }

    if (state.released) return;
    if (store.get() !== me) {
      exit();
      return;
    }
    state.hold = setTimeout(exit, GROUP_HOLD_MS);
    return () => clearTimeout(state.hold);
  }, [open, store, mv]);

  useEffect(() => {
    const state = live.current;
    return () => {
      clearTimeout(state.hold);
      for (const run of state.runs) run.stop();
      if (state.entry && store.get() === state.entry) store.set(null);
    };
  }, [store]);

  const label = cn(bubbleText, "relative", className);

  return (
    <motion.div
      ref={boxRef}
      className="relative"
      style={{
        opacity: mv.opacity,
        ...(side === "top" || side === "bottom"
          ? { y: mv.slide }
          : { x: mv.slide }),
      }}
    >
      <motion.div
        ref={shapeRef}
        className={cn("absolute bg-foreground", shape.bg)}
        style={{
          left: mv.left,
          right: mv.right,
          top: mv.top,
          bottom: mv.bottom,
        }}
      />
      <motion.div
        className={label}
        style={{
          fontVariationSettings: fontWeights.normal,
          x: mv.rideX,
          y: mv.rideY,
          opacity: mv.label,
        }}
      >
        {content}
      </motion.div>
      {previous != null && (
        <motion.div
          aria-hidden
          className={cn(
            label,
            "pointer-events-none absolute left-1/2 top-1/2 w-max -translate-x-1/2 -translate-y-1/2"
          )}
          style={{
            fontVariationSettings: fontWeights.normal,
            x: mv.rideX,
            y: mv.rideY,
            opacity: mv.previous,
          }}
        >
          {previous}
        </motion.div>
      )}
    </motion.div>
  );
}

/** One fluid tooltip for a row of triggers: the first opens after the delay,
 *  then the bubble glides from trigger to trigger, changing width and label,
 *  instead of closing and reopening. Wrap the row; the Tooltips inside are
 *  written as usual. The bubble keeps one side for the whole group: a glide
 *  from above a trigger to below the next would cross the buttons. */
function TooltipGroup({
  children,
  delayDuration = DEFAULT_DELAY,
}: TooltipGroupProps) {
  const [store] = useState(createGroupStore);
  // A side taken because a bubble had no room holds until the room changes.
  useEffect(() => {
    const reset = () => store.setSide(null);
    window.addEventListener("scroll", reset, { capture: true, passive: true });
    window.addEventListener("resize", reset);
    return () => {
      window.removeEventListener("scroll", reset, { capture: true });
      window.removeEventListener("resize", reset);
    };
  }, [store]);
  return (
    <TooltipGroupStoreContext.Provider value={store}>
      <TooltipProvider delayDuration={delayDuration}>{children}</TooltipProvider>
    </TooltipGroupStoreContext.Provider>
  );
}

function Tooltip({
  content,
  shortcut,
  children,
  side: sideProp = "top",
  sideOffset = 8,
  delayDuration,
  className,
  contentClassName,
  forceOpen,
  onOpenChange,
  followCursor,
  hoverable = true,
}: TooltipProps) {
  const ambientDelay = useContext(TooltipDelayContext);
  const group = useContext(TooltipGroupStoreContext);
  const shape = useShape();
  const popupRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const open = forceOpen ?? hovered;
  // In a group every bubble sits on the side the group is on: the one a
  // neighbor was placed on, flipped or not, over this tooltip's own.
  const side = group?.side() ?? sideProp;
  const keys = shortcut?.length ? shortcut : undefined;
  // A flex row escapes the bubble's text-box trim, so the label takes it
  // again: with a key cap or without, the bubble is the same height.
  const label = keys ? (
    <span className="flex items-center gap-2">
      <span className="[text-box:trim-both_cap_alphabetic]">{content}</span>
      {/* The bubble names its trigger; the keys reach it as aria-keyshortcuts. */}
      <TooltipShortcut>{keys}</TooltipShortcut>
    </span>
  ) : (
    content
  );

  // Written straight to the element: a move must not re-render, and `transform` leaves the
  // enter and exit slide, which uses `translate`, alone.
  const follow = (event: React.PointerEvent) => {
    const popup = popupRef.current;
    if (!popup) return;
    const rect = event.currentTarget.getBoundingClientRect();
    popup.style.transform =
      followCursor === "y"
        ? `translateY(${event.clientY - (rect.top + rect.height / 2)}px)`
        : `translateX(${event.clientX - (rect.left + rect.width / 2)}px)`;
  };

  return (
    <TooltipPrimitive
      open={forceOpen}
      onOpenChange={(next) => {
        setHovered(next);
        onOpenChange?.(next);
      }}
      delay={delayDuration ?? ambientDelay}
    >
      <TooltipTrigger
        render={children}
        onPointerMove={followCursor ? follow : undefined}
        {...(keys && { "aria-keyshortcuts": ariaKeyShortcuts(keys) })}
      />
      {/* It opens in the browser's top layer, in place: no portal, and the theme around it holds. */}
      <TooltipContentPrimitive
        ref={popupRef}
        side={side}
        sideOffset={sideOffset}
        className={cn(
          (group || !hoverable) && "pointer-events-none",
          group
            ? // The bubble inside animates. This keeps it on screen while it holds and fades.
              "bg-transparent transition-[visibility] data-ending-style:invisible"
            : [
                "bg-foreground",
                bubbleText,
                "transition-[opacity,translate] duration-80 ease-out data-ending-style:duration-60",
                "data-starting-style:opacity-0 data-ending-style:opacity-0",
                "data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1",
                "data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1",
                "data-[side=left]:data-starting-style:translate-x-1 data-[side=left]:data-ending-style:translate-x-1",
                "data-[side=right]:data-starting-style:-translate-x-1 data-[side=right]:data-ending-style:-translate-x-1",
                shape.bg,
                className,
              ],
          contentClassName
        )}
        style={group ? { transitionDuration: `${GROUP_EXIT_MS}ms` } : { fontVariationSettings: fontWeights.normal }}
      >
        {group ? (
          <GroupBubble store={group} open={open} content={label} side={side} className={className} />
        ) : (
          label
        )}
      </TooltipContentPrimitive>
    </TooltipPrimitive>
  );
}

export { Tooltip, TooltipGroup, TooltipProvider, TooltipShortcut };
export type { TooltipGroupProps, TooltipProps, TooltipProviderProps, TooltipSide };

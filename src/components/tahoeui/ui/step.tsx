"use client";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useFluidHover, useRegisterFluidHoverItem } from "../hooks/use-fluid-hover";
import { useTouchPrimary } from "../hooks/use-touch-primary";
import { fontWeights } from "../lib/font-weight";
import { useIcons } from "../lib/icon-context";
import { Light, LightTrack } from "../lib/light";
import { spring } from "../lib/springs";
import { cn } from "../lib/utils";
import { FluidHoverHighlight } from "./fluid-hover-highlight";

const RowsContext = createContext<((index: number, element: HTMLElement | null) => void) | undefined>(undefined);
const RowIndexContext = createContext<number | undefined>(undefined);
/** The place of a row among the rows around it. */
export const RowIndex = RowIndexContext.Provider;

/** Rows that open share one highlight: it glides from row to row instead of blinking between them. */
export function Rows({ className, children, ...props }: ComponentProps<"article">) {
  const container = useRef<HTMLElement>(null);
  const hover = useFluidHover(container);
  // A tap leaves the pointer behind, and the highlight with it.
  const touch = useTouchPrimary();
  return (
    <article ref={container} {...props} {...hover.handlers} className={cn("relative", className)}>
      <FluidHoverHighlight hover={hover} hidden={touch} className="rounded-lg" />
      <RowsContext value={hover.registerItem}>
        <LightTrack>{children}</LightTrack>
      </RowsContext>
    </article>
  );
}

interface RowButtonProps {
  open: boolean;
  /** The id of what it opens. */
  controls: string;
  onClick: () => void;
  icon: ReactNode;
  label: ReactNode;
  detail?: ReactNode;
  /** The label in ink rather than grey. */
  strong?: boolean;
}

/** A row that opens. Its label turns semibold while open, over an invisible copy that already holds the width. */
export function RowButton({ open, controls, onClick, icon, label, detail, strong }: RowButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const register = useContext(RowsContext);
  useRegisterFluidHoverItem(register, useContext(RowIndexContext), ref);
  return (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      className={cn(rowClass, "group relative -ml-2 rounded-lg px-2", !register && "transition-colors hover:bg-hover")}
    >
      {icon}
      <span className="inline-grid shrink-0">
        <span aria-hidden className="invisible col-start-1 row-start-1" style={{ fontVariationSettings: fontWeights.semibold }}>
          {label}
        </span>
        <span
          className={cn(
            "col-start-1 row-start-1 transition-[color,font-variation-settings] group-hover:text-foreground",
            strong || open ? "text-foreground" : "text-muted-foreground",
          )}
          style={{ fontVariationSettings: open ? fontWeights.semibold : fontWeights.normal }}
        >
          {label}
        </span>
      </span>
      {detail && <span className="min-w-0 truncate text-muted-foreground">{detail}</span>}
      <Chevron open={open} />
    </button>
  );
}

const rowClass = "flex min-h-7 max-w-full items-center gap-2 text-left text-body";

export type StepState = "running" | "done" | "failed" | "stopped";

interface StepProps {
  state: StepState;
  /** Parallel calls run together, but only one step holds the light. */
  lit?: boolean;
  label: ReactNode;
  detail?: ReactNode;
  /** Always visible under the row, such as an error. */
  note?: ReactNode;
  /** Unfolds under the row. Without it the row is plain text, not a button. */
  children?: ReactNode;
}

export function Step({ state, lit = state === "running", label, detail, note, children }: StepProps) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const icon = <StepGlyph state={state} lit={lit} />;
  return (
    <div data-slot="step" data-state={state}>
      {children ? (
        <RowButton open={open} controls={panel} onClick={() => setOpen((value) => !value)} icon={icon} label={label} detail={detail} strong={state === "running"} />
      ) : (
        <div className={rowClass}>
          {icon}
          <span className={cn("shrink-0 transition-colors", state === "running" ? "text-foreground" : "text-muted-foreground")}>{label}</span>
          {detail && <span className="min-w-0 truncate text-muted-foreground">{detail}</span>}
        </div>
      )}
      {note && <div className="pb-1 pl-6 text-body text-muted-foreground">{note}</div>}
      <Unfold id={panel} open={open && !!children}>
        <div className="pb-3 pl-6 pt-1">{children}</div>
      </Unfold>
    </div>
  );
}

export function StepGlyph({ state, lit = state === "running" }: { state: StepState; lit?: boolean }) {
  const icons = useIcons();
  const Icon = { done: icons.check, failed: icons["circle-alert"], stopped: icons.minus, running: null }[state];
  return (
    // The letters' middle is a pixel under the line's, so the glyph stands there too.
    <span className="flex size-4 shrink-0 translate-y-px items-center justify-center">
      {Icon ? (
        <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate}>
          <Icon size={14} strokeWidth={1.5} className={state === "failed" ? "text-destructive" : "text-muted-foreground"} />
        </motion.span>
      ) : lit ? (
        <Light />
      ) : (
        <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground" />
      )}
    </span>
  );
}

function Chevron({ open }: { open: boolean }) {
  const { "chevron-right": Icon } = useIcons();
  return (
    <motion.span
      initial={false}
      animate={{ rotate: open ? 90 : 0 }}
      transition={spring.moderate}
      className={cn(
        "shrink-0 text-muted-foreground transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100",
        open ? "opacity-100" : "opacity-0",
      )}
    >
      <Icon size={14} strokeWidth={1.5} />
    </motion.span>
  );
}

export function Unfold({ id, open, children }: { id?: string; open: boolean; children: ReactNode }) {
  // MotionConfig leaves height alone, so reduced motion is handled here: the fade stays, the travel goes.
  const still = useReducedMotion();
  const height = still ? { height: { duration: 0 } } : undefined;
  return (
    <div id={id}>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0, transition: { ...spring.moderate.exit, ...height } }}
            transition={{ ...spring.moderate, ...height }}
            className="overflow-hidden"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** How long something ran while it was on screen. The AI SDK sends no timings, so a restored
 *  conversation has none and shows none. */
export function useElapsedSeconds(running: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const start = performance.now();
    return () => setSeconds(Math.round((performance.now() - start) / 1000));
  }, [running]);
  return seconds;
}

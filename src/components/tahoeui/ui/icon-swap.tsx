"use client";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
import { spring } from "../lib/springs";

/* Tweens, because blur is a string a spring cannot drive, and so that arriving outlasts leaving. */
const enter = { type: "tween", duration: spring.fast.duration, ease: "easeOut" } as const;
const leave = { type: "tween", ...spring.fast.exit, ease: "easeIn" } as const;

/** Two icons, one cell: when `id` changes, the old icon blurs out under the new one and nothing around them moves. */
export function IconSwap({ id, children }: { id: string; children: ReactNode }) {
  const still = useReducedMotion();
  const hidden = { opacity: 0, scale: 0.6, filter: "blur(4px)" };
  return (
    <span className="grid">
      <AnimatePresence initial={false}>
        <motion.span
          key={id}
          className="col-start-1 row-start-1 flex"
          initial={hidden}
          animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={{ ...hidden, transition: still ? { duration: 0 } : leave }}
          transition={still ? { duration: 0 } : enter}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

"use client";
import type { ComponentProps, CSSProperties, HTMLAttributes, ReactNode, Ref } from "react";
import * as Primitive from "@ui-sdk/react/popover";
import { Elevated } from "../lib/elevated";
import { usePopupShape } from "../lib/shape-context";
import { useSize } from "../lib/size-context";
import { spring } from "../lib/springs";
import { cn } from "../lib/utils";

/* Opens as a menu, a select or a combobox does: a short slide out of the side it hangs from. */
const timing = {
  "--popup-enter": `${spring.fast.duration}s`,
  "--popup-exit": `${spring.fast.exit.duration}s`,
} as CSSProperties;

const motionClass =
  "origin-(--transform-origin) transition-[opacity,scale,translate] ease-out [transition-duration:var(--popup-enter)] data-ending-style:[transition-duration:var(--popup-exit)] motion-reduce:transition-opacity " +
  "data-starting-style:scale-y-96 data-starting-style:opacity-0 data-ending-style:scale-y-96 data-ending-style:opacity-0 " +
  "data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=bottom]:data-ending-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=top]:data-ending-style:translate-y-1";

interface PopoverProps {
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** A small panel beside the control that opened it. The page behind stays usable. */
export function Popover({ onOpenChange, ...props }: PopoverProps) {
  return <Primitive.Popover {...props} onOpenChange={(open) => onOpenChange?.(open)} />;
}

export function PopoverTrigger(props: ComponentProps<typeof Primitive.PopoverTrigger>) {
  return <Primitive.PopoverTrigger data-hold {...props} />;
}

export function PopoverClose(props: ComponentProps<typeof Primitive.PopoverClose>) {
  return <Primitive.PopoverClose {...props} />;
}

interface PopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  /** Preferred side; it flips where there is no room. */
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** Gap to the trigger, in px. */
  sideOffset?: number;
}

/* It opens in the browser's top layer, in place, so it needs no portal and keeps the theme around it. */
export function PopoverContent({ ref, side = "bottom", align = "center", sideOffset = 6, className, style, ...props }: PopoverContentProps) {
  const shape = usePopupShape();
  return (
    <Primitive.PopoverContent
      ref={ref}
      side={side}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={8}
      render={<Elevated offset={2} shadowLevel={3} />}
      {...props}
      style={{ ...timing, ...style }}
      className={cn("max-h-(--available-height) w-72 max-w-(--available-width) overflow-y-auto p-4 text-foreground outline-none", motionClass, shape.container, className)}
    />
  );
}

/** Names the popover for assistive technology. */
export function PopoverTitle({ className, ...props }: ComponentProps<typeof Primitive.PopoverTitle>) {
  return <Primitive.PopoverTitle {...props} className={cn(useSize().type.subtitle, "font-medium", className as string)} />;
}

export function PopoverDescription({ className, ...props }: ComponentProps<typeof Primitive.PopoverDescription>) {
  return <Primitive.PopoverDescription {...props} className={cn(useSize().type.body, "mt-1 text-muted-foreground", className as string)} />;
}

"use client";
import {
  forwardRef,
  isValidElement,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type HTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import * as DialogPrimitive from "@ui-sdk/react/dialog";
import { fontWeights } from "../lib/font-weight";
import { cn } from "../lib/utils";
import { useIcons } from "../lib/icon-context";
import { useShape } from "../lib/shape-context";
import { useSize, useSizeVariant, typeClass } from "../lib/size-context";
import { SurfaceProvider, useSurface } from "../lib/surface-context";
import { surfaceClasses } from "../lib/surface-classes";
import { TahoeRegion } from "../system/portal";
import { Button } from "./button";

const DIALOG_OFFSET = 4;

interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
  children?: ReactNode;
}

/** `modal={false}` keeps the page usable, and like a modal dialog it closes on a press outside. */
function Dialog({ open, defaultOpen, onOpenChange, modal = true, children }: DialogProps) {
  return (
    <DialogPrimitive.Dialog open={open} defaultOpen={defaultOpen} onOpenChange={(next) => onOpenChange?.(next)} modal={modal} closeOnOutsidePress>
      {children}
    </DialogPrimitive.Dialog>
  );
}

// Trigger and Close compose either way — `render={<Button/>}` (the
// library's composition API, shared with DropdownTrigger) or Radix-style
// `asChild` with a single child element — so one snippet works everywhere.
// Plain button attributes, which both the trigger and the close accept —
// their state-typed render/className/style function forms stay off the
// public surface.
interface DialogSlotProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  value?: string;
  /** Element to render as the control, e.g. a Button. */
  render?: ReactElement;
  /** Compose onto the single child element instead. */
  asChild?: boolean;
}

function slotRender(
  render: ReactElement | undefined,
  asChild: boolean | undefined,
  children: ReactNode
) {
  if (render) return render;
  return asChild && isValidElement(children) ? (children as ReactElement) : undefined;
}

const DialogTrigger = forwardRef<HTMLButtonElement, DialogSlotProps>(
  ({ render, asChild, children, ...props }, ref) => {
    const el = slotRender(render, asChild, children);
    return el ? (
      <DialogPrimitive.DialogTrigger ref={ref} render={el} {...props} />
    ) : (
      <DialogPrimitive.DialogTrigger ref={ref} {...props}>
        {children}
      </DialogPrimitive.DialogTrigger>
    );
  }
);
DialogTrigger.displayName = "DialogTrigger";

const DialogClose = forwardRef<HTMLButtonElement, DialogSlotProps>(
  ({ render, asChild, children, ...props }, ref) => {
    const el = slotRender(render, asChild, children);
    return el ? (
      <DialogPrimitive.DialogClose ref={ref} render={el} {...props} />
    ) : (
      <DialogPrimitive.DialogClose ref={ref} {...props}>
        {children}
      </DialogPrimitive.DialogClose>
    );
  }
);
DialogClose.displayName = "DialogClose";

interface DialogContentProps extends HTMLAttributes<HTMLDivElement> {
  /** Width: sm 400, lg 540, xl 880 (each one notch narrower in compact
   *  regions). `xl` is the canvas for composed layouts — a sidebar beside
   *  a panel — which usually pair it with `className="p-0"` and a fixed
   *  height. */
  size?: "sm" | "lg" | "xl";
  /** Renders the backdrop and the panel inside this element instead of over the viewport. Give it
   *  `position: relative; overflow: hidden`, and usually `<Dialog modal={false}>`, to keep a
   *  dialog in a bounded region such as a docs preview. */
  container?: HTMLElement | null;
  /** The ✕ in the top-right corner. Drop it when the content has its own
   *  way out, e.g. a command menu that closes on Escape and on a pick.
   *  @default true */
  showCloseButton?: boolean;
  /** Where the panel sits: centered, or anchored 12dvh from the top so a
   *  panel whose height follows its content (a command menu) keeps its top
   *  edge still. @default "center" */
  position?: "center" | "top";
}

const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(
  ({ className, children, size = "sm", container, showCloseButton = true, position = "center", ...props }, ref) => {
    const icons = useIcons();
    const XIcon = icons.x;
    const shape = useShape();
    const substrate = useSurface();
    const dialogLevel = Math.min(substrate + DIALOG_OFFSET, 8);
    // The size ladder narrows the dialog one notch in compact regions —
    // width only, the padding stays put (see /tahoeui/size-and-shape).
    const compact = useSize().variant === "compact";

    const place = container ? "absolute" : "fixed";
    // The dialog opens in the browser's top layer, in place, so the theme around it holds. The
    // enter follows spring.slow, the exit its quicker tween.
    const dialog = (
      <>
        <DialogPrimitive.DialogBackdrop
          className={cn(
            place,
            "inset-0 bg-black/40 dark:bg-black/80",
            "transition-opacity duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:opacity-0 data-ending-style:opacity-0",
            container && "z-[var(--z-overlay,40)]"
          )}
        />
        <DialogPrimitive.DialogContent
          ref={ref}
          inline={!!container}
          {...props}
          className={cn(
            place,
            "bottom-auto left-1/2 right-auto m-0 h-auto w-[calc(100%-2rem)] -translate-x-1/2 overflow-visible border-0 text-foreground",
            position === "top" ? "top-[12dvh]" : "top-1/2 -translate-y-1/2",
            "transition-[opacity,scale] duration-240 ease-out data-ending-style:duration-160",
            "data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:scale-97 data-ending-style:opacity-0",
            surfaceClasses(dialogLevel),
            "p-6 focus:outline-none",
            size === "sm" && (compact ? "max-w-[360px]" : "max-w-[400px]"),
            size === "lg" && (compact ? "max-w-[480px]" : "max-w-[540px]"),
            size === "xl" && (compact ? "max-w-[800px]" : "max-w-[880px]"),
            shape.container,
            container && "z-[var(--z-modal,50)]",
            className
          )}
        >
          <SurfaceProvider value={dialogLevel}>
            {/* An open menu shields the page from inside the dialog: the page's own layer is below it. */}
            <TahoeRegion>{children}</TahoeRegion>
            {showCloseButton && (
              <DialogPrimitive.DialogClose
                render={
                  <Button variant="ghost" size="icon-sm" className="absolute right-3 top-3">
                    <XIcon />
                    <span className="sr-only">Close</span>
                  </Button>
                }
              />
            )}
          </SurfaceProvider>
        </DialogPrimitive.DialogContent>
      </>
    );
    return container ? createPortal(dialog, container) : dialog;
  }
);
DialogContent.displayName = "DialogContent";

function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-col gap-1.5 mb-4", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex justify-end gap-2 mt-6", className)}
      {...props}
    />
  );
}

const DialogTitle = forwardRef<
  HTMLHeadingElement,
  HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => {
  // The title role of the type scale — see /tahoeui/size-and-shape.
  const compact = useSizeVariant() === "compact";
  return (
    <DialogPrimitive.DialogTitle
      ref={ref}
      className={cn(
        typeClass("title", compact ? "compact" : "default"),
        "text-foreground",
        className
      )}
      style={{ fontVariationSettings: fontWeights.semibold }}
      {...props}
    />
  );
});
DialogTitle.displayName = "DialogTitle";

const DialogDescription = forwardRef<
  HTMLParagraphElement,
  HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => {
  const compact = useSizeVariant() === "compact";
  return (
    <DialogPrimitive.DialogDescription
      ref={ref}
      className={cn(
        typeClass("body", compact ? "compact" : "default"),
        "text-muted-foreground",
        className
      )}
      {...props}
    />
  );
});
DialogDescription.displayName = "DialogDescription";

export {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogClose,
};
export type { DialogSlotProps as DialogTriggerProps, DialogSlotProps as DialogCloseProps };

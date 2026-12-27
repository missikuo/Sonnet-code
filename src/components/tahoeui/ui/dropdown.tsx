"use client";
import {
  useRef,
  useState,
  useEffect,
  useCallback,
  useMemo,
  createContext,
  useContext,
  forwardRef,
  type ReactNode,
  type HTMLAttributes,
  type ComponentProps,
  type RefObject,
} from "react";
import { motion, AnimatePresence } from "motion/react";
import * as Menu from "@ui-sdk/react/menu";
import {
  DropdownContext,
  MenuItem,
  useControllableOpen,
  useDropdown,
  useDropdownMaybe,
  type DropdownContextValue,
  type MenuItemRenderOptions,
} from "./menu-item";
import { cn } from "../lib/utils";
import { spring } from "../lib/springs";
import { useFluidHover, useFluidHoverSelect } from "../hooks/use-fluid-hover";
import {
  useMergeSplitBlocks,
  useSelectionRuns,
  SelectionBackgrounds,
} from "../hooks/use-merge-split";
import { usePopupShape } from "../lib/shape-context";
import { SizeProvider, useSize, typeClass, type SizeVariant } from "../lib/size-context";
import { Elevated } from "../lib/elevated";
import {
  PopupShield,
  popupScrollAreaClass,
  popupViewportClass,
  isDisabledRow,
} from "../lib/popup";
import { ScrollArea } from "./scroll-area";
import {
  DropdownSearch,
  DropdownEmpty,
  DropdownSearchHostContext,
  useDropdownSearchHost,
  type DropdownSearchProps,
} from "./dropdown-search";
import { FluidHoverHighlight } from "./fluid-hover-highlight";
import {
  SUBMENU_SIDE_OFFSET,
  SUBMENU_ALIGN_OFFSET,
  useSubmenuHost,
  useReportSubmenu,
  SubmenuChevron,
  type DropdownSubTriggerProps,
} from "./dropdown-sub";

// ---------------------------------------------------------------------------
// Panel context — shared by the inline Dropdown and the popup DropdownContent.
//
// The context object itself lives in menu-item.tsx so MenuItem resolves
// whichever dropdown provider actually wraps it, even when dropdowns built
// on different primitives render side by side. Re-exported here so the
// public dropdown API is unchanged.
// ---------------------------------------------------------------------------

export { useDropdown, useDropdownMaybe };
export type { DropdownContextValue, MenuItemRenderOptions };

// ---------------------------------------------------------------------------
// Dropdown (inline panel)
//
// An always-rendered panel — no trigger, positioning, or dismissal. It is a
// role="menu" because it behaves as one: arrow keys, Home and End move
// between rows that are menuitems. That role does not announce a popup; only
// a trigger's aria-haspopup does, and the inline panel has no trigger. Pass
// `aria-label` to name it. (tahoeui patch: upstream used role="group".)
// ---------------------------------------------------------------------------

interface DropdownProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  checkedIndex?: number;
  /** Multiple selection: the checked rows. Rows become checkbox items and
   *  contiguous runs share one merged background (see CheckboxGroup). */
  checkedIndices?: number[];
  /** Pins the panel's rows to one step of the size ladder (default 36px,
   *  compact 28px — see /tahoeui/size-and-shape). Omitted, they follow the surrounding
   *  SizeProvider. */
  size?: SizeVariant;
}

const Dropdown = forwardRef<HTMLDivElement, DropdownProps>(
  ({ children, checkedIndex, checkedIndices, size, className, ...props }, ref) => {
    const shape = usePopupShape();
    const containerRef = useRef<HTMLDivElement>(null);
    const hover = useFluidHover(containerRef, { isItemDisabled: isDisabledRow });
    const {
      activeStore,
      setActiveIndex,
      itemRects,
      handlers,
      registerItem,
    } = hover;

    const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

    const multiple = checkedIndices != null;
    const checkedRect =
      !multiple && checkedIndex != null ? itemRects[checkedIndex] : null;
    const focusRect = focusedIndex !== null ? itemRects[focusedIndex] : null;
    // Multiple: one merged block per contiguous run of checked rows.
    const runs = useSelectionRuns(checkedIndices ?? []);
    const blocks = useMergeSplitBlocks(runs, itemRects, shape.bgRadius);
    const panelCtx = useMemo(
      () => ({ registerItem, activeStore, checkedIndex, multiple, checkedIndices }),
      [registerItem, activeStore, checkedIndex, multiple, checkedIndices]
    );
    const panel = (
      <DropdownContext.Provider value={panelCtx}>
        <Elevated
          offset={2}
          shadowLevel={3}
          ref={(node) => {
            (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
            if (typeof ref === "function") ref(node);
            else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
          }}
          onMouseEnter={handlers.onMouseEnter}
          onMouseMove={handlers.onMouseMove}
          onMouseLeave={handlers.onMouseLeave}
          onClick={handlers.onClick}
          onFocus={(e) => {
            const indexAttr = (e.target as HTMLElement)
              .closest("[data-fluid-hover-index]")
              ?.getAttribute("data-fluid-hover-index");
            if (indexAttr != null) {
              const idx = Number(indexAttr);
              setActiveIndex(idx);
              setFocusedIndex(
                (e.target as HTMLElement).matches(":focus-visible") ? idx : null
              );
            }
          }}
          onBlur={(e) => {
            if (containerRef.current?.contains(e.relatedTarget as Node)) return;
            setFocusedIndex(null);
            setActiveIndex(null);
          }}
          onKeyDown={(e) => {
            const items = Array.from(
              containerRef.current?.querySelectorAll(
                '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
              ) ?? []
            ) as HTMLElement[];
            const currentIdx = items.indexOf(e.target as HTMLElement);
            if (currentIdx === -1) return;

            if (["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"].includes(e.key)) {
              e.preventDefault();
              const next = ["ArrowDown", "ArrowRight"].includes(e.key)
                ? (currentIdx + 1) % items.length
                : (currentIdx - 1 + items.length) % items.length;
              items[next].focus();
            } else if (e.key === "Home") {
              e.preventDefault();
              items[0]?.focus();
            } else if (e.key === "End") {
              e.preventDefault();
              items[items.length - 1]?.focus();
            }
          }}
          role="menu"
          className={cn(
            `relative flex flex-col gap-0.5 w-72 max-w-full ${shape.container} p-1 select-none`,
            className
          )}
          {...props}
        >
          {/* Selected backgrounds — merged runs in multiple mode */}
          {multiple && <SelectionBackgrounds blocks={blocks} />}

          {/* Selected background */}
          <AnimatePresence>
            {checkedRect && (
              <motion.div
                className={`absolute ${shape.bg} bg-active pointer-events-none`}
                initial={false}
                animate={{
                  top: checkedRect.top,
                  left: checkedRect.left,
                  width: checkedRect.width,
                  height: checkedRect.height,
                  opacity: 1,
                }}
                exit={{ opacity: 0, transition: spring.moderate.exit }}
                transition={{
                  ...spring.moderate,
                  opacity: { duration: 0.08 },
                }}
              />
            )}
          </AnimatePresence>

          {/* Hover background */}
          <FluidHoverHighlight
            hover={hover}
            className={shape.bg}
          />

          {/* Focus ring */}
          <AnimatePresence>
            {focusRect && (
              <motion.div
                className={`absolute ${shape.focusRing} pointer-events-none z-20 border border-[color:var(--focus-ring,#6B97FF)]`}
                initial={false}
                animate={{
                  left: focusRect.left - 2,
                  top: focusRect.top - 2,
                  width: focusRect.width + 4,
                  height: focusRect.height + 4,
                }}
                exit={{ opacity: 0, transition: spring.fast.exit }}
                transition={{
                  ...spring.fast,
                  opacity: { duration: 0.08 },
                }}
              />
            )}
          </AnimatePresence>

          {children}
        </Elevated>
      </DropdownContext.Provider>
    );

    // A size prop pins every row in the panel to one ladder step.
    return size ? <SizeProvider size={size}>{panel}</SizeProvider> : panel;
  }
);

Dropdown.displayName = "Dropdown";

// ---------------------------------------------------------------------------
// DropdownMenu (popup root)
//
// Built on UI SDK's Menu, which owns the trigger wiring, positioning,
// dismissal, roving highlight, typeahead, close-on-select, and what an agent
// can read and do. The menu opens in the browser's top layer, in place, so it
// needs no portal and keeps the theme around it. This layer adds the
// fluid-hover overlays.
// ---------------------------------------------------------------------------

/** What picking each radio row does, by its value in the primitive. */
const RadioRowsContext = createContext<RefObject<Map<string, (event?: Event) => void>> | null>(null);

function RadioRow({ value, disabled, label, closeOnClick, onActivate, element, children }: MenuItemRenderOptions) {
  const rows = useContext(RadioRowsContext);
  useEffect(() => {
    const map = rows?.current;
    map?.set(String(value), (event) => onActivate?.(event as never));
    return () => void map?.delete(String(value));
  });
  return (
    <Menu.MenuRadioItem value={String(value)} disabled={disabled} label={label} closeOnSelect={closeOnClick} render={element}>
      {children}
    </Menu.MenuRadioItem>
  );
}

/** A submenu sits inside its parent's popup, so its events bubble through the parent's handlers. */
const isOwnEvent = (e: { currentTarget: EventTarget; target: EventTarget }) =>
  (e.target as Element).closest?.('[role="menu"]') === e.currentTarget;

interface DropdownMenuContextValue {
  open: boolean;
  /** Set by DropdownSub: the content is a submenu. */
  sub: boolean;
  disabled?: boolean;
  /** Set on a menu, not on a submenu: opening and closing by hover. */
  hover?: MenuHover;
}

/** The strip between a trigger and its menu, which the pointer crosses on the way over. */
function inGap(a: DOMRect, b: DOMRect, x: number, y: number) {
  const across = a.bottom <= b.top || b.bottom <= a.top;
  const within = (at: number, from: number, to: number) => at >= from && at <= to;
  return across
    ? within(y, Math.min(a.bottom, b.bottom), Math.max(a.top, b.top)) && within(x, Math.min(a.left, b.left), Math.max(a.right, b.right))
    : within(x, Math.min(a.right, b.right), Math.max(a.left, b.left)) && within(y, Math.min(a.top, b.top), Math.max(a.bottom, b.bottom));
}

/** UI SDK's Menu opens on press only; this adds hover through its controller. */
function createMenuHover() {
  const controller = Menu.createMenuController();
  let opened = false;
  let closeDelay = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let trigger: HTMLElement | undefined;
  let popup: HTMLElement | undefined;
  let reader: HTMLElement | null = null;

  const clear = () => {
    clearTimeout(timer);
    document.removeEventListener("pointermove", watch);
  };
  const close = () => {
    if (!opened) return;
    // Rows take focus as the pointer passes over them. Give it back to where the reader was.
    const borrowed = popup?.contains(document.activeElement);
    controller.close();
    if (borrowed) reader?.focus({ preventScroll: true });
  };
  function watch(event: PointerEvent) {
    if (trigger && popup && inGap(trigger.getBoundingClientRect(), popup.getBoundingClientRect(), event.clientX, event.clientY)) return;
    clear();
    timer = setTimeout(close, closeDelay);
  }

  return {
    controller,
    clear,
    /** Hover opened the menu, and no press has pinned it since. */
    opened: () => opened,
    /** A press or a key in it pins the menu; closing resets it. */
    release: () => {
      opened = false;
    },
    enterTrigger(event: PointerEvent, element: HTMLElement, wait: { delay: number; closeDelay: number }) {
      if (event.pointerType === "touch") return;
      clear();
      trigger = element;
      closeDelay = wait.closeDelay;
      if (controller.isOpen()) return;
      timer = setTimeout(() => {
        opened = true;
        reader = document.activeElement as HTMLElement | null;
        // A menu opened by hover is a preview: focus stays where the reader left it.
        controller.open({ focus: "none" });
      }, wait.delay);
    },
    enterPopup(element: HTMLElement) {
      clear();
      popup = element;
    },
    leave(event: PointerEvent) {
      clear();
      if (event.pointerType === "touch" || !opened) return;
      document.addEventListener("pointermove", watch);
      watch(event);
    },
    /** The menu element, known before the pointer first reaches it. */
    setPopup(element: HTMLElement | null) {
      popup = element ?? undefined;
    },
  };
}
type MenuHover = ReturnType<typeof createMenuHover>;

const DropdownMenuContext = createContext<DropdownMenuContextValue | null>(null);

function useDropdownMenuContext() {
  const ctx = useContext(DropdownMenuContext);
  if (!ctx)
    throw new Error(
      "DropdownMenu compound components must be inside <DropdownMenu>"
    );
  return ctx;
}

interface DropdownMenuProps {
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  /** Pins trigger-side content and the portalled popup rows to one step of
   *  the size ladder (default 36px, compact 28px — see /tahoeui/size-and-shape).
   *  Omitted, they follow the surrounding SizeProvider. */
  size?: SizeVariant;
}

function DropdownMenu({
  children,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  disabled = false,
  size,
}: DropdownMenuProps) {
  const [open, setOpen] = useControllableOpen(openProp, defaultOpen, onOpenChange);
  const [hover] = useState(createMenuHover);
  useEffect(() => hover.clear, [hover]);
  // Only a pressed menu gets the shield: the pointer leaving a hover-opened one is what closes it.
  const [shielded, setShielded] = useState(!!openProp || defaultOpen);
  const ctx = useMemo(() => ({ open, sub: false, disabled, hover }), [open, disabled, hover]);

  // A size prop pins the whole compound to one ladder step.
  const root = (
    <DropdownMenuContext.Provider value={ctx}>
      {/* Non-modal: the page keeps scrolling and the popup follows its trigger. */}
      <Menu.Menu
        open={open}
        controller={hover.controller}
        onOpenChange={(next, details) => {
          hover.clear();
          // The first press on a menu that hover opened pins it.
          if (!next && hover.opened() && details.reason === "trigger-press") {
            hover.release();
            setShielded(true);
            details.cancel();
            return;
          }
          if (!next) hover.release();
          setShielded(next && !hover.opened());
          setOpen(next);
        }}
        modal={false}
      >
        {children}
      </Menu.Menu>
      <PopupShield open={open && shielded} />
    </DropdownMenuContext.Provider>
  );

  return size ? <SizeProvider size={size}>{root}</SizeProvider> : root;
}

DropdownMenu.displayName = "DropdownMenu";

// ---------------------------------------------------------------------------
// DropdownTrigger
//
// UI SDK's MenuTrigger under the library name. Composes via the `render`
// prop, so any element can be the trigger:
//
//   <DropdownTrigger render={<Button variant="secondary">Open</Button>} />
// ---------------------------------------------------------------------------

interface DropdownTriggerProps extends ComponentProps<typeof Menu.MenuTrigger> {
  /** Opens the menu when a mouse rests on the trigger and closes it once the pointer leaves the
   *  trigger and the menu. A press pins it open; touch and the keyboard open it as usual. */
  openOnHover?: boolean;
  /** With openOnHover: ms the pointer rests before the menu opens. */
  delay?: number;
  /** With openOnHover: ms before the menu closes once the pointer has left. */
  closeDelay?: number;
}

function DropdownTrigger({
  openOnHover = false,
  delay = 100,
  closeDelay = 0,
  onPointerEnter,
  onPointerLeave,
  ...props
}: DropdownTriggerProps) {
  const { disabled: menuDisabled, hover } = useDropdownMenuContext();
  const disabled = props.disabled ?? menuDisabled;
  return (
    <Menu.MenuTrigger
      {...props}
      disabled={disabled}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (openOnHover && !disabled) hover?.enterTrigger(event.nativeEvent, event.currentTarget, { delay, closeDelay });
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        if (openOnHover) hover?.leave(event.nativeEvent);
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// DropdownContent (popup panel)
//
// The popup carries the exact inline-panel visuals:
// Elevated surface, fluid-hover overlays, animated selected background,
// and animated focus ring. Children are wrapped in a Menu.RadioGroup so
// radio-style MenuItems (boolean `checked`) get correct aria-checked from
// `checkedIndex`.
// ---------------------------------------------------------------------------

type MenuPositionerProps = ComponentProps<typeof Menu.MenuContent>;

type LitBy = "open" | "pointer" | "keyboard";

interface DropdownContentProps {
  children: ReactNode;
  className?: string;
  /** Index of the checked item. Drives the animated selected background and
   *  the radio-group value announced to assistive tech. */
  checkedIndex?: number;
  /** Multiple selection: the checked rows. Rows become checkbox items that
   *  keep the menu open when toggled, and contiguous runs share one merged
   *  background (see CheckboxGroup). */
  checkedIndices?: number[];
  side?: MenuPositionerProps["side"];
  align?: MenuPositionerProps["align"];
  sideOffset?: number;
  /** Shift along the trigger edge, in px. */
  alignOffset?: number;
  /** Position against this instead of the trigger: an element, or a virtual
   *  element with getBoundingClientRect (a context menu at the pointer). */
  anchor?: MenuPositionerProps["anchor"];
}

const DropdownContent = forwardRef<HTMLDivElement, DropdownContentProps>(
  (
    {
      className,
      children,
      checkedIndex,
      checkedIndices,
      side,
      align = "start",
      sideOffset = 6,
      alignOffset = 0,
      anchor,
    },
    ref
  ) => {
    const shape = usePopupShape();
    const { open, sub, hover: menuHover } = useDropdownMenuContext();
    const radioRows = useRef(new Map<string, (event?: Event) => void>());
    const containerRef = useRef<HTMLDivElement>(null);

    const hover = useFluidHover(containerRef, { isItemDisabled: isDisabledRow });
    const {
      activeStore,
      setActiveIndex,
      itemRects,
      handlers,
      registerItem,
      remeasure,
    } = hover;

    // Submenus opened from these rows: their trigger stays lit while the
    // pointer crosses to them (see dropdown-sub.tsx).
    const submenus = useSubmenuHost(containerRef, hover, open);

    // An optional DropdownSearch child: typing on a focused row is
    // redirected into the field. (The field takes focus itself, a frame
    // after the primitive's own open autofocus.)
    const {
      host: searchHost,
      hasSearch,
      searchTakesFocus,
      searchMounted,
      onKeyDownCapture: redirectTypingToSearch,
    } = useDropdownSearchHost(open);

    // Open ready to act: focus the first enabled row (a mounted search field
    // takes focus itself instead). A frame after the primitive's own open
    // autofocus, which lands on the popup for pointer opens. Not for a
    // submenu: hovering its trigger must leave focus in the parent, and a
    // keyboard open already lands on its first row.
    useEffect(() => {
      // A menu opened by hover is a preview: focus stays where the reader left it.
      if (!open || sub || menuHover?.opened()) return;
      let inner: number | undefined;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => {
          if (hasSearch()) return;
          const container = containerRef.current;
          if (!container || container.contains(document.activeElement) && document.activeElement !== container) return;
          const first = container.querySelector<HTMLElement>(
            '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"]), [role="menuitemcheckbox"]:not([aria-disabled="true"])'
          );
          first?.focus();
        });
      });
      return () => {
        cancelAnimationFrame(outer);
        if (inner !== undefined) cancelAnimationFrame(inner);
      };
    }, [open, sub, hasSearch, menuHover]);

    // The popup keeps its rows registered between opens, so their rects
    // were taken while it was hidden: re-measure once it is open and laid out.
    useEffect(() => {
      if (!open) return;
      remeasure();
    }, [open, remeasure]);

    const multiple = checkedIndices != null;
    const checkedRect =
      !multiple && checkedIndex != null ? itemRects[checkedIndex] : null;
    // What lit the highlight: the open itself (its first-row focus), the
    // pointer, or the keyboard. The handlers read it as a ref: a key press
    // updates it before the focus it moves arrives, in the same event.
    // Each open starts over as "open".
    const litByRef = useRef<LitBy>("open");
    useEffect(() => {
      if (open) litByRef.current = "open";
    }, [open]);
    const markLitBy = (by: LitBy) => {
      litByRef.current = by;
    };
    // Multiple: one merged block per contiguous run of checked rows.
    const runs = useSelectionRuns(checkedIndices ?? []);
    const blocks = useMergeSplitBlocks(runs, open ? itemRects : [], shape.bgRadius);
    // The primitive owns the role, aria-checked, tabIndex, roving highlight,
    // typeahead and activation. Activation goes through its own callbacks, not
    // onClick, so a row an agent picks runs the same handler.
    const renderMenuItem = useCallback((options: MenuItemRenderOptions) => {
      const { radio, checkbox, checked, value, disabled, label, closeOnClick, onActivate, element, children } = options;
      if (checkbox)
        return (
          <Menu.MenuCheckboxItem
            value={String(value)}
            checked={!!checked}
            disabled={disabled}
            label={label}
            closeOnSelect={closeOnClick}
            onCheckedChange={(_, details) => onActivate?.(details.event as never)}
            render={element}
          >
            {children}
          </Menu.MenuCheckboxItem>
        );
      if (radio) return <RadioRow {...options} />;
      return (
        <Menu.MenuItem value={String(value)} disabled={disabled} label={label} closeOnSelect={closeOnClick} onSelect={(event) => onActivate?.(event as never)} render={element}>
          {children}
        </Menu.MenuItem>
      );
    }, []);

    const contentCtx = useMemo(
      () => ({
        registerItem,
        activeStore,
        checkedIndex,
        multiple,
        checkedIndices,
        inMenu: true,
        renderMenuItem,
        onSubmenuOpenChange: submenus.onSubmenuOpenChange,
      }),
      [
        registerItem,
        activeStore,
        checkedIndex,
        multiple,
        checkedIndices,
        renderMenuItem,
        submenus.onSubmenuOpenChange,
      ]
    );

    const Content = sub ? Menu.MenuSubContent : Menu.MenuContent;
    return (
            <DropdownContext.Provider value={contentCtx}>
            <DropdownSearchHostContext.Provider value={searchHost}>
              <Content
                side={side ?? (sub ? undefined : "bottom")}
                align={align}
                sideOffset={sideOffset}
                alignOffset={alignOffset}
                anchor={anchor}
                render={
                  <Elevated
                    offset={2}
                    shadowLevel={3}
                    ref={ref}
                  />
                }
                ref={menuHover?.setPopup}
                onPointerEnter={(e) => menuHover?.enterPopup(e.currentTarget)}
                onPointerLeave={(e) => menuHover?.leave(e.nativeEvent)}
                onKeyDownCapture={(e) => {
                  menuHover?.release();
                  if (!isOwnEvent(e)) return;
                  markLitBy("keyboard");
                  redirectTypingToSearch(e);
                }}
                onMouseEnter={(e) => {
                  if (!isOwnEvent(e)) return;
                  markLitBy("pointer");
                  submenus.onMouseEnter();
                }}
                onMouseMove={(e) => {
                  if (!isOwnEvent(e)) return;
                  markLitBy("pointer");
                  submenus.onMouseMove(e);
                }}
                onClick={(e) => {
                  if (isOwnEvent(e)) handlers.onClick(e);
                }}
                onMouseLeave={(e) => {
                  if (!isOwnEvent(e)) return;
                  submenus.onMouseLeave();
                }}
                onFocus={(e) => {
                  if (!isOwnEvent(e)) return;
                  const indexAttr = (e.target as HTMLElement)
                    .closest("[data-fluid-hover-index]")
                    ?.getAttribute("data-fluid-hover-index");
                  // Keyboard navigation moves the hover background only — no
                  // ring: in a menu the highlighted row is the focus indicator.
                  if (indexAttr != null) {
                    // With an autofocusing search field, the primitive's open
                    // autofocus lands on the first row a frame before the
                    // field takes over: that row stays unlit.
                    if (litByRef.current === "open" && searchTakesFocus()) return;
                    setActiveIndex(Number(indexAttr));
                  } else if (e.target !== e.currentTarget) {
                    // Focus moved to a non-row inside the popup, such as the
                    // search field: no row is highlighted any more. The field
                    // is a stop like a row, it just draws no background. The
                    // popup focusing itself (pointer leaving a row) doesn't
                    // count.
                    setActiveIndex(null);
                  }
                }}
                onBlur={(e) => {
                  if (!isOwnEvent(e)) return;
                  // The popup itself takes focus when the pointer leaves a row; only a
                  // departure from the whole popup ends the hover session.
                  if (e.currentTarget.contains(e.relatedTarget as Node))
                    return;
                  // Focus moving into an open submenu keeps its trigger lit.
                  if (submenus.holding()) return;
                  setActiveIndex(null);
                }}
                className={cn(
                  // min-w tracks the trigger. A submenu's anchor is a row, so it keeps its own
                  // narrower width instead.
                  "text-foreground transition-[opacity,scale,translate] ease-out data-ending-style:opacity-0 data-starting-style:opacity-0",
                  "origin-top data-ending-style:-translate-y-1 data-starting-style:-translate-y-1 data-[side=top]:origin-bottom data-[side=top]:data-ending-style:translate-y-1 data-[side=top]:data-starting-style:translate-y-1",
                  "data-[side=right]:origin-left data-[side=right]:data-ending-style:translate-y-0 data-[side=right]:data-starting-style:translate-y-0 data-[side=left]:origin-right data-[side=left]:data-ending-style:translate-y-0 data-[side=left]:data-starting-style:translate-y-0",
                  "duration-80 data-ending-style:duration-60 data-ending-style:scale-y-96 data-starting-style:scale-y-96",
                  `flex-col not-data-[closed]:flex data-[ending-style]:flex ${sub ? "w-56" : "w-72 min-w-[var(--anchor-width)]"} max-w-full max-h-[min(480px,var(--available-height))] overflow-hidden ${shape.container} select-none outline-none`,
                  className
                )}
              >
                {/* The list scrolls inside a ScrollArea; this wrapper is the rows'
                    offsetParent, so the overlays scroll with them. */}
                <ScrollArea className={popupScrollAreaClass} viewportClassName={cn(popupViewportClass, !searchMounted && "scroll-fade")}>
                  <div
                    ref={containerRef}
                    className="relative flex flex-col gap-0.5 p-1"
                  >
                {/* Selected backgrounds — merged runs in multiple mode */}
                {multiple && <SelectionBackgrounds blocks={blocks} />}

                {/* Selected background */}
                <AnimatePresence>
                  {checkedRect && (
                    <motion.div
                      className={`absolute ${shape.bg} bg-active pointer-events-none`}
                      initial={false}
                      animate={{
                        top: checkedRect.top,
                        left: checkedRect.left,
                        width: checkedRect.width,
                        height: checkedRect.height,
                        opacity: 1,
                      }}
                      exit={{ opacity: 0, transition: spring.moderate.exit }}
                      transition={{
                        ...spring.moderate,
                        opacity: { duration: 0.08 },
                      }}
                    />
                  )}
                </AnimatePresence>

                {/* Hover background */}
                <FluidHoverHighlight
                  hover={hover}
                  className={shape.bg}
                />

                {/* display: contents keeps items direct flex children of the
                    wrapper so fluid hover measurement and gap layout still work,
                    while the group provides the radio value context. */}
                <RadioRowsContext.Provider value={radioRows}>
                <Menu.MenuRadioGroup
                  value={checkedIndex == null ? null : String(checkedIndex)}
                  onValueChange={(value, details) => radioRows.current.get(value)?.(details.event)}
                  className="contents"
                >
                  {children}
                </Menu.MenuRadioGroup>
                </RadioRowsContext.Provider>
                  </div>
                </ScrollArea>
              </Content>
            </DropdownSearchHostContext.Provider>
            </DropdownContext.Provider>
    );
  }
);

DropdownContent.displayName = "DropdownContent";

// ---------------------------------------------------------------------------
// DropdownSub, DropdownSubTrigger, DropdownSubContent (submenus)
//
//   <DropdownSub>
//     <DropdownSubTrigger index={2} icon={Palette} label="Theme" />
//     <DropdownSubContent checkedIndex={theme}>
//       <MenuItem index={0} label="Light" checked={theme === 0} … />
//     </DropdownSubContent>
//   </DropdownSub>
//
// UI SDK's MenuSub owns hover-to-open, the safe area, →/← and Escape.
// DropdownSub gives its content its own open state,
// so DropdownSubContent is the same popup as DropdownContent, beside its
// trigger row instead of below a trigger. The trigger is a MenuItem with a
// trailing chevron, indexed among its parent's rows; the submenu's rows
// index from 0 again.
// ---------------------------------------------------------------------------

interface DropdownSubProps {
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function DropdownSub({
  children,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
}: DropdownSubProps) {
  const [open, setOpen] = useControllableOpen(openProp, defaultOpen, onOpenChange);
  const ctx = useMemo(() => ({ open, sub: true }), [open]);

  return (
    <DropdownMenuContext.Provider value={ctx}>
      <Menu.MenuSub open={open} onOpenChange={(next) => setOpen(next)}>
        {children}
      </Menu.MenuSub>
    </DropdownMenuContext.Provider>
  );
}

DropdownSub.displayName = "DropdownSub";

const DropdownSubTrigger = forwardRef<HTMLDivElement, DropdownSubTriggerProps>(
  ({ index, ...props }, ref) => {
    const parent = useDropdown();
    const { open } = useDropdownMenuContext();
    useReportSubmenu(parent.onSubmenuOpenChange, index, open);
    const lit = useFluidHoverSelect(parent.activeStore, (i) => i === index);

    // The row renders through the parent's MenuItem, wrapped in the submenu
    // trigger primitive instead of a plain item.
    const renderMenuItem = useCallback(
      ({ disabled, onActivate, element, children }: MenuItemRenderOptions) => (
        <Menu.MenuSubTrigger
          disabled={disabled}
          onClick={onActivate}
          render={element}
        >
          {children}
          <SubmenuChevron lit={lit} />
        </Menu.MenuSubTrigger>
      ),
      [lit]
    );
    const ctx = useMemo(() => ({ ...parent, renderMenuItem }), [parent, renderMenuItem]);

    return (
      <DropdownContext.Provider value={ctx}>
        <MenuItem ref={ref} index={index} {...props} />
      </DropdownContext.Provider>
    );
  }
);

DropdownSubTrigger.displayName = "DropdownSubTrigger";

type DropdownSubContentProps = Omit<DropdownContentProps, "side" | "align">;

/** The submenu popup: DropdownContent beside its trigger row, the first row level with the
 *  trigger. UI SDK opens it toward the reading direction's end. */
const DropdownSubContent = forwardRef<HTMLDivElement, DropdownSubContentProps>(
  ({ sideOffset = SUBMENU_SIDE_OFFSET, alignOffset = SUBMENU_ALIGN_OFFSET, ...props }, ref) => (
    <DropdownContent ref={ref} align="start" sideOffset={sideOffset} alignOffset={alignOffset} {...props} />
  )
);
DropdownSubContent.displayName = "DropdownSubContent";

// ---------------------------------------------------------------------------
// DropdownLabel
// ---------------------------------------------------------------------------

const DropdownLabel = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {
    // Group labels are the caption role of the type scale — see /tahoeui/size-and-shape.
    const compact = useSize().variant === "compact";
    return (
    <div
      ref={ref}
      className={cn(
        "px-2 py-1.5 shrink-0 text-muted-foreground",
        typeClass("caption", compact ? "compact" : "default"),
        className
      )}
      {...props}
    />
    );
  }
);

DropdownLabel.displayName = "DropdownLabel";

// ---------------------------------------------------------------------------
// DropdownSeparator
// ---------------------------------------------------------------------------

const DropdownSeparator = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    role="separator"
    className={cn("my-1 -mx-1 h-px shrink-0 bg-border/60", className)}
    {...props}
  />
));

DropdownSeparator.displayName = "DropdownSeparator";

export {
  Dropdown,
  DropdownLabel,
  DropdownSeparator,
  DropdownMenu,
  DropdownTrigger,
  DropdownContent,
  DropdownSub,
  DropdownSubTrigger,
  DropdownSubContent,
  DropdownSearch,
  DropdownEmpty,
};
// DropdownContextValue and MenuItemRenderOptions are already re-exported
// above next to their import — repeating them here is a duplicate-export
// build error.
export type {
  DropdownProps,
  DropdownMenuProps,
  DropdownTriggerProps,
  DropdownContentProps,
  DropdownSubProps,
  DropdownSubTriggerProps,
  DropdownSubContentProps,
  DropdownSearchProps,
};
export default Dropdown;

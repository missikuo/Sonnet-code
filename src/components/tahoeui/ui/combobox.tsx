"use client";
import {
  forwardRef,
  memo,
  useRef,
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useMemo,
  createContext,
  useContext,
  type ReactNode,
  type HTMLAttributes,
  type InputHTMLAttributes,
} from "react";
import { motion, AnimatePresence, animate, useMotionValue } from "motion/react";
import { checkPath, ChevronDown } from "../lib/icons";
import { cva, type VariantProps } from "class-variance-authority";
import { matchRanges } from "@ui-sdk/core/text-match";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { useIcons, type IconComponent } from "../lib/icon-context";
import { cn } from "../lib/utils";
import { spring } from "../lib/springs";
import {
  useFluidHover,
  useFluidHoverSelect,
  useRegisterFluidHoverItem,
  type FluidHoverActiveStore,
  type ItemRect,
} from "../hooks/use-fluid-hover";
import {
  useMergeSplitBlocks,
  useSelectionRuns,
  SelectionBackgrounds,
} from "../hooks/use-merge-split";
import { useShape, usePopupShape } from "../lib/shape-context";
import { SizeProvider, useSize, typeClass, type SizeVariant } from "../lib/size-context";
import { Elevated } from "../lib/elevated";
import {
  PopupShield,
  popupScrollAreaClass,
  popupViewportClass,
  isDisabledRow,
} from "../lib/popup";
import { ScrollArea } from "./scroll-area";
import { FluidHoverHighlight } from "./fluid-hover-highlight";

// ---------------------------------------------------------------------------
// Combobox
//
// A text field that filters a list as you type. Built on UI SDK's Combobox,
// which owns the filtering, the combobox/listbox ARIA wiring
// (aria-activedescendant — the input keeps focus while arrows move a
// highlight through the rows), positioning, dismissal, the hidden form
// input, and what an agent can read and set. The list opens in the browser's
// top layer, in place, so it needs no portal and keeps the theme around it.
// This layer adds the fluid-hover overlays and the animated checkmark — the
// same visuals as Select.
//
// Items are data: pass `items` to the root and render rows from the
// ComboboxList function child. String items are their own value and label;
// object items carry `{ value, label }` plus anything else you need.
// ---------------------------------------------------------------------------

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

type ComboboxItemData = string | { value: string; label: string };

function itemValue(item: ComboboxItemData): string {
  return typeof item === "string" ? item : item.value;
}

function itemLabel(item: ComboboxItemData): string {
  return typeof item === "string" ? item : item.label;
}

// The create row is one more item in the list the primitive filters and
// highlights, so Enter and the arrows reach it like any row. Its value carries
// the query it would create, behind a prefix no consumer's value has.
const CREATE = "\u0000create ";

function defaultCreateLabel(query: string): ReactNode {
  return `Create “${query}”`;
}

type ComboboxValue<Multiple extends boolean> = Multiple extends true
  ? string[]
  : string;

interface ComboboxContextValue {
  /** Selected values — one entry in single mode, any number in multiple. */
  values: string[];
  multiple: boolean;
  inputValue: string;
  open: boolean;
  /** The field (input group or chips container) the popup anchors to. */
  anchor: HTMLDivElement | null;
  setAnchor: (element: HTMLDivElement | null) => void;
  disabled: boolean;
  itemsByValue: Map<string, ComboboxItemData>;
  /** The create row's label for the current query; null while no row is
   *  offered. */
  createRow: ReactNode | null;
  /** `hideSelected` has emptied the list with nothing typed: every item is
   *  a chip already. */
  allSelected: boolean;
}

const ComboboxContext = createContext<ComboboxContextValue | null>(null);

/** The highlighted row and whether a keyboard/auto highlight put it there —
 *  pointer highlights are left to fluid hover. Kept by value: filtering moves
 *  a row without changing which one is highlighted. Its own context so a
 *  per-pointer highlight re-renders the list, not the field and every row. */
interface Highlight {
  value: string;
  keyboard: boolean;
}
const ComboboxHighlightContext = createContext<Highlight | null>(null);

function useComboboxContext() {
  const ctx = useContext(ComboboxContext);
  if (!ctx)
    throw new Error("Combobox compound components must be inside <Combobox>");
  return ctx;
}

// Content context for fluid hover
interface ComboboxContentContextValue {
  registerItem: (index: number, element: HTMLElement | null) => void;
  activeStore: FluidHoverActiveStore;
}

const ComboboxContentContext =
  createContext<ComboboxContentContextValue | null>(null);

// Each rendered row learns its index from the list, so consumers never
// number rows by hand.
const ComboboxItemIndexContext = createContext<number>(0);

// ---------------------------------------------------------------------------
// Combobox (root)
// ---------------------------------------------------------------------------

interface ComboboxProps<
  T extends ComboboxItemData = ComboboxItemData,
  Multiple extends boolean = false,
> {
  children: ReactNode;
  /** The options. Strings, or `{ value, label, … }` objects. */
  items: readonly T[];
  /** Select any number of items; pair with ComboboxChips for the field.
   *  Values become `string[]`. @default false */
  multiple?: Multiple;
  /** Selected value(s): a string ("" = none), or an array when `multiple`. */
  value?: ComboboxValue<Multiple>;
  defaultValue?: ComboboxValue<Multiple>;
  onValueChange?: (value: ComboboxValue<Multiple>) => void;
  /** Match an item against the typed query. Defaults to a case-insensitive
   *  "contains" on the label. */
  filter?: (item: T, query: string) => boolean;
  /** Offer a last row that creates what was typed, whenever the query
   *  matches no item's label exactly. Called with the trimmed query. Add the
   *  new item to `items` and return it to select it. */
  onCreate?: (query: string) => T | void;
  /** The create row's label. @default (query) => `Create “${query}”` */
  createLabel?: (query: string) => ReactNode;
  /** Multiple only: selected items leave the list, so it reads as what is
   *  left to add. The chips are then the only way to deselect.
   *  @default false */
  hideSelected?: boolean;
  disabled?: boolean;
  name?: string;
  required?: boolean;
  /** Pins field and popup to one step of the size ladder (default 36px,
   *  compact 28px — see /tahoeui/size-and-shape). Omitted, both follow the surrounding
   *  SizeProvider. */
  size?: SizeVariant;
}

function toValues(v: string | readonly string[] | undefined): string[] {
  if (v === undefined) return [];
  if (Array.isArray(v)) return v as string[];
  return v === "" ? [] : [v as string];
}

function Combobox<
  T extends ComboboxItemData = ComboboxItemData,
  Multiple extends boolean = false,
>({
  children,
  items,
  multiple,
  value,
  defaultValue,
  onValueChange,
  filter,
  onCreate,
  createLabel = defaultCreateLabel,
  hideSelected = false,
  disabled = false,
  name,
  required,
  size,
}: ComboboxProps<T, Multiple>) {
  const isMultiple = !!multiple;
  const [internalValues, setInternalValues] = useState<string[]>(() =>
    toValues(defaultValue)
  );
  const [inputValue, setInputValue] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  // Memoized on the prop identity: a string value is stable by nature and a
  // consumer's array is state, so the derived array (and everything keyed on
  // it) only changes when the selection does.
  const controlledValues = useMemo(() => toValues(value), [value]);
  const values = value !== undefined ? controlledValues : internalValues;

  // The query the primitive filters on: the trimmed input. In single mode
  // the field shows the selected label on open, which is an exact match, so
  // no create row appears until the user types past it.
  const query = inputValue.trim();
  const createItem = useMemo<ComboboxItemData | null>(() => {
    if (!onCreate || query === "") return null;
    const lower = query.toLocaleLowerCase();
    const exists = items.some((item) => itemLabel(item).toLocaleLowerCase() === lower);
    return exists ? null : { value: CREATE + query, label: query };
  }, [onCreate, query, items]);

  const itemsByValue = useMemo(() => {
    const map = new Map<string, ComboboxItemData>();
    for (const item of items) map.set(itemValue(item), item);
    // Rows hand the primitive the item they were rendered from; the create
    // row's carries the query it stands for.
    if (createItem) map.set(itemValue(createItem), createItem);
    return map;
  }, [items, createItem]);
  const labelOf = useCallback(
    (v: string) => {
      const item = itemsByValue.get(v);
      return item ? itemLabel(item) : v;
    },
    [itemsByValue]
  );

  // What the list shows: the items less the chips when `hideSelected`, plus
  // the create row last, so Enter picks a real match while one exists and
  // only creates once nothing matches.
  const hideChecked = hideSelected && isMultiple;
  const listItems = useMemo(() => {
    const visible = hideChecked ? items.filter((item) => !values.includes(itemValue(item))) : items;
    return [...visible, ...(createItem ? [createItem] : [])].map((item) => ({
      value: itemValue(item),
      label: itemLabel(item),
    }));
  }, [items, hideChecked, values, createItem]);
  const allSelected = hideChecked && query === "" && items.length > 0 && listItems.length === 0;

  // A pick on the create row is not a selection: it asks the consumer for
  // the item, and selects whatever comes back.
  const handleValueChange = (next: string[] | string | null) => {
    const picked = toValues(next ?? undefined);
    const created = picked.find((v) => v.startsWith(CREATE));
    let nextValues = picked.filter((v) => v !== created);
    if (created) {
      const made = onCreate?.(created.slice(CREATE.length));
      if (made != null) nextValues = [...nextValues, itemValue(made)];
      // Nothing to select: a single field keeps its pick.
      else if (!isMultiple) return;
    }
    if (value === undefined) setInternalValues(nextValues);
    onValueChange?.(
      (isMultiple ? nextValues : (nextValues[0] ?? "")) as ComboboxValue<Multiple>
    );
  };

  // The create row must survive the filter that hides every other miss.
  const filterFn = (row: { value: unknown; label: string }, q: string) => {
    if ((row.value as string).startsWith(CREATE)) return true;
    const item = itemsByValue.get(row.value as string);
    if (filter && item) return filter(item as T, q);
    return matchRanges(row.label, q, "contains").length > 0;
  };

  const createRow = createItem ? createLabel(query) : null;
  const ctx = useMemo(
    () => ({
      values,
      multiple: isMultiple,
      inputValue,
      open,
      anchor,
      setAnchor,
      disabled,
      itemsByValue,
      createRow,
      allSelected,
    }),
    [values, isMultiple, inputValue, open, anchor, disabled, itemsByValue, createRow, allSelected]
  );

  // A size prop pins the whole compound (field + portalled popup — React
  // context crosses portals) to one step of the ladder.
  const root = (
    <ComboboxContext.Provider value={ctx}>
    <ComboboxHighlightContext.Provider value={highlight}>
      <ComboboxPrimitive.Combobox<string, boolean>
        items={listItems}
        multiple={isMultiple}
        // Always controlled; "" (no selection) maps to null.
        value={isMultiple ? values : (values[0] ?? null)}
        onValueChange={handleValueChange}
        itemToLabel={labelOf}
        filter={filter || createItem ? filterFn : "contains"}
        open={open}
        onOpenChange={setOpen}
        onQueryChange={setInputValue}
        // The first row is highlighted the moment the list opens and follows
        // the query as it filters, so Enter always has a target.
        autoHighlight="always"
        onHighlight={(v, details) =>
          setHighlight(v === null ? null : { value: v, keyboard: !/^(pointer|mouse)/.test(details.event?.type ?? "") })
        }
        disabled={disabled}
        name={name}
        required={required}
        // Non-modal: the page keeps scrolling and the popup follows its field.
        modal={false}
      >
        {children}
      </ComboboxPrimitive.Combobox>
      {/* The field stays live under the open list: typing, chips, clear. */}
      <PopupShield open={open} anchor={anchorRef} />
    </ComboboxHighlightContext.Provider>
    </ComboboxContext.Provider>
  );

  return size ? <SizeProvider size={size}>{root}</SizeProvider> : root;
}

Combobox.displayName = "Combobox";

// ---------------------------------------------------------------------------
// ComboboxInput — the field: leading icon, text input, clear ✕, chevron.
// ---------------------------------------------------------------------------

const fieldVariants = cva(
  [
    "group flex items-center ring-1 cursor-text",
    // Listed, never `all`: the chips field springs its height, and size or
    // padding changes must snap instead of easing against that spring.
    "transition-[color,background-color,border-radius,box-shadow,opacity] duration-80",
    "data-[disabled]:opacity-50 data-[disabled]:pointer-events-none",
  ],
  {
    variants: {
      variant: {
        // Framed at rest; the fills step up on hover and focus like an
        // input field.
        bordered:
          "ring-border bg-transparent hover:bg-muted/50 focus-within:bg-card",
        // Invisible at rest — the InputGroup field ladder: muted fill +
        // ring on hover, card fill when focused.
        borderless:
          "ring-transparent bg-transparent hover:bg-muted/50 hover:ring-border focus-within:bg-card focus-within:ring-border",
      },
    },
    defaultVariants: {
      variant: "bordered",
    },
  }
);

// The clear and chevron buttons share one quiet style; they sit inside the
// field's ring so they need no frame of their own.
// Chips and the small buttons inside the field follow the shape: round for
// pill, 1px for sharp. Rounded keeps each class's own radius.
const chipRadius = { pill: "rounded-full", rounded: "rounded-md", sharp: "rounded-[1px]" };
const fieldButtonRadius = { pill: "rounded-full", rounded: "", sharp: "rounded-[1px]" };

const fieldButtonClass =
  "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-80 hover:text-foreground focus-visible:ring-1 focus-visible:ring-[color:var(--focus-ring,#6B97FF)] data-[disabled]:pointer-events-none";
// The clear ✕ is a real icon button: the hover fill says "press me", where
// the chevron beside it only decorates the field it belongs to.
const clearButtonClass = cn(
  fieldButtonClass,
  "hover:bg-hover active:bg-active transition-[color,background-color]"
);
// The clear target grows to the field's full height, and only 2px sideways so
// it never reaches the chevron across the gap.
const clearHitArea = (compact: boolean) =>
  cn("relative before:absolute before:-inset-x-0.5", compact ? "before:-inset-y-1" : "before:-inset-y-1.5");
// A chip's ✕ sits on the chip's own hover-tinted fill, so it steps up a notch.
// The 16/20px × grows by the chip's own 2px edge (a pseudo-element), so the
// target reaches the chip's full height without overlapping the next chip.
const chipRemoveClass = cn(
  fieldButtonClass,
  "relative rounded hover:bg-active before:absolute before:-inset-0.5"
);

interface ComboboxFieldProps
  extends Omit<
      InputHTMLAttributes<HTMLInputElement>,
      "size" | "value" | "defaultValue" | "onChange"
    >,
    VariantProps<typeof fieldVariants> {
  icon?: IconComponent;
  placeholder?: string;
  error?: string;
  /** Render a ✕ that clears the selection and query. Its slot is always
   *  reserved so the field never changes width. @default false */
  clearable?: boolean;
  /** Size override for the field alone. Prefer the `size` prop on <Combobox>
   *  (or a surrounding SizeProvider) so the popup matches. */
  size?: SizeVariant;
}

type ComboboxInputProps = ComboboxFieldProps;

/** The field is drawn around the input, so a press on its padding or icon goes to the input. */
function focusField(event: React.PointerEvent<HTMLDivElement>) {
  if ((event.target as HTMLElement).closest("input, button, [data-chip]")) return;
  event.preventDefault();
  event.currentTarget.querySelector("input")?.focus();
}

/** The trailing clear ✕ and chevron, shared by both fields. */
function FieldControls({
  clearable,
  compact,
  iconSize,
}: {
  clearable: boolean;
  compact: boolean;
  iconSize: number;
}) {
  const icons = useIcons();
  const XIcon = icons.x;
  const shape = useShape();
  return (
    <>
      {clearable && (
        // The primitive hides the button while there is nothing to clear; a
        // fixed slot keeps the field's width steady either way.
        <span className={cn("flex shrink-0 items-center justify-center", compact ? "size-5" : "size-6")}>
          <ComboboxPrimitive.ComboboxClear
            aria-label="Clear"
            className={cn(clearButtonClass, fieldButtonRadius[shape.variant], compact ? "size-5" : "size-6", clearHitArea(compact))}
          >
            <XIcon size={iconSize} strokeWidth={1.5} />
          </ComboboxPrimitive.ComboboxClear>
        </span>
      )}
      {/* Not a tab stop: the field itself opens on ArrowDown or typing. */}
      <ComboboxPrimitive.ComboboxTrigger
        aria-label="Open"
        tabIndex={-1}
        className={cn(fieldButtonClass, compact ? "size-5" : "size-6")}
      >
        <ChevronDown size={iconSize} className="transition-colors duration-80" />
      </ComboboxPrimitive.ComboboxTrigger>
    </>
  );
}

const ComboboxInput = forwardRef<HTMLInputElement, ComboboxInputProps>(
  (
    {
      className,
      variant,
      icon: Icon,
      placeholder = "Search…",
      error,
      clearable = false,
      size,
      ...props
    },
    ref
  ) => {
    const shape = useShape();
    const sizeClasses = useSize(size);
    const compact = sizeClasses.variant === "compact";
    const { setAnchor, disabled } = useComboboxContext();

    return (
      <div className="flex flex-col gap-1">
        {/* The group is the popup's anchor, so the list spans the whole
            field (icon to chevron), not just the text input. */}
        <div
          ref={setAnchor}
          onPointerDown={focusField}
          data-disabled={disabled || undefined}
          className={cn(
            fieldVariants({ variant }),
            sizeClasses.control,
            sizeClasses.gap,
            compact ? "px-2" : "px-2.5",
            compact ? "min-w-[128px]" : "min-w-[160px]",
            shape.input,
            error && "ring-destructive/50 hover:ring-destructive/50 focus-within:ring-destructive/50",
            className
          )}
        >
          {Icon && (
            <Icon
              size={sizeClasses.icon}
              strokeWidth={1.5}
              className="shrink-0 text-muted-foreground transition-[color,stroke-width] duration-80 group-focus-within:text-foreground group-focus-within:stroke-[2]"
            />
          )}
          <ComboboxPrimitive.ComboboxInput
            ref={ref}
            placeholder={placeholder}
            aria-invalid={!!error || undefined}
            className={cn(
              "min-w-0 flex-1 rounded-none bg-transparent text-foreground placeholder:text-muted-foreground outline-none font-[inherit]",
              sizeClasses.field,
              // The caret is as tall as the line box (Chrome, Safari); the
              // ladder's leading keeps it in proportion to the field.
              compact ? "leading-5" : "leading-6"
            )}
            {...props}
          />
          <FieldControls clearable={clearable} compact={compact} iconSize={sizeClasses.icon} />
        </div>
        {error && (
          <span className="text-[length:var(--fs-caption,12px)] leading-[var(--lh-caption,16px)] text-destructive pl-3">{error}</span>
        )}
      </div>
    );
  }
);

ComboboxInput.displayName = "ComboboxInput";

// ---------------------------------------------------------------------------
// ComboboxChips — the multiple-selection field: one chip per selected item
// ahead of the text input, wrapping onto new lines as they accumulate.
// Backspace in an empty input removes the last chip; ArrowLeft walks into
// the chips, where Backspace/Delete removes the focused one.
// ---------------------------------------------------------------------------

type ComboboxChipsProps = ComboboxFieldProps;

/** Springs the chips field's height to the measured chip row stack (plus
 *  `padY`, the field's vertical padding) as chips wrap and unwrap. The
 *  height lives in a MotionValue driving an inline style, and for a reason:
 *  the field must stay pinned at its old height through the reflow that
 *  wraps a chip, or its auto height lands on the new row before any spring
 *  can start and the growth snaps. First measure sets the pin; every later
 *  one springs it. Measured (offsetHeight + ResizeObserver), never
 *  `height: "auto"`: framer resolves "auto" from the element's *visual*
 *  (transformed) size, so under a scaled ancestor (the /demo card) the
 *  spring would overshoot. Layout metrics are transform-immune. */
function useChipRowHeight(padY: number) {
  const height = useMotionValue<number | "auto">("auto");
  const roRef = useRef<ResizeObserver | null>(null);
  const padRef = useRef(padY);
  useIsoLayoutEffect(() => {
    padRef.current = padY;
  });
  const measure = useCallback(
    (el: HTMLDivElement | null) => {
      roRef.current?.disconnect();
      roRef.current = null;
      if (!el) return;
      const measure = () => {
        if (el.offsetHeight <= 0) return;
        const target = el.offsetHeight + padRef.current;
        if (height.get() === "auto") height.set(target);
        else if (height.get() !== target) animate(height, target, spring.fast);
      };
      // The observer reports once on observing, before the next paint, so
      // mounting a field forces no layout of its own.
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      roRef.current = ro;
    },
    [height]
  );
  return { measure, height };
}

const ComboboxChips = forwardRef<HTMLInputElement, ComboboxChipsProps>(
  (
    {
      className,
      variant,
      icon: Icon,
      placeholder = "Search…",
      error,
      clearable = false,
      size,
      ...props
    },
    ref
  ) => {
    const icons = useIcons();
    const XIcon = icons.x;
    const shape = useShape();
    const sizeClasses = useSize(size);
    const compact = sizeClasses.variant === "compact";
    const { setAnchor, open, disabled, inputValue, values, itemsByValue } = useComboboxContext();
    const { measure: measureChipRows, height: chipRowsHeight } = useChipRowHeight(
      compact ? 8 : 12
    );

    return (
      <div className="flex flex-col gap-1">
        <ComboboxPrimitive.ComboboxChips
          ref={setAnchor}
          onPointerDown={focusField}
          // The field springs to the chip rows' measured height as they
          // wrap and unwrap, instead of snapping a row taller or shorter.
          render={<motion.div style={{ height: chipRowsHeight }} />}
          // Chips stamps no state attributes of its own; the field ladder
          // reads these.
          data-disabled={disabled || undefined}
          data-popup-open={open || undefined}
          className={cn(
            fieldVariants({ variant }),
            // Grows with its chips. Rows top-align (`items-start`) so the
            // icon and controls hold the first line while chips wrap; the
            // vertical padding is exactly what centers one 24px (20px
            // compact) row inside the ladder height.
            "!items-start",
            compact ? "min-h-7 py-1" : "min-h-9 py-1.5",
            sizeClasses.gap,
            compact ? "px-2" : "px-2.5",
            compact ? "min-w-[128px]" : "min-w-[160px]",
            shape.input,
            error && "ring-destructive/50 hover:ring-destructive/50 focus-within:ring-destructive/50",
            className
          )}
        >
          {Icon && (
            // A row-height box keeps the icon centered on the first line.
            <span className={cn("flex shrink-0 items-center", compact ? "h-5" : "h-6")}>
              <Icon
                size={sizeClasses.icon}
                strokeWidth={1.5}
                className="shrink-0 text-muted-foreground transition-[color,stroke-width] duration-80 group-focus-within:text-foreground group-focus-within:stroke-[2]"
              />
            </span>
          )}
          <div
            ref={measureChipRows}
            className={cn(
              "relative flex min-w-0 flex-1 flex-wrap items-center gap-1",
              // A chip leads the field: the row pulls left so the chip sits
              // an even distance from every edge. The offset lives here, not
              // on the container's padding, so it can never be eased against
              // the chip's spring and drag the caret with it; the row snaps
              // instead, in the same frame as the chip. An icon keeps the full inset — it leads,
              // not the chip.
              !Icon && values.length > 0 && "-ml-1"
            )}
          >
                  {/* Chips pop in and out on the fast tier and slide into
                      their new slots; an exiting chip is inert while it
                      fades, since the primitive has already dropped it.
                      popLayout lifts the exiting chip out of the flow at
                      once, so the field reflows immediately rather than
                      after the fade. */}
                  <AnimatePresence initial={false} mode="popLayout">
                    {values.map((value) => {
                      const item = itemsByValue.get(value);
                      const label = item ? itemLabel(item) : value;
                      return (
                        <motion.span
                          key={value}
                          layout
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.9, pointerEvents: "none", transition: spring.fast.exit }}
                          transition={spring.fast}
                          // Grow from the left edge, where the typed text
                          // just was — not from the middle of the chip.
                          style={{ originX: 0 }}
                          className="inline-flex max-w-full shrink-0"
                        >
                          <ComboboxPrimitive.ComboboxChip
                            value={value}
                            data-chip
                            aria-label={label}
                            className={cn(
                              "inline-flex max-w-full shrink-0 items-center gap-0.5 bg-hover pl-2 pr-0.5 text-foreground outline-none",
                              chipRadius[shape.variant],
                              "focus-visible:ring-1 focus-visible:ring-[color:var(--focus-ring,#6B97FF)]",
                              compact ? "h-5" : "h-6",
                              typeClass("caption", compact ? "compact" : "default")
                            )}
                          >
                            <span className="truncate">{label}</span>
                            <ComboboxPrimitive.ComboboxChipRemove
                              aria-label={`Remove ${label}`}
                              className={cn(chipRemoveClass, fieldButtonRadius[shape.variant], compact ? "size-4" : "size-5")}
                            >
                              <XIcon size={compact ? 10 : 12} strokeWidth={2} />
                            </ComboboxPrimitive.ComboboxChipRemove>
                          </ComboboxPrimitive.ComboboxChip>
                        </motion.span>
                      );
                    })}
                  </AnimatePresence>
                  {/* The field sizes to what is typed (`size` is the
                      intrinsic width; flex-auto grows it across the rest
                      of its row) so it stays beside the chips while it
                      fits and wraps only once the text no longer does.
                      It never animates: chips slide, the field snaps.
                      Animating it read as the placeholder sliding in from
                      the right when the last chip went. */}
                  <span className="flex min-w-6 flex-auto">
                    <ComboboxPrimitive.ComboboxInput
                      ref={ref}
                      size={Math.max(1, inputValue.length + 1)}
                      placeholder={values.length ? undefined : placeholder}
                      aria-invalid={!!error || undefined}
                      className={cn(
                        "w-full min-w-0 rounded-none bg-transparent text-foreground placeholder:text-muted-foreground outline-none font-[inherit]",
                        sizeClasses.field,
                        // Line box = row height, so the caret spans the chip
                        // row. After the role: cn() keeps the later leading.
                        compact ? "h-5 leading-5" : "h-6 leading-6"
                      )}
                      {...props}
                    />
                  </span>
          </div>
          <FieldControls clearable={clearable} compact={compact} iconSize={sizeClasses.icon} />
        </ComboboxPrimitive.ComboboxChips>
        {error && (
          <span className="text-[length:var(--fs-caption,12px)] leading-[var(--lh-caption,16px)] text-destructive pl-3">{error}</span>
        )}
      </div>
    );
  }
);

ComboboxChips.displayName = "ComboboxChips";

// ---------------------------------------------------------------------------
// ComboboxContent — the popup surface. Holds ComboboxEmpty and ComboboxList.
// ---------------------------------------------------------------------------

type ContentProps = React.ComponentProps<typeof ComboboxPrimitive.ComboboxContent>;

interface ComboboxContentProps {
  className?: string;
  children: ReactNode;
  side?: ContentProps["side"];
  align?: ContentProps["align"];
  sideOffset?: number;
}

const ComboboxContent = forwardRef<HTMLDivElement, ComboboxContentProps>(
  ({ className, children, side = "bottom", align = "start", sideOffset = 6 }, ref) => {
    const { anchor } = useComboboxContext();
    const shape = usePopupShape();

    return (
      <ComboboxPrimitive.ComboboxContent
        // The whole field (input group or chips container) is the anchor, so
        // the list spans it edge to edge.
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={sideOffset}
        render={<Elevated offset={2} shadowLevel={3} ref={ref} />}
        className={cn(
          "text-foreground transition-[opacity,scale,translate] ease-out data-ending-style:opacity-0 data-starting-style:opacity-0",
          "origin-top data-ending-style:-translate-y-1 data-starting-style:-translate-y-1 data-[side=top]:origin-bottom data-[side=top]:data-ending-style:translate-y-1 data-[side=top]:data-starting-style:translate-y-1",
          "duration-80 data-ending-style:duration-60 data-ending-style:scale-y-96 data-starting-style:scale-y-96",
          // min-w tracks the field via --anchor-width; the list inside owns
          // padding and scrolling.
          `flex-col not-data-[closed]:flex data-[ending-style]:flex min-w-[var(--anchor-width)] max-h-[min(300px,var(--available-height))] overflow-hidden ${shape.container} select-none outline-none`,
          className
        )}
      >
        {children}
      </ComboboxPrimitive.ComboboxContent>
    );
  }
);

ComboboxContent.displayName = "ComboboxContent";

// ---------------------------------------------------------------------------
// ComboboxList — renders a row per matching item, carrying the fluid hover
// hover overlays and the animated selected background / focus ring.
// ---------------------------------------------------------------------------

interface ComboboxListProps {
  className?: string;
  /** Render one row per matching item: `(item, index) => <ComboboxItem …/>`. */
  children: (item: ComboboxItemData, index: number) => ReactNode;
}

const ComboboxList = forwardRef<HTMLDivElement, ComboboxListProps>(
  ({ className, children }, ref) => {
    const { open, values, multiple, inputValue, createRow, itemsByValue } = useComboboxContext();
    const highlight = useContext(ComboboxHighlightContext);
    const icons = useIcons();
    const PlusIcon = icons.plus;
    const shape = usePopupShape();
    const containerRef = useRef<HTMLDivElement>(null);

    const hover = useFluidHover(containerRef, { isItemDisabled: isDisabledRow });
    const {
      activeStore,
      setActiveIndex,
      itemRects,
      isMeasured,
      handlers,
      registerItem,
      remeasure,
    } = hover;

    // Checked rows by index — one in single mode, any number in multiple.
    const [checkedIndices, setCheckedIndices] = useState<number[]>([]);

    // Fresh rects once per open — the popup keeps its rows registered while
    // it sits hidden between opens, so registration alone never triggers a
    // pass on reopen. Filtering re-registers rows, which the hook coalesces
    // into its own measurement.
    useEffect(() => {
      if (!open) return;
      remeasure();
      // The chosen row is in view when the list opens. Set on the viewport:
      // scrollIntoView would also move the page.
      const frame = requestAnimationFrame(() => {
        const row = containerRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
        const viewport = row?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
        if (row && viewport) viewport.scrollTop = Math.max(0, row.offsetTop + row.offsetHeight + 4 - viewport.clientHeight);
      });
      return () => cancelAnimationFrame(frame);
    }, [open, remeasure]);

    // Typing re-filters the rows underneath the overlays, and those frames
    // must snap, not glide — an overlay springing to wherever its row LANDED
    // reads as the list smearing on every keystroke. The primitive filters
    // internally, so the query is the reflow signal (picks don't change it,
    // keeping multiple mode's merge/split glide). The flag arms on the
    // query's render and holds until the rects measured from the new row
    // set land — measurement coalesces on a rAF, one render behind.
    // `armedRects` holds the rects of the old row set while armed; the flag
    // clears a frame after rects from the new row set have rendered.
    const [reflow, setReflow] = useState<{
      query: string;
      armedRects: ItemRect[] | null;
    }>(() => ({ query: inputValue, armedRects: null }));
    if (reflow.query !== inputValue) {
      setReflow({ query: inputValue, armedRects: itemRects });
    }
    const reflowSnap = reflow.armedRects !== null;
    const reflowLanded = reflow.armedRects !== null && itemRects !== reflow.armedRects;
    useEffect(() => {
      if (!reflowLanded) return;
      const armed = reflow.armedRects;
      const frame = requestAnimationFrame(() =>
        setReflow((r) => (r.armedRects === armed ? { ...r, armedRects: null } : r))
      );
      return () => cancelAnimationFrame(frame);
    }, [reflowLanded, reflow.armedRects]);

    // Detect the checked rows. Their indices shift as the query filters the
    // list, so the typed value is a dependency too.
    useEffect(() => {
      if (!open) return;
      // Double rAF: first waits for React commit, second for layout
      let inner: number;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => {
          const container = containerRef.current;
          if (container) {
            const rows = Array.from(
              container.querySelectorAll("[data-fluid-hover-index]")
            ) as HTMLElement[];
            const next: number[] = [];
            rows.forEach((el, i) => {
              if (values.includes(el.getAttribute("data-value") ?? "")) next.push(i);
            });
            setCheckedIndices(next);
          }
        });
      });
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
      };
    }, [open, values, inputValue]);

    // Reset every overlay index as the close begins (during the render that
    // closes it), so the reopen doesn't spring an overlay from a stale row.
    const [overlaysOpen, setOverlaysOpen] = useState(open);
    if (overlaysOpen !== open) {
      setOverlaysOpen(open);
      if (!open) {
        setCheckedIndices([]);
        setActiveIndex(null);
      }
    }

    // Overlays read rects only once the hook reports the row set fully
    // measured — positioning one from an incomplete pass mounts it at the
    // wrong row, and the correcting pass then springs it across the list.
    // Single mode glides ONE marker between rows (a value change springs it
    // to the picked row). Multiple mode paints one block per contiguous run
    // of checked rows — merging and splitting like CheckboxGroup as picks
    // bridge or break a run.
    const checkedRect =
      isMeasured && !multiple && checkedIndices.length > 0
        ? itemRects[checkedIndices[0]]
        : null;
    const runs = useSelectionRuns(multiple ? checkedIndices : []);
    const blocks = useMergeSplitBlocks(
      runs,
      isMeasured && open ? itemRects : [],
      shape.bgRadius
    );

    const contentCtx = useMemo(
      () => ({ registerItem, activeStore }),
      [registerItem, activeStore]
    );

    // No matches keeps the popup at the height the last matches gave it, so
    // ComboboxEmpty sits where the rows were and the popup doesn't jump on
    // each keystroke into and out of an empty query. Watching the rows
    // themselves catches every filter pass; the observer fires before paint.
    useIsoLayoutEffect(() => {
      const list = containerRef.current;
      const surface = list?.closest<HTMLElement>('[data-slot="scroll-area"]')?.parentElement;
      if (!list || !surface) return;
      let shownHeight = 0;
      const sync = () => {
        if (list.querySelector('[role="option"]')) {
          surface.style.minHeight = "";
          shownHeight = surface.offsetHeight;
        } else if (shownHeight) {
          surface.style.minHeight = `${shownHeight}px`;
        }
      };
      sync();
      const observer = new MutationObserver(sync);
      observer.observe(list, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        surface.style.minHeight = "";
      };
    }, []);

    return (
      <ComboboxContentContext.Provider value={contentCtx}>
        {/* With no options the list gives up its flex-1, so the free height
            the floor holds goes to ComboboxEmpty's my-auto and centers it. */}
        <ScrollArea
          className={cn(popupScrollAreaClass, "[&:not(:has([role=option]))]:flex-none")}
          viewportClassName={cn(popupViewportClass, "scroll-fade")}
        >
        <ComboboxPrimitive.ComboboxList
          ref={(node: HTMLDivElement | null) => {
            (containerRef as React.MutableRefObject<HTMLDivElement | null>).current =
              node;
            if (typeof ref === "function") ref(node);
            else if (ref)
              (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
          }}
          onMouseEnter={handlers.onMouseEnter}
          onMouseMove={handlers.onMouseMove}
          onMouseLeave={handlers.onMouseLeave}
          onClick={handlers.onClick}
          className={cn(
            // The list is the overlays' offsetParent, so rows and overlays
            // scroll together inside the ScrollArea. Padding collapses when
            // the list is empty (ComboboxEmpty takes over).
            "relative flex flex-col gap-0.5 p-1 outline-none data-[empty]:p-0",
            className
          )}
        >
          {(state) => (
          <>
          {/* The three overlays are torn down as the close begins rather
              than exit-animated: an overlay still mounted when the popup
              reopens is one AnimatePresence re-adopts under its old key and
              animates from the row it had before. */}
          {/* Selected background */}
          {open && multiple && (
            <SelectionBackgrounds
              blocks={reflowSnap ? blocks.map((b) => ({ ...b, instant: true })) : blocks}
            />
          )}
          {open && !multiple && (
            <AnimatePresence>
              {checkedRect && (
                <motion.div
                  key="checked"
                  aria-hidden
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
                  transition={
                    reflowSnap
                      ? { duration: 0 }
                      : { ...spring.moderate, opacity: { duration: 0.08 } }
                  }
                />
              )}
            </AnimatePresence>
          )}

          {/* Hover background. Snaps (no travel) while a filter reflow is
              moving the rows underneath. */}
          {open && (
            <FluidHoverHighlight
              hover={hover}
              className={shape.bg}
              transition={reflowSnap ? false : undefined}
            />
          )}

          <HighlightedRow items={state.items as { value: string }[]} highlight={highlight} setActiveIndex={setActiveIndex} />
          {(state.items as { value: string }[]).map(({ value }, index) => (
            <ComboboxItemIndexContext.Provider key={value} value={index}>
              {/* The create row is the list's, not the consumer's: it
                  reads the label from the root and picks like any row. */}
              {value.startsWith(CREATE) ? (
                <ComboboxItem value={value} icon={PlusIcon}>
                  {createRow}
                </ComboboxItem>
              ) : (
                children(itemsByValue.get(value)!, index)
              )}
            </ComboboxItemIndexContext.Provider>
          ))}
          </>
          )}
        </ComboboxPrimitive.ComboboxList>
        </ScrollArea>
      </ComboboxContentContext.Provider>
    );
  }
);

ComboboxList.displayName = "ComboboxList";

/** A keyboard (or auto) highlight drives the hover background — the only
 *  indicator: the row Enter would pick reads like the row the pointer would
 *  pick, with no ring. A dropped highlight takes the background with it. */
function HighlightedRow({
  items,
  highlight,
  setActiveIndex,
}: {
  items: { value: string }[];
  highlight: Highlight | null;
  setActiveIndex: (index: number | null) => void;
}) {
  const index = highlight ? items.findIndex((item) => item.value === highlight.value) : -1;
  const pointer = highlight?.keyboard === false;
  useEffect(() => {
    if (!pointer) setActiveIndex(index === -1 ? null : index);
  }, [pointer, index, setActiveIndex]);
  return null;
}

// ---------------------------------------------------------------------------
// ComboboxItem
// ---------------------------------------------------------------------------

interface ComboboxItemProps extends HTMLAttributes<HTMLDivElement> {
  icon?: IconComponent;
  /** The item's value — a string item itself, or an object item's `value`. */
  value: string;
  disabled?: boolean;
}

// Memoized: the list re-renders on every highlight change (it reads the
// highlight context) and builds its rows inline, so without memo every row
// would render again per pointer move. Rows read their own lit state from
// the fluid hover store.
const ComboboxItem = memo(forwardRef<HTMLDivElement, ComboboxItemProps>(
  ({ className, children, icon: Icon, value, disabled = false, ...props }, ref) => {
    const comboboxCtx = useComboboxContext();
    const contentCtx = useContext(ComboboxContentContext);
    const index = useContext(ComboboxItemIndexContext);
    const internalRef = useRef<HTMLDivElement>(null);
    const shape = usePopupShape();
    const sizeClasses = useSize();
    const compact = sizeClasses.variant === "compact";

    // Register with fluid hover. Depends on the (stable) registerItem
    // rather than the content context, which is rebuilt on every activeIndex
    // change.
    const registerItem = contentCtx?.registerItem;
    useRegisterFluidHoverItem(registerItem, index, internalRef);

    const isActive = useFluidHoverSelect(contentCtx?.activeStore, (i) => i === index);
    const isChecked = comboboxCtx.values.includes(value);
    const item = comboboxCtx.itemsByValue.get(value);

    return (
      <ComboboxPrimitive.ComboboxItem
        value={value}
        label={item && itemLabel(item)}
        disabled={disabled}
        render={
          <div
            ref={(node: HTMLDivElement | null) => {
              (internalRef as React.MutableRefObject<HTMLDivElement | null>).current =
                node;
              if (typeof ref === "function") ref(node);
              else if (ref)
                (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
            }}
            data-fluid-hover-index={index}
            data-value={value}
            className={cn(
              // Fixed height so the text-box trim on the label doesn't
              // shrink the row; shrink-0 because the list is a max-height
              // flex column.
              `relative z-10 flex ${sizeClasses.control} shrink-0 items-center ${sizeClasses.gap} ${shape.item} ${sizeClasses.itemPx} ${sizeClasses.text} cursor-pointer outline-none select-none`,
              "transition-[color] duration-80",
              isActive || isChecked ? "text-foreground" : "text-muted-foreground",
              disabled && "opacity-50 pointer-events-none",
              className
            )}
            {...props}
          />
        }
      >
        {Icon && (
          <Icon
            size={sizeClasses.icon}
            strokeWidth={isActive || isChecked ? 2 : 1.5}
            className="shrink-0 transition-[color,stroke-width] duration-80"
          />
        )}

        {/* py-1/-my-1 keeps truncate's overflow:hidden from clipping
            ascenders/descenders outside the trimmed box. */}
        <span className="flex-1 min-w-0 truncate [text-box:trim-both_cap_alphabetic] py-1 -my-1">
          {children}
        </span>

        {/* Always-rendered fixed slot so the check appearing/disappearing
            never changes the row's intrinsic width. */}
        <span
          aria-hidden
          className={cn("shrink-0", compact ? "w-3.5 h-3.5" : "w-4 h-4")}
        >
          {/* initial={false}: a row checked at mount shows the finished
              check instead of drawing it, so default selections don't
              animate on page load. */}
          <AnimatePresence initial={false}>
            {isChecked && (
              <motion.svg
                key="check"
                width={sizeClasses.icon}
                height={sizeClasses.icon}
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={4 / 3}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-foreground"
                initial={{ opacity: 1 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 1 }}
              >
                <motion.path
                  d={checkPath}
                  initial={{ pathLength: 0 }}
                  animate={{
                    pathLength: 1,
                    transition: { duration: 0.08, ease: "easeOut" },
                  }}
                  exit={{
                    pathLength: 0,
                    transition: { duration: 0.04, ease: "easeIn" },
                  }}
                />
              </motion.svg>
            )}
          </AnimatePresence>
        </span>
      </ComboboxPrimitive.ComboboxItem>
    );
  }
));

ComboboxItem.displayName = "ComboboxItem";

// ---------------------------------------------------------------------------
// ComboboxEmpty — shown in place of the list when nothing matches.
// ---------------------------------------------------------------------------

interface ComboboxEmptyProps extends HTMLAttributes<HTMLDivElement> {
  /** Shown instead of the children when `hideSelected` has emptied the
   *  list with nothing typed: every item is a chip already. */
  allSelected?: ReactNode;
}

const ComboboxEmpty = forwardRef<HTMLDivElement, ComboboxEmptyProps>(
  ({ className, children, allSelected, ...props }, ref) => {
    const sizeClasses = useSize();
    const ctx = useComboboxContext();
    return (
      // It stays mounted as a live region, so the padding is gated on having
      // content.
      <ComboboxPrimitive.ComboboxEmpty
        ref={ref}
        className={cn(
          "my-auto px-3 text-center text-muted-foreground [&:not(:empty)]:py-6",
          sizeClasses.text,
          className
        )}
        {...props}
      >
        {ctx.allSelected && allSelected !== undefined ? allSelected : children}
      </ComboboxPrimitive.ComboboxEmpty>
    );
  }
);

ComboboxEmpty.displayName = "ComboboxEmpty";

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export {
  Combobox,
  ComboboxInput,
  ComboboxChips,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
  fieldVariants as comboboxFieldVariants,
};

export type {
  ComboboxItemData,
  ComboboxValue,
  ComboboxProps,
  ComboboxInputProps,
  ComboboxChipsProps,
  ComboboxContentProps,
  ComboboxListProps,
  ComboboxItemProps,
  ComboboxEmptyProps,
};

"use client";
import {
  Children,
  useEffect,
  useRef,
  useState,
  createContext,
  useContext,
  forwardRef,
  isValidElement,
  type ReactNode,
  type HTMLAttributes,
  type RefObject,
} from "react";
import { motion, AnimatePresence } from "motion/react";
import { RadioGroup as RadioGroupPrimitive, Radio as RadioPrimitive } from "@ui-sdk/react/radio";
import { cn } from "../lib/utils";
import { spring } from "../lib/springs";
import { fontWeights } from "../lib/font-weight";
import { useFluidHover, useRegisterFluidHoverItem } from "../hooks/use-fluid-hover";
import { useShape } from "../lib/shape-context";
import { SizeProvider, useSize, type SizeVariant } from "../lib/size-context";
import { FluidHoverHighlight } from "./fluid-hover-highlight";

// ---------------------------------------------------------------------------
// RadioGroup is a vertical list of RadioItem rows sharing one fluid hover
// scope. The group paints everything that spans rows: one selected background
// that springs from the old row to the new one, the hover highlight, and one
// focus ring that springs between rows. Each row is UI SDK's
// Radio. Selection takes one of three APIs: `value` +
// `onValueChange` on the group, `selectedIndex` on the group, or `selected` +
// `onSelect` per item.
// ---------------------------------------------------------------------------

interface RadioGroupContextValue {
  registerItem: (index: number, element: HTMLElement | null) => void;
  activeIndex: number | null;
  selectedIndex: number | null;
  selectedValue?: string;
  onValueChange?: (value: string) => void;
  /** What picking each row does, by its key in the primitive. */
  selectRow: RefObject<Map<string, () => void>>;
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null);

function useRadioGroupContext() {
  const ctx = useContext(RadioGroupContext);
  if (!ctx) throw new Error("useRadioGroup must be used within a RadioGroup");
  return ctx;
}

interface RadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> {
  children: ReactNode;
  selectedIndex?: number;
  value?: string;
  onValueChange?: (value: string) => void;
  /** Pins the group's rows to one step of the size ladder (default 36px,
   *  compact 28px). Omitted, it follows the surrounding
   *  SizeProvider. */
  size?: SizeVariant;
}

const RadioGroup = forwardRef<HTMLDivElement, RadioGroupProps>(
  ({ children, selectedIndex, value, onValueChange, size, className, ...props }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const selectRow = useRef(new Map<string, () => void>());
    const rows = Children.toArray(children)
      .filter(isValidElement)
      .map((child) => child.props as { value?: string; index?: number; selected?: boolean });
    const rowKeys = rows.map((row, i) => row.value ?? String(row.index ?? i));
    const hover = useFluidHover(containerRef);
    const {
      activeIndex,
      setActiveIndex,
      itemRects,
      handlers,
      registerItem,
    } = hover;

    const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
    // -1 when nothing matches, which hides the selected background.
    const resolvedSelectedIndex =
      value !== undefined ? rows.findIndex((row) => row.value === value) : selectedIndex ?? -1;
    // The checked row for the primitive, whichever of the three APIs says it.
    const checkedRow = resolvedSelectedIndex >= 0 ? resolvedSelectedIndex : rows.findIndex((row) => row.selected);

    const focusRect = focusedIndex !== null ? itemRects[focusedIndex] : null;
    const selectedRect =
      resolvedSelectedIndex >= 0 ? itemRects[resolvedSelectedIndex] : null;
    const shape = useShape();

    const content = (
      <div
        ref={(node) => {
          (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }}
        onMouseEnter={handlers.onMouseEnter}
        onMouseMove={handlers.onMouseMove}
        onMouseLeave={handlers.onMouseLeave}
        onClick={handlers.onClick}
        // Focus drives the same activeIndex as hover, so the highlight, the
        // border and the label color follow the keyboard too. The focus ring
        // shows for keyboard focus only, never after a click.
        onFocus={(e) => {
          const indexAttr = (e.target as HTMLElement)
            .closest("[data-fluid-hover-index]")
            ?.getAttribute("data-fluid-hover-index");
          if (indexAttr != null) {
            const idx = Number(indexAttr);
            setActiveIndex(idx);
            setFocusedIndex((e.target as HTMLElement).matches(":focus-visible") ? idx : null);
          }
        }}
        onBlur={(e) => {
          // Don't clear hover when focus moves to another item within the group
          if (containerRef.current?.contains(e.relatedTarget as Node)) return;
          setFocusedIndex(null);
          setActiveIndex(null);
        }}
        onKeyDown={(e) => {
          // UI SDK moves and selects with the arrows; Home and End are ours.
          if (e.key !== "Home" && e.key !== "End") return;
          const items = containerRef.current?.querySelectorAll<HTMLElement>("[data-fluid-hover-index]");
          const row = items?.[e.key === "Home" ? 0 : items.length - 1];
          if (!row) return;
          e.preventDefault();
          row.focus();
          row.click();
        }}
        // select-none keeps rapid clicks on rows from selecting the label text.
        className={cn(
          "relative flex flex-col gap-0.5 w-72 max-w-full select-none",
          className
        )}
        {...props}
      >
        {/* Selected background */}
        {/* One shared background springs (spring.moderate) from the old row to
            the new one instead of each row fading its own in and out.
            initial={false} places it without animating on first render. */}
        {selectedRect && (
          <motion.div
            className={`absolute ${shape.bg} bg-active pointer-events-none`}
            initial={false}
            animate={{
              top: selectedRect.top,
              left: selectedRect.left,
              width: selectedRect.width,
              height: selectedRect.height,
              opacity: 1,
            }}
            transition={{
              ...spring.moderate,
              opacity: { duration: 0.08 },
            }}
          />
        )}

        {/* Hover background */}
        <FluidHoverHighlight
          hover={hover}
          className={shape.bg}
        />

        {/* Focus ring */}
        {/* One shared ring springs between rows on spring.fast. It sits 2px
            outside the row and shape.focusRing is the row radius + 2px, so
            the corners stay concentric; z-20 lifts it above the rows. */}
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
      </div>
    );

    const group = (
      <RadioGroupContext.Provider
        value={{
          registerItem,
          activeIndex,
          selectedIndex: resolvedSelectedIndex >= 0 ? resolvedSelectedIndex : null,
          selectedValue: value,
          onValueChange,
          selectRow,
        }}
      >
        {/* render merges the primitive onto the container itself, so no
            wrapper sits between the group and its rows. */}
        <RadioGroupPrimitive
          value={rowKeys[checkedRow] ?? null}
          onValueChange={(key) => key !== null && selectRow.current.get(key)?.()}
          render={content}
        />
      </RadioGroupContext.Provider>
    );
    // A size prop pins every row in the group to one ladder step.
    return size ? <SizeProvider size={size}>{group}</SizeProvider> : group;
  }
);

RadioGroup.displayName = "RadioGroup";

interface RadioItemProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  index: number;
  selected?: boolean;
  onSelect?: () => void;
  value?: string;
}

const RadioItem = forwardRef<HTMLDivElement, RadioItemProps>(
  ({ label, index, selected, onSelect, value, className, ...props }, ref) => {
    const internalRef = useRef<HTMLDivElement>(null);
    const {
      registerItem,
      activeIndex,
      selectedIndex,
      selectedValue,
      onValueChange,
      selectRow,
    } = useRadioGroupContext();

    useRegisterFluidHoverItem(registerItem, index, internalRef);

    const isActive = activeIndex === index;
    const shape = useShape();
    const sizeClasses = useSize();
    const compact = sizeClasses.variant === "compact";
    // Value equality decides when both the item and the group have a value;
    // otherwise the item's own `selected` wins over the group's selectedIndex.
    const isSelected =
      value !== undefined && selectedValue !== undefined
        ? selectedValue === value
        : selected ?? selectedIndex === index;

    // Value mode reports through the group's onValueChange, index and per-item
    // modes through onSelect; both fire when both are wired.
    const handleSelect = () => {
      if (value !== undefined) {
        onValueChange?.(value);
      }
      onSelect?.();
    };

    const rowValue = value ?? String(index);
    // The group reports the picked row; the row knows what picking it means.
    useEffect(() => {
      const rows = selectRow.current;
      rows.set(rowValue, handleSelect);
      return () => void rows.delete(rowValue);
    });

    return (
      // The row itself is the radio: it takes focus, carries the state and the
      // name, and is what an agent operates.
      <RadioPrimitive
        value={rowValue}
        aria-label={label}
        data-fluid-hover-index={index}
        render={<div ref={(node) => {
          (internalRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }} {...props} />}
        className={cn(
          // A floor, not a fixed height: one line sits on the ladder's control
          // height (the padding alone stays under it, so the text-box trim on
          // the label can't shrink the row), and a long label wraps and grows
          // the row instead of spilling into the next one.
          `relative z-10 flex ${compact ? "min-h-7 py-2" : "min-h-9 py-3"} items-center ${sizeClasses.gap} ${shape.item} ${sizeClasses.px} cursor-pointer outline-none`,
          className
        )}
      >
        {/* Radio circle */}
        <div
          className={cn(
            "relative shrink-0",
            compact ? "w-[14px] h-[14px]" : "w-[16px] h-[16px]"
          )}
        >
          {/* Border */}
          {/* Selected: the border turns transparent and the dot alone marks
              the state. Unselected: hover or focus darkens it from border to
              neutral-400 (neutral-500 dark) over 80ms. */}
          <div
            className={cn(
              "absolute inset-0 rounded-full border-solid transition-[border-color] duration-80",
              isSelected
                ? "border-[1.5px] border-transparent"
                : isActive
                ? "border-[1.5px] border-neutral-400 dark:border-neutral-500"
                : "border-[1.5px] border-border"
            )}
          />
          {/* Dot */}
          {/* Pops in on spring.fast from scale 0.3 and opacity 0, and shrinks
              back out over 0.04s. */}
          {/* initial={false}: a row selected at mount shows the dot at
              full size instead of popping it in, so default selections
              don't animate on page load. */}
          <AnimatePresence initial={false}>
            {isSelected && (
              <motion.div
                className="absolute inset-0 flex items-center justify-center"
                initial={{
                  opacity: 0,
                  scale: 0.3,
                }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.3, transition: { duration: 0.04 } }}
                transition={spring.fast}
              >
                <div
                  className={cn(
                    "rounded-full bg-foreground",
                    compact ? "w-[7px] h-[7px]" : "w-[8px] h-[8px]"
                  )}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Label */}
        {/* Both stacked spans carry the text-box trim so the invisible bold
            sizer and the visible label keep identical boxes. */}
        <span className={cn("inline-grid min-w-0 [overflow-wrap:anywhere]", sizeClasses.text)}>
          {/* Always semibold, so the grid cell is sized for the heaviest
              weight and the row never shifts when the label gains weight. */}
          <span
            className="col-start-1 row-start-1 invisible [text-box:trim-both_cap_alphabetic]"
            style={{ fontVariationSettings: fontWeights.semibold }}
            aria-hidden="true"
          >
            {label}
          </span>
          {/* Weight changes only when selected ('wght' 400 → 550), so weight
              marks state; color goes muted → foreground when selected, hovered
              or focused. Both transition over 80ms. */}
          <span
            className={cn(
              "col-start-1 row-start-1 transition-[color,font-variation-settings] duration-80 [text-box:trim-both_cap_alphabetic]",
              isSelected || isActive
                ? "text-foreground"
                : "text-muted-foreground"
            )}
            style={{
              fontVariationSettings: isSelected
                ? fontWeights.semibold
                : fontWeights.normal,
            }}
          >
            {label}
          </span>
        </span>

      </RadioPrimitive>
    );
  }
);

RadioItem.displayName = "RadioItem";

export { RadioGroup, RadioItem };
export default RadioGroup;

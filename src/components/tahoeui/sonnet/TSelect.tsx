/**
 * Tahoe UI 实验：原生 <select> 的替身，写法不变（value / onChange / <option>），画成 Tahoe 的 Select。
 */
import { Children, isValidElement, type ReactNode, type ChangeEvent } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../ui/select";

interface Option {
  value: string;
  label: string;
  disabled: boolean;
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

export function TSelect({
  value,
  onChange,
  children,
  className,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const options: Option[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child) || child.type !== "option") return;
    const p = child.props as { value?: string; disabled?: boolean; children?: ReactNode };
    options.push({ value: String(p.value ?? ""), label: textOf(p.children), disabled: Boolean(p.disabled) });
  });
  // 原生 select 里 value="" 的那项是占位（如「选择轮次」），Tahoe 里当作 placeholder
  const placeholder = options.find((o) => o.value === "")?.label;
  const items = options.filter((o) => o.value !== "");
  return (
    <Select
      size="compact"
      value={value || undefined}
      onValueChange={(next) => onChange({ target: { value: next }, currentTarget: { value: next } } as unknown as ChangeEvent<HTMLSelectElement>)}
    >
      <SelectTrigger aria-label={ariaLabel} placeholder={placeholder} className={className} />
      <SelectContent>
        {items.map((o, index) => (
          <SelectItem key={o.value} index={index} value={o.value} disabled={o.disabled}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

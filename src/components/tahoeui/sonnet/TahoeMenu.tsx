/**
 * Tahoe UI 实验（方向 B）：普通菜单和带搜索的菜单直接用 Tahoe Dropdown。
 * 菜单由 Sonnet 在任意元素（或右键时的光标位置）上打开，没有固定的触发按钮，
 * 所以这里用受控的 DropdownMenu + DropdownContent 的 anchor 定位；键盘、悬停滑动高亮、点外面关闭都交给 Tahoe。
 * 模型选择器和权限选择器内容特殊，仍由 components/ui/Menu.tsx 渲染。
 */
import { useState } from "react";
import type { MenuEntry } from "../../../features/context";
import { DropdownContent, DropdownEmpty, DropdownLabel, DropdownMenu, DropdownSearch, DropdownSeparator } from "../ui/dropdown";
import { MenuItem } from "../ui/menu-item";

type Anchor = HTMLElement | { getBoundingClientRect: () => DOMRect };

function filterEntries(entries: MenuEntry[], query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return entries;
  const rows: MenuEntry[] = [];
  let heading: MenuEntry | undefined;
  let shown = false;
  for (const entry of entries) {
    if (entry.separator) continue;
    if (entry.heading) {
      heading = entry;
      shown = false;
      continue;
    }
    if (!`${heading?.label ?? ""} ${entry.label}`.toLowerCase().includes(term)) continue;
    if (heading && !shown) rows.push(heading);
    shown = true;
    rows.push(entry);
  }
  return rows;
}

export function TahoeMenu({
  entries,
  anchor,
  onClose,
  onChoose,
}: {
  entries: MenuEntry[];
  anchor: Anchor;
  onClose: () => void;
  onChoose: (entry: MenuEntry) => void;
}) {
  const placeholder = entries[0]?.searchPlaceholder;
  const [query, setQuery] = useState("");
  const shown = placeholder ? filterEntries(entries, query) : entries;
  const hasChecks = shown.some((entry) => entry.checked !== undefined && !entry.heading && !entry.separator);

  let index = 0;
  const checkedIndices: number[] = [];
  const rows = shown.map((entry, i) => {
    if (entry.separator) return <DropdownSeparator key={`s-${i}`} />;
    if (entry.heading) return <DropdownLabel key={`h-${i}`}>{entry.label}</DropdownLabel>;
    const at = index++;
    if (entry.checked) checkedIndices.push(at);
    return (
      <MenuItem
        key={`i-${i}-${entry.label}`}
        index={at}
        label={entry.label}
        leading={entry.icon}
        checked={entry.checked !== undefined ? Boolean(entry.checked) : undefined}
        disabled={entry.disabled}
        destructive={entry.danger}
        shortcut={entry.hint && (!entry.checked || entry.account) ? entry.hint : undefined}
        closeOnClick
        onSelect={() => onChoose(entry)}
      />
    );
  });

  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()} size="compact">
      <DropdownContent anchor={anchor} checkedIndices={hasChecks ? checkedIndices : undefined}>
        {placeholder && <DropdownSearch value={query} onValueChange={setQuery} placeholder={placeholder} aria-label={placeholder} />}
        {rows}
        {placeholder && index === 0 && <DropdownEmpty>没有匹配的项</DropdownEmpty>}
      </DropdownContent>
    </DropdownMenu>
  );
}

import { TInput } from "../tahoeui/sonnet/controls";
import { MenuHeading, MenuRow } from "../tahoeui/sonnet/MenuSurface";
import { useRef, useState } from "react";
import type { MenuEntry } from "../../features/context";

/**
 * 带搜索的通用选择器（分支选择等）：首项带 searchPlaceholder 时由 Menu 渲染。
 * 模型选择不走这里，见 ModelPicker。
 */
export function Picker({
  entries,
  choose,
}: {
  entries: MenuEntry[];
  choose: (entry: MenuEntry) => void;
  onError?: (error: unknown) => void;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const rows: MenuEntry[] = [];
  let heading: MenuEntry | undefined;
  let shown = false;
  for (const entry of entries) {
    if (entry.heading) {
      heading = entry;
      shown = false;
      continue;
    }
    if (
      term &&
      !`${heading?.label ?? ""} ${entry.label}`.toLowerCase().includes(term)
    )
      continue;
    if (heading && !shown) rows.push(heading);
    shown = true;
    rows.push(entry);
  }
  // Tahoe UI 实验：搜索框用 Tahoe Input，行和小标题用 Tahoe 菜单行（面板由 Menu.tsx 的 Tahoe 浮层给）
  return (
    <div className="choice-picker">
      <div className="choice-panel">
        <TInput
          type="search"
          size="compact"
          placeholder={entries[0].searchPlaceholder}
          aria-label={entries[0].searchPlaceholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            list.current?.scrollTo(0, 0);
          }}
        />
        <div className="choice-list" ref={list}>
          {!rows.length && <MenuHeading>没有匹配项</MenuHeading>}
          {rows.map((entry, index) =>
            entry.heading ? (
              <MenuHeading key={index} gap={index > 0}>
                {entry.label}
              </MenuHeading>
            ) : (
              <div className="choice-row" key={index}>
                <MenuRow
                  role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                  checked={entry.checked}
                  disabled={entry.disabled}
                  icon={entry.icon}
                  label={entry.label}
                  hint={entry.hint}
                  onClick={() => choose(entry)}
                />
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

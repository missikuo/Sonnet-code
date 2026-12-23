import { useRef, useState } from "react";
import type { MenuEntry } from "../../features/context";
import { Icon } from "../visual";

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
  return (
    <div className="choice-picker">
      <div className="choice-panel">
        <label>
          <Icon name="search" size={14} />
          <input
            type="search"
            placeholder={entries[0].searchPlaceholder}
            aria-label={entries[0].searchPlaceholder}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              list.current?.scrollTo(0, 0);
            }}
          />
        </label>
        <div className="choice-list" ref={list}>
          {!rows.length && <div className="mh">没有匹配项</div>}
          {rows.map((entry, index) =>
            entry.heading ? (
              <div key={index} className="mh">
                {entry.label}
              </div>
            ) : (
              <div className="choice-row" key={index}>
                <button
                  className="mi"
                  role={
                    entry.checked === undefined
                      ? "menuitem"
                      : "menuitemcheckbox"
                  }
                  aria-checked={entry.checked}
                  disabled={entry.disabled}
                  data-tip={entry.label}
                  onClick={() => choose(entry)}
                >
                  {entry.icon}
                  <span>{entry.label}</span>
                  <small>{entry.hint}</small>
                  {entry.checked && <Icon name="check" size={13} />}
                </button>
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

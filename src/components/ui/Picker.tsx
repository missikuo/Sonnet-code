import { useRef, useState } from "react";
import type { MenuEntry } from "../../features/context";
import { Icon } from "../visual";

const storageKey = "sonnet.favoriteModels";
function favorites() {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(ids))
      return new Set<string>(ids.filter((id) => typeof id === "string"));
  } catch {
    /* 存储不可用时仍可在本次选择中收藏 */
  }
  return new Set<string>();
}

export function Picker({
  entries,
  choose,
  onError,
}: {
  entries: MenuEntry[];
  choose: (entry: MenuEntry) => void;
  onError?: (error: unknown) => void;
}) {
  const groups = entries.filter((entry) => entry.providerGroup);
  const [active, setActive] = useState<string | undefined>();
  const [saved, setSaved] = useState(favorites);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const rows: MenuEntry[] = [];
  let heading: MenuEntry | undefined;
  let shown = false;
  for (const entry of entries) {
    if (entry.heading && (!groups.length || entry.providerGroup)) {
      heading = entry;
      shown = false;
      continue;
    }
    if (groups.length && !entry.modelKey && !entry.heading) continue;
    if (term) {
      if (
        !`${heading?.label ?? ""} ${entry.label} ${entry.modelKey ?? ""}`
          .toLowerCase()
          .includes(term)
      )
        continue;
    } else if (
      active === "favorites"
        ? !saved.has(entry.modelKey ?? "")
        : active && active !== heading?.providerGroup?.id
    )
      continue;
    if (heading && !shown) rows.push(heading);
    shown = true;
    rows.push(entry);
  }
  const selectGroup = (id?: string) => {
    setActive(id);
    setQuery("");
    list.current?.scrollTo(0, 0);
    search.current?.focus();
  };
  const toggle = (key: string) => {
    const next = new Set(saved);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSaved(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch (err) {
      onError?.(err);
    }
  };
  const footer = groups.length ? entries.at(-1) : null;
  return (
    <div className="choice-picker">
      {groups.length > 0 && (
        <div className="choice-rail">
          <button
            aria-label="全部模型"
            data-tip="全部模型"
            aria-pressed={!term && !active}
            onClick={() => selectGroup()}
          >
            <Icon name="layers" size={16} />
          </button>
          <button
            aria-label="收藏的模型"
            data-tip="收藏的模型"
            aria-pressed={!term && active === "favorites"}
            onClick={() => selectGroup("favorites")}
          >
            ★
          </button>
          {groups.map((entry) => {
            const group = entry.providerGroup!;
            return (
              <button
                key={group.id}
                aria-label={group.name}
                data-tip={group.name}
                aria-pressed={!term && active === group.id}
                onClick={() => selectGroup(group.id)}
              >
                {entry.icon}
              </button>
            );
          })}
        </div>
      )}
      <div className="choice-panel">
        <label>
          <Icon name="search" size={14} />
          <input
            ref={search}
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
          {!rows.length && (
            <div className="mh">
              {!term && active === "favorites"
                ? "点击模型旁的星标即可收藏"
                : "没有匹配项"}
            </div>
          )}
          {rows.map((entry, index) =>
            entry.heading ? (
              <div key={index} className="mh">
                {entry.label}
              </div>
            ) : (
              <div className="choice-row" key={entry.modelKey ?? index}>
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
                {entry.modelKey && (
                  <button
                    className="choice-star"
                    aria-label={`${saved.has(entry.modelKey) ? "取消收藏" : "收藏"} ${entry.label}`}
                    aria-pressed={saved.has(entry.modelKey)}
                    onClick={() => toggle(entry.modelKey!)}
                  >
                    {saved.has(entry.modelKey) ? "★" : "☆"}
                  </button>
                )}
              </div>
            ),
          )}
        </div>
        {footer && (
          <button
            className="mi choice-footer"
            role="menuitem"
            onClick={() => choose(footer)}
          >
            {footer.icon}
            {footer.label}
          </button>
        )}
      </div>
    </div>
  );
}

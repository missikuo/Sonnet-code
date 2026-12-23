import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../visual";
import { Segmented } from "./Segmented";

/**
 * 模型选择器（Codex 式）：一个紧凑浮层，由 Menu 渲染（MenuEntry.modelPicker）。
 * - 顶部无边框搜索框，下方一条细分隔线；输入即过滤，↑/↓/Enter 在结果里移动 / 选择，焦点始终留在搜索框；
 * - 每个基础模型一行（推理档位不再拆成多行），按账号分组，组标题右侧只显示一次剩余额度；
 * - 推理强度是底部单独一行分段控件，切换不关闭浮层；选模型关闭浮层；
 * - 底部一行「管理提供方…」。
 * 数据全部由调用方构造（Composer），这里只负责呈现与键盘交互。
 */
export interface ModelPickerEffort {
  value: string;
  /** 分段里的短标签（Low / Medium / High …） */
  label: string;
  /** 完整中文名，用作提示 */
  title: string;
}

export interface ModelPickerItem {
  /** 唯一键：`账号 id:基础模型` */
  key: string;
  label: string;
  logo: ReactNode;
  /** 一行灰色说明（只放真实数据，如上下文窗口） */
  description?: string;
  disabled?: boolean;
  /** 不可选的原因（提示里显示） */
  reason?: string;
  /** 当前选中的模型 */
  selected: boolean;
  /** 该模型支持的推理档位（为空则不显示推理强度行） */
  efforts: ModelPickerEffort[];
  /** 当前档位（仅 selected 有意义）；null = 使用模型默认 */
  effort: string | null;
  /** 档位可以回到「默认」（档位写在模型名里的提供方不行） */
  allowDefault: boolean;
  pick: () => void | Promise<unknown>;
  setEffort?: (effort: string | null) => void | Promise<unknown>;
}

export interface ModelPickerSection {
  id: string;
  label: string;
  /** 剩余额度百分比；null = 未知（不显示） */
  quota: number | null;
  /** 额度档位：low / mid / ""（决定颜色） */
  quotaLevel?: string;
  /** 整个账号不可用的原因（组标题提示） */
  reason?: string;
  items: ModelPickerItem[];
  /** 没有模型时显示的说明 */
  empty?: string;
}

export interface ModelPickerData {
  placeholder: string;
  sections: ModelPickerSection[];
  /** 最近使用（最多 3 个），搜索时不显示 */
  recent: ModelPickerItem[];
  manageLabel: string;
  manage: () => void | Promise<unknown>;
}

interface Row {
  item: ModelPickerItem;
  id: string;
}

const matches = (term: string, ...parts: (string | undefined)[]) =>
  parts.filter(Boolean).join(" ").toLowerCase().includes(term);

export function ModelPicker({
  data,
  choose,
  onError,
}: {
  data: ModelPickerData;
  /** 选中后关闭浮层并执行 run（Menu 提供） */
  choose: (run: () => void | Promise<unknown>) => void;
  onError?: (error: unknown) => void;
}) {
  const uid = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<number>(-1);
  // 推理强度乐观更新：切换后浮层不关，立即显示新档位（真实值随快照回流）
  const [effortOverride, setEffortOverride] = useState<{ key: string; value: string | null } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();

  const view = useMemo(() => {
    const rows: Row[] = [];
    const blocks: { id: string; label: string; section?: ModelPickerSection; rows: Row[]; empty?: string }[] = [];
    const push = (blockId: string, item: ModelPickerItem) => {
      const row = { item, id: `${uid}-${blockId}-${item.key}` };
      rows.push(row);
      return row;
    };
    if (!term && data.recent.length) {
      blocks.push({ id: "recent", label: "最近使用", rows: data.recent.map((item) => push("recent", item)) });
    }
    for (const section of data.sections) {
      const sectionHit = term && matches(term, section.label);
      const items = term ? section.items.filter((item) => sectionHit || matches(term, item.label, item.description)) : section.items;
      if (term && !items.length) continue;
      blocks.push({
        id: section.id,
        label: section.label,
        section,
        rows: items.map((item) => push(section.id, item)),
        empty: items.length ? undefined : section.empty,
      });
    }
    return { rows, blocks };
  }, [data, term, uid]);

  const enabled = view.rows.map((row, index) => (row.item.disabled ? -1 : index)).filter((index) => index >= 0);
  const selectedRow = view.rows.findIndex((row) => row.item.selected);
  const selected = selectedRow >= 0 ? view.rows[selectedRow].item : data.sections.flatMap((s) => s.items).find((item) => item.selected);

  // 打开时 / 过滤后：高亮当前模型（没有搜索时）或第一个可选结果
  useEffect(() => {
    setActive(term ? (enabled[0] ?? -1) : selectedRow >= 0 && !view.rows[selectedRow].item.disabled ? selectedRow : (enabled[0] ?? -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  useEffect(() => {
    if (active < 0) return;
    document.getElementById(view.rows[active]?.id ?? "")?.scrollIntoView({ block: "nearest" });
  }, [active, view.rows]);

  const move = (delta: number) => {
    if (!enabled.length) return;
    const at = enabled.indexOf(active);
    const next = at < 0 ? (delta > 0 ? 0 : enabled.length - 1) : (at + delta + enabled.length) % enabled.length;
    setActive(enabled[next]);
  };

  const pick = (item: ModelPickerItem) => {
    if (item.disabled) return;
    choose(item.pick);
  };

  const effortValue = selected && effortOverride?.key === selected.key ? effortOverride.value : selected?.effort ?? null;
  const setEffort = (value: string | null) => {
    if (!selected?.setEffort || value === effortValue) return;
    setEffortOverride({ key: selected.key, value });
    void Promise.resolve()
      .then(() => selected.setEffort?.(value))
      .catch((error: unknown) => {
        setEffortOverride(null);
        onError?.(error);
      });
  };

  const renderRow = ({ item, id }: Row, index: number) => (
    <div
      key={id}
      id={id}
      role="option"
      className="mp-row"
      aria-selected={item.selected}
      aria-disabled={item.disabled || undefined}
      data-active={index === active || undefined}
      data-tip={item.disabled ? item.reason : undefined}
      onMouseMove={() => {
        if (!item.disabled && index !== active) setActive(index);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => pick(item)}
    >
      <span className="mp-logo">{item.logo}</span>
      <span className="mp-text">
        <span className="mp-name">{item.label}</span>
        {item.description ? <span className="mp-desc">{item.description}</span> : null}
      </span>
      {item.selected ? <Icon name="check" size={13} className="mp-check" /> : null}
    </div>
  );

  // 只有一个档位且不能回到默认（档位写在模型名里）：没得选，只显示文字，不画只有一格的分段控件
  const fixedEffort = selected && selected.efforts.length === 1 && !selected.allowDefault ? selected.efforts[0] : null;
  let rowIndex = 0;
  const listId = `${uid}-list`;
  return (
    <div
      className="model-picker"
      onKeyDown={(event) => {
        // 类型即搜索：焦点在分段控件 / 底栏时直接打字，回到搜索框继续输入
        if (event.target === search.current || event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key.length === 1 && event.key !== " ") search.current?.focus();
      }}
    >
      <label className="mp-search">
        <span className="mp-logo">
          <Icon name="search" size={14} />
        </span>
        <input
          ref={search}
          type="search"
          placeholder={data.placeholder}
          aria-label={data.placeholder}
          aria-controls={listId}
          aria-activedescendant={active >= 0 ? view.rows[active]?.id : undefined}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            list.current?.scrollTo(0, 0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const row = view.rows[active] ?? view.rows[enabled[0]];
              if (row) pick(row.item);
            }
          }}
        />
      </label>
      <div className="mp-list" id={listId} role="listbox" aria-label="模型" ref={list}>
        {!view.rows.length && !view.blocks.some((block) => block.empty) ? <div className="mp-empty">没有匹配的模型</div> : null}
        {view.blocks.map((block) => (
          <div key={block.id} role="group" aria-label={block.label} className="mp-group">
            <div className="mp-sec" aria-hidden="true" data-tip={block.section?.reason}>
              <span className="mp-sec-name">{block.label}</span>
              {block.section && block.section.quota !== null ? (
                <span className={`mp-quota ${block.section.quota === 0 ? "out" : block.section.quotaLevel ?? ""}`.trim()}>
                  剩余 {block.section.quota}%
                </span>
              ) : null}
            </div>
            {block.empty ? <div className="mp-empty">{block.empty}</div> : null}
            {block.rows.map((row) => renderRow(row, rowIndex++))}
          </div>
        ))}
      </div>
      {/* 推理强度跟着当前模型走：搜索结果里看不到当前模型时先收起，免得像是在调结果里的模型 */}
      {selected && selected.efforts.length > 0 && (!term || selectedRow >= 0) ? (
        <div className="mp-effort">
          <div className="mp-effort-head">
            <span>推理强度</span>
            {fixedEffort ? (
              <span className="mp-effort-default" data-tip={`${fixedEffort.title} · ${fixedEffort.value}`}>
                {fixedEffort.label}
              </span>
            ) : effortValue === null ? (
              <span className="mp-effort-default">默认</span>
            ) : selected.allowDefault ? (
              <button
                type="button"
                className="mp-effort-reset"
                data-tip="使用 CLI / 模型默认力度"
                onClick={(event) => {
                  setEffort(null);
                  if (event.detail > 0) search.current?.focus();
                }}
              >
                恢复默认
              </button>
            ) : null}
          </div>
          {fixedEffort ? null : <Segmented label="推理强度" className="mp-seg">
            {selected.efforts.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={effortValue === option.value}
                aria-label={`${option.title}（${option.value}）`}
                data-tip={`${option.title} · ${option.value}`}
                onClick={(event) => {
                  setEffort(option.value);
                  // 鼠标点选后焦点回到搜索框，方向键仍在结果里移动
                  if (event.detail > 0) search.current?.focus();
                }}
              >
                {option.label}
              </button>
            ))}
          </Segmented>}
        </div>
      ) : null}
      <button type="button" className="mp-manage" onClick={() => choose(data.manage)}>
        <span className="mp-logo">
          <Icon name="gear" size={14} />
        </span>
        <span>{data.manageLabel}</span>
      </button>
    </div>
  );
}

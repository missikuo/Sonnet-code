/**
 * Tahoe UI 实验（方向 B）：模型选择器和权限选择器改成 Tahoe Dropdown。
 * - 模型：顶部 Tahoe 搜索，按账号分组（组标题带剩余额度），选中的模型打勾；当前模型有多档推理强度时，
 *   最下面多一行「推理强度」子菜单；最后一行「管理提供方…」。原来的每行说明、命中高亮去掉了（Tahoe 菜单行只有一行文字）。
 * - 权限：四个档位是一组单选，不能用的档位置灰；「先出计划」单独一行，点了切换、不关菜单。档位说明去掉了。
 */
import { useState, type ReactNode } from "react";
import type { ModelPickerData, ModelPickerItem } from "../../ui/ModelPicker";
import type { PermissionPickerData } from "../../ui/PermissionPicker";
import type { ApprovalMode } from "../../../ipc";
import {
  DropdownContent,
  DropdownEmpty,
  DropdownLabel,
  DropdownMenu,
  DropdownSearch,
  DropdownSeparator,
  DropdownSub,
  DropdownSubContent,
  DropdownSubTrigger,
} from "../ui/dropdown";
import { MenuItem } from "../ui/menu-item";

type Anchor = HTMLElement | { getBoundingClientRect: () => DOMRect };

const run = (task: () => void | Promise<unknown>, onError?: (error: unknown) => void) =>
  void Promise.resolve().then(task).catch((error: unknown) => onError?.(error));

export function TahoeModelMenu({
  data,
  anchor,
  onClose,
  choose,
  onError,
}: {
  data: ModelPickerData;
  anchor: Anchor;
  onClose: () => void;
  choose: (task: () => void | Promise<unknown>) => void;
  onError?: (error: unknown) => void;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const match = (item: ModelPickerItem, section = "") => !term || `${section} ${item.label} ${item.description ?? ""}`.toLowerCase().includes(term);
  const selected = data.sections.flatMap((s) => s.items).find((item) => item.selected) ?? null;

  let index = 0;
  let checkedIndex: number | undefined;
  const rows: ReactNode[] = [];
  const pushItem = (item: ModelPickerItem, key: string) => {
    const at = index++;
    if (item.selected && checkedIndex === undefined) checkedIndex = at;
    rows.push(
      <MenuItem
        key={key}
        index={at}
        label={item.label}
        leading={item.logo}
        checked={item.selected}
        disabled={item.disabled}
        title={item.reason}
        closeOnClick
        onSelect={() => choose(item.pick)}
      />,
    );
  };
  if (!term && data.recent.length) {
    rows.push(<DropdownLabel key="recent">最近使用</DropdownLabel>);
    data.recent.forEach((item) => pushItem({ ...item, selected: false }, `r-${item.key}`));
  }
  for (const section of data.sections) {
    const items = section.items.filter((item) => match(item, section.label));
    if (term && !items.length) continue;
    rows.push(
      <DropdownLabel key={`g-${section.id}`} title={section.reason}>
        {section.label}
        {section.quota !== null ? ` · 剩余 ${section.quota}%` : ""}
      </DropdownLabel>,
    );
    if (!items.length && section.empty) rows.push(<DropdownLabel key={`e-${section.id}`}>{section.empty}</DropdownLabel>);
    items.forEach((item) => pushItem(item, `m-${item.key}`));
  }
  const matched = index;

  const efforts = !term && selected && selected.efforts.length > 0 && selected.setEffort ? selected : null;
  const effortOptions = efforts ? [...(efforts.allowDefault ? [{ value: null as string | null, label: "默认" }] : []), ...efforts.efforts.map((e) => ({ value: e.value as string | null, label: e.title || e.label }))] : [];
  const effortIndex = efforts ? effortOptions.findIndex((o) => o.value === efforts.effort) : -1;

  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()} size="compact">
      <DropdownContent anchor={anchor} checkedIndex={checkedIndex}>
        <DropdownSearch value={query} onValueChange={setQuery} placeholder={data.placeholder} aria-label={data.placeholder} />
        {rows}
        {term && matched === 0 && <DropdownEmpty>没有匹配的模型</DropdownEmpty>}
        <DropdownSeparator />
        {efforts && (
          <DropdownSub>
            <DropdownSubTrigger index={index++} label={`推理强度 · ${effortOptions[effortIndex]?.label ?? "默认"}`} />
            <DropdownSubContent checkedIndex={effortIndex >= 0 ? effortIndex : undefined}>
              {effortOptions.map((option, i) => (
                <MenuItem
                  key={option.value ?? "default"}
                  index={i}
                  label={option.label}
                  checked={i === effortIndex}
                  onSelect={() => run(() => efforts.setEffort!(option.value), onError)}
                />
              ))}
            </DropdownSubContent>
          </DropdownSub>
        )}
        <MenuItem index={index++} label={data.manageLabel} closeOnClick onSelect={() => choose(data.manage)} />
      </DropdownContent>
    </DropdownMenu>
  );
}

export function TahoePermissionMenu({
  data,
  anchor,
  onClose,
  onError,
}: {
  data: PermissionPickerData;
  anchor: Anchor;
  onClose: () => void;
  onError?: (error: unknown) => void;
}) {
  const [mode, setMode] = useState<ApprovalMode>(data.mode);
  const [base, setBase] = useState<ApprovalMode>(data.mode === "Plan" ? "Ask" : data.mode);
  const apply = (next: ApprovalMode) => {
    if (next === mode) return;
    const prev = mode;
    if (next !== "Plan") setBase(next);
    setMode(next);
    void Promise.resolve()
      .then(() => data.set(next))
      .catch((error: unknown) => {
        setMode(prev);
        onError?.(error);
      });
  };
  const levelIndex = data.levels.findIndex((level) => level.value === mode);
  const planOn = mode === "Plan";
  return (
    <DropdownMenu open onOpenChange={(open) => !open && onClose()} size="compact">
      <DropdownContent anchor={anchor} checkedIndex={levelIndex >= 0 ? levelIndex : undefined}>
        <DropdownLabel>访问权限</DropdownLabel>
        {data.levels.map((level, i) => (
          <MenuItem
            key={level.value}
            index={i}
            label={level.label}
            checked={mode === level.value}
            disabled={Boolean(level.reason)}
            destructive={level.warning}
            title={level.reason ?? level.desc}
            onSelect={() => apply(level.value)}
          />
        ))}
        {data.plan && (
          <>
            <DropdownSeparator />
            <MenuItem
              index={data.levels.length}
              label={`${data.plan.label}：${planOn ? "已开" : "关闭"}`}
              disabled={Boolean(data.plan.reason)}
              title={data.plan.reason ?? data.plan.desc}
              onSelect={() => apply(planOn ? base : "Plan")}
            />
          </>
        )}
      </DropdownContent>
    </DropdownMenu>
  );
}

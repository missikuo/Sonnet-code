/**
 * Tahoe UI 实验：智能体提问卡的选项。单选用 Tahoe RadioGroup，多选用 Tahoe Checkbox 一行一个；
 * 原来的序号和选项说明 Tahoe 没有，去掉，只留选项文字。
 */
import { Checkbox } from "../ui/checkbox";
import { RadioGroup, RadioItem } from "../ui/radio-group";

export function ChoiceList({
  label,
  multiple,
  options,
  selected,
  onPick,
}: {
  label: string;
  multiple: boolean;
  options: { label: string }[];
  selected: string[];
  onPick: (option: string, checked: boolean) => void;
}) {
  if (!multiple) {
    return (
      <RadioGroup aria-label={label} size="compact" value={selected[0]} onValueChange={(value) => onPick(value, true)}>
        {options.map((option, index) => (
          <RadioItem key={option.label} index={index} value={option.label} label={option.label} selected={selected[0] === option.label} onSelect={() => onPick(option.label, true)} />
        ))}
      </RadioGroup>
    );
  }
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2 py-1">
      {options.map((option) => {
        const checked = selected.includes(option.label);
        return (
          <label key={option.label} className="flex items-center gap-2 text-body text-foreground">
            <Checkbox checked={checked} onCheckedChange={(next) => onPick(option.label, next)} />
            <span>{option.label}</span>
          </label>
        );
      })}
    </div>
  );
}

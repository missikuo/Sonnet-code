import type { ReactNode } from "react";
import { TahoeIsland } from "../tahoeui/sonnet/TahoeIsland";
import { Checkbox as TahoeCheckbox } from "../tahoeui/ui/checkbox";

interface CheckboxProps {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
  disabled?: boolean;
}

/**
 * 复选框：表单里的一个答案，随表单提交才生效（vibedesign 020）。
 * 立即生效的开关用 Switch。Tahoe UI 实验：勾选框换成 Tahoe 的 Checkbox（勾会画出来）。
 */
export function Checkbox({ checked, onToggle, children, disabled }: CheckboxProps) {
  return (
    <TahoeIsland inline className="checkbox-tahoe">
      <label className="checkbox">
        <TahoeCheckbox checked={checked} disabled={disabled} onCheckedChange={() => onToggle()} />
        <span>{children}</span>
      </label>
    </TahoeIsland>
  );
}

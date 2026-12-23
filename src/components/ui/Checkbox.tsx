import type { ReactNode } from "react";

interface CheckboxProps {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
  disabled?: boolean;
}

/**
 * 复选框：表单里的一个答案，随表单提交才生效（vibedesign 020）。
 * 立即生效的开关用 Switch；视觉复用 .cb 勾选框。
 */
export function Checkbox({ checked, onToggle, children, disabled }: CheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      className="checkbox"
      onClick={onToggle}
    >
      <span className={checked ? "cb on" : "cb"} aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

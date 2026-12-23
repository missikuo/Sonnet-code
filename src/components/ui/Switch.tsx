interface SwitchProps {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

export function Switch({ label, checked, onToggle }: SwitchProps) {
  return (
    <button
      type="button"
      className="sw"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={onToggle}
    />
  );
}

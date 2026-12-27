import { TahoeIsland } from "../tahoeui/sonnet/TahoeIsland";
import { Switch as TahoeSwitch } from "../tahoeui/ui/switch";

interface SwitchProps {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

/**
 * 立即生效的开关。Tahoe UI 实验：换成 Tahoe 的 Switch（点亮时用 Sonnet 主色，可拖动），
 * 标题只给读屏（设置行左边已有可见标题），调用方式不变。
 */
export function Switch({ label, checked, onToggle }: SwitchProps) {
  return (
    <TahoeIsland inline className="sw-tahoe">
      <TahoeSwitch label={label} checked={checked} onToggle={onToggle} hideLabel size="compact" />
    </TahoeIsland>
  );
}

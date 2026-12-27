/**
 * Tahoe UI 实验（方向 B）：侧栏顶部的导航。
 * 「新任务」是 Tahoe 的次级按钮；收件箱 / 笔记 / 自动化 / 并行看板是一排 Tahoe Tabs，
 * 只显示图标，选中的那一个展开文字（activeLabel）。原来的计数 Tahoe 没有，去掉。
 * 在会话里时没有选中项。
 */
import { Icon, type IconName } from "../../visual";
import type { IconComponentProps } from "../lib/icon-context";
import { Button } from "../ui/button";
import { Tabs, TabsItem } from "../ui/tabs";

const glyph = (name: IconName) =>
  function SonnetGlyph({ size }: IconComponentProps) {
    return <Icon name={name} size={size} />;
  };

const PlusGlyph = glyph("plus");
const ITEMS = [
  { view: "inbox", label: "收件箱", icon: glyph("inbox") },
  { view: "notes", label: "笔记", icon: glyph("note") },
  { view: "auto", label: "自动化", icon: glyph("clock") },
  { view: "board", label: "并行看板", icon: glyph("board") },
] as const;

export type SidebarNavView = (typeof ITEMS)[number]["view"];

export function SidebarNav({
  view,
  onNavigate,
  onNewTask,
}: {
  view: string;
  onNavigate: (view: SidebarNavView) => void;
  onNewTask: () => void;
}) {
  const selected = ITEMS.findIndex((item) => item.view === view);
  return (
    <nav className="nav-tahoe" aria-label="主导航">
      <Button variant="secondary" size="compact" leadingIcon={PlusGlyph} className="w-full" data-tip="新任务 · Ctrl N" onClick={onNewTask}>
        新任务
      </Button>
      <Tabs selectedIndex={selected} onSelect={(index) => onNavigate(ITEMS[index].view)} activeLabel size="compact" aria-label="视图">
        {ITEMS.map((item, index) => (
          <TabsItem key={item.view} index={index} icon={item.icon} label={item.label} aria-label={item.label} />
        ))}
      </Tabs>
    </nav>
  );
}

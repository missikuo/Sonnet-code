/**
 * Tahoe UI 实验：Sonnet 的页签栏（TabList）和分段控件（Segmented）统一改用 Tahoe 的 Tabs。
 * 调用方仍按原样写 <button role="tab" / role="radio">；这里把它们读成 Tahoe 页签：
 * 只保留文字标题和选中 / 点击 / 禁用，计数、角标、图标、关闭按钮这类 Tahoe 没有的东西一律丢掉。
 * 竖排导航（设置分类）Tahoe 没有对应组件，用 Tahoe 的 ghost Button 排成一列。
 */
import { Children, isValidElement, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Tabs, TabsItem } from "../ui/tabs";
import { TahoeIsland } from "./TahoeIsland";
import { cn } from "../lib/utils";

interface Entry {
  key: string;
  label: string;
  selected: boolean;
  disabled: boolean;
  run: () => void;
  /** 原按钮上的 id / title / aria-controls / data-*，原样带到 Tahoe 页签上（测试和读屏用） */
  passthrough: Record<string, unknown>;
}

type ButtonLike = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) {
    const el = node as ButtonLike;
    // 计数（<em>）和状态角标不是标题
    if (el.type === "em" || el.props.role === "status") return "";
    return textOf(el.props.children);
  }
  return "";
}

function collect(children: ReactNode, role: "tab" | "radio", out: Entry[] = []): Entry[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const el = child as ButtonLike;
    const p = el.props;
    if (p.role === role) {
      const selected = role === "tab" ? p["aria-selected"] === true || p["aria-selected"] === "true" : p["aria-checked"] === true || p["aria-checked"] === "true";
      const passthrough: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p)) {
        // 悬停 / 聚焦时的说明（如权限档位的描述）也跟着带过去
        if (k === "id" || k === "aria-controls" || k === "aria-disabled" || k.startsWith("data-") || /^on(Mouse|Pointer)(Enter|Leave)$|^on(Focus|Blur)$/.test(k)) passthrough[k] = v;
      }
      const label = textOf(p.children).trim() || String(p["aria-label"] ?? p.title ?? "");
      if (typeof p.title === "string") passthrough.title = p.title;
      else if (typeof p["data-tip"] === "string") passthrough.title = p["data-tip"];
      if (typeof p["aria-label"] === "string") passthrough["aria-label"] = p["aria-label"];
      const onClick = p.onClick as ((event: MouseEvent) => void) | undefined;
      out.push({
        key: String(el.key ?? out.length),
        label,
        selected,
        disabled: Boolean(p.disabled),
        // Tahoe 的 onSelect 不带事件；给一个「鼠标点的」最小事件，兼容读 event.detail 的调用方
        run: () => onClick?.({ detail: 1 } as unknown as MouseEvent),
        passthrough,
      });
      return;
    }
    if (p.children) collect(p.children, role, out);
  });
  return out;
}

export function TahoeTabRow({
  label,
  role,
  size,
  className,
  children,
}: {
  label: string;
  role: "tab" | "radio";
  size?: "default" | "compact";
  className?: string;
  children: ReactNode;
}) {
  const entries = collect(children, role);
  const selectedIndex = entries.findIndex((e) => e.selected);
  return (
    <TahoeIsland inline className={cn("tahoe-tabs", className)}>
      <Tabs
        aria-label={label}
        selectedIndex={selectedIndex < 0 ? 0 : selectedIndex}
        onSelect={(index) => {
          const entry = entries[index];
          if (entry && !entry.disabled && !entry.selected) entry.run();
        }}
        size={size}
      >
        {entries.map((entry, index) => (
          <TabsItem key={entry.key} index={index} label={entry.label} aria-disabled={entry.disabled || undefined} {...(entry.passthrough as object)} />
        ))}
      </Tabs>
    </TahoeIsland>
  );
}

export function TahoeNavList({ label, children }: { label: string; children: ReactNode }) {
  const entries = collect(children, "tab");
  return (
    <TahoeIsland>
      <div role="tablist" aria-label={label} aria-orientation="vertical" className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <Button
            key={entry.key}
            role="tab"
            aria-selected={entry.selected}
            variant="ghost"
            size="compact"
            active={entry.selected}
            disabled={entry.disabled}
            data-layout="sonnet"
            className={cn("flex h-7 w-full items-center rounded-lg px-2.5 text-left text-body", entry.selected ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
            onClick={() => entry.run()}
            {...(entry.passthrough as object)}
          >
            {entry.label}
          </Button>
        ))}
      </div>
    </TahoeIsland>
  );
}

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

interface TabListProps {
  label: string;
  className?: string;
  children: ReactNode;
}

export function TabList({ label, className, children }: TabListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [horizontal, setHorizontal] = useState(false);
  const lastActive = useRef<HTMLButtonElement | undefined>(undefined);

  useLayoutEffect(() => {
    const list = ref.current!;
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(list);
      setHorizontal(style.display === "flex" && style.flexDirection === "row");
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const list = ref.current!;
    const tabs = Array.from(
      list.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled'),
    );
    const current =
      tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ??
      tabs[0];
    for (const tab of tabs) tab.tabIndex = tab === current ? 0 : -1;
    if (lastActive.current !== current) {
      current?.scrollIntoView({ block: "nearest", inline: "nearest" });
      lastActive.current = current;
    }
  }, [children, horizontal]);

  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      className={className}
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      onKeyDown={(event) => {
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="tab"]:enabled',
          ),
        );
        const index = tabs.indexOf(event.target as HTMLButtonElement);
        if (index < 0 || event.altKey || event.metaKey || event.ctrlKey) return;
        const next = horizontal ? "ArrowRight" : "ArrowDown";
        const previous = horizontal ? "ArrowLeft" : "ArrowUp";
        const target = new Map([
          [next, (index + 1) % tabs.length],
          [previous, (index + tabs.length - 1) % tabs.length],
          ["Home", 0],
          ["End", tabs.length - 1],
        ]).get(event.key);
        if (target === undefined) return;
        event.preventDefault();
        tabs[target].focus();
        tabs[target].click();
      }}
    >
      {children}
    </div>
  );
}

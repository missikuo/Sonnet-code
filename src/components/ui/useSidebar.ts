import { useEffect, useLayoutEffect, useRef, useState } from "react";

const narrow = window.matchMedia("(max-width: 959px)");
const split = window.matchMedia("(max-width: 1099px)");

export function useSidebar(blocked: boolean, hasPane: boolean) {
  const query = hasPane ? split : narrow;
  const [compact, setCompact] = useState(query.matches);
  const [collapsed, setCollapsed] = useState(false);
  const [closed, setClosed] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const drawer = compact && !closed;

  useLayoutEffect(() => {
    const resize = () => {
      setCompact(query.matches);
      setClosed(true);
    };
    resize();
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, [query]);

  useLayoutEffect(() => {
    if (!drawer) return;
    const opener = trigger.current;
    const inspector = document.getElementById("insp");
    if (inspector) inspector.inert = true;
    panel.current?.querySelector<HTMLButtonElement>(".sidebar-toggle")?.focus();
    return () => {
      if (inspector) inspector.inert = false;
      opener?.focus({ preventScroll: true });
    };
  }, [drawer]);

  useEffect(() => {
    if (!drawer || blocked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setClosed(true);
      } else if (event.key === "Tab" && panel.current) {
        const items = Array.from(
          panel.current.querySelectorAll<HTMLElement>(
            'button:enabled, [tabindex="0"]',
          ),
        ).filter((item) => item.getClientRects().length && item.tabIndex >= 0);
        const first = items[0],
          last = items.at(-1);
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawer, blocked]);

  return {
    compact,
    drawer,
    trigger,
    panel,
    setClosed,
    focusMode: compact ? closed : collapsed,
    setFocusMode: compact ? setClosed : setCollapsed,
  };
}

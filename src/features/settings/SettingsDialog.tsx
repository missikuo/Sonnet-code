import { TahoeIsland } from "../../components/tahoeui/sonnet/TahoeIsland";
import { SettingsClose, SettingsSurface } from "../../components/tahoeui/sonnet/DialogSurface";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { hasOpenOverlay } from "../../components/ui";
import { SettingsView, type SettingsViewProps } from "./SettingsView";

export interface SettingsDialogProps extends SettingsViewProps {
  open: boolean;
  onClose: () => void;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 叠在设置之上的其它浮层（菜单 / 确认框 / 命令面板）打开时，Esc 与 Tab 交给它们 */
const hasOverlayAbove = (): boolean => hasOpenOverlay(".set-dialog");

type Phase = "open" | "closing" | "closed";

/**
 * 设置对话框：居中弹出，底下的视图保持可见。
 * - 遮罩点击 / Esc / 右上角关闭；焦点锁在对话框内，关闭后还给打开它的元素。
 * - 入场 / 退场：opacity + scale .98→1 + 4px 位移（--dur-3 / --ease-out）；
 *   .nomotion 与系统「减少动效」下动画被全局关掉，此时直接卸载。
 */
export function SettingsDialog({ open, onClose, ...props }: SettingsDialogProps) {
  const [phase, setPhase] = useState<Phase>("closed");
  const rootRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  // open 变化 → 阶段切换；打开前记下焦点所在，供关闭后归还
  useLayoutEffect(() => {
    if (open) {
      if (phase === "closed") {
        const active = document.activeElement;
        returnFocusRef.current =
          active instanceof HTMLElement && active !== document.body ? active : null;
      }
      setPhase("open");
    } else if (phase === "open") {
      setPhase("closing");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const finishClose = useCallback(() => {
    setPhase("closed");
    const prev = returnFocusRef.current;
    returnFocusRef.current = null;
    if (prev && prev.isConnected) requestAnimationFrame(() => prev.focus());
  }, []);

  // 退场：没有动画（nomotion / 减少动效）时立即卸载，否则等 animationend
  useLayoutEffect(() => {
    if (phase !== "closing") return;
    const root = rootRef.current;
    const dialog = dialogRef.current;
    const animated =
      dialog && getComputedStyle(dialog).animationName !== "none";
    if (!root || !animated) finishClose();
  }, [phase, finishClose]);

  // 打开后把焦点放进对话框
  useEffect(() => {
    if (phase !== "open") return;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
  }, [phase]);

  // Esc 关闭 + Tab 焦点陷阱。挂在 document 捕获阶段：
  // 晚于设置页内部（window 捕获）的「先收起表单」，早于全局快捷键（window 冒泡）。
  useEffect(() => {
    if (phase !== "open") return;
    const onKey = (event: KeyboardEvent) => {
      if (hasOverlayAbove()) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented || event.isComposing) return;
        // 搜索框里有字时，Esc 先清空搜索（由设置页自己处理）
        const target = event.target;
        if (target instanceof HTMLInputElement && target.type === "search" && target.value) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.tabIndex >= 0 && (el.offsetParent !== null || el === document.activeElement),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !root.contains(active) || active === root) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [phase, onClose]);

  if (phase === "closed") return null;

  return (
    <div
      ref={rootRef}
      className="set-modal"
      data-state={phase}
      onMouseDown={(event) => {
        if (phase === "open" && event.target === event.currentTarget) onClose();
      }}
      onAnimationEnd={(event) => {
        if (phase === "closing" && event.target === dialogRef.current) finishClose();
      }}
    >
      {/* Tahoe UI 实验：对话框面板换成 Tahoe 的浮层面板（最高一级表面、24px 平滑圆角），关闭按钮用 Tahoe 的图标按钮 */}
      <TahoeIsland contents>
        <SettingsSurface
          ref={dialogRef}
          className="set-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
        >
          <SettingsView {...props} titleId={titleId} />
          <SettingsClose onClose={onClose} />
        </SettingsSurface>
      </TahoeIsland>
    </div>
  );
}

import { TButton, TTextarea, TInput } from "../../components/tahoeui/sonnet/controls";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/visual";
import type { MenuEntry, ViewProps } from "../context";
import "./rows.css";
import { Field, FieldContent, FieldDescription, FieldTitle } from "../../components/tahoeui/ui/field";

/**
 * 设置页的通用行：左侧标题 + 灰色说明，右侧控件（对齐 T3 的 Settings 行）。
 * - overridden + onReset：标题旁出现「恢复跟随全局」小按钮（项目覆盖项用）。
 * - stack：控件放到标题下方整行（多行文本、标签输入）。
 */
export function SetRow({
  title,
  description,
  children,
  overridden,
  onReset,
  resetLabel = "恢复跟随全局",
  stack,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  overridden?: boolean;
  onReset?: () => void;
  resetLabel?: string;
  stack?: boolean;
  className?: string;
}) {
  // Tahoe 实验（方向 B）：设置行用 Tahoe Field——左边标题 + 说明，右边控件；stack 时控件放到下面
  return (
    <Field
      orientation={stack ? "vertical" : "horizontal"}
      className={`scrow-tahoe py-3${className ? ` ${className}` : ""}`}
    >
      <FieldContent>
        <FieldTitle className="flex items-center gap-1">
          <span>{title}</span>
          {overridden && onReset && (
            <TButton variant="ghost" size="icon-compact"
              type="button"
              aria-label={resetLabel}
              data-tip={resetLabel}
              onClick={onReset}
            >
              <Icon name="undo" size={12} />
            </TButton>
          )}
        </FieldTitle>
        {description && <FieldDescription>{description}</FieldDescription>}
      </FieldContent>
      {children !== undefined && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </Field>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  heading?: boolean;
  disabled?: boolean;
}

/**
 * 替代原生 <select>：按钮 + 应用统一的 Menu。
 * value 为 null 时显示「跟随全局 · 当前全局值」（inheritLabel），菜单首项即「跟随全局」。
 */
export function ChoiceButton<T extends string>({
  props,
  label,
  value,
  options,
  onChange,
  inheritLabel,
  placeholder,
  disabled,
}: {
  props: Pick<ViewProps, "menu">;
  label: string;
  value: T | null;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (next: T | null) => void;
  /** 传入时允许「跟随全局」，文本为当前继承到的值 */
  inheritLabel?: string;
  /** 未选择且不允许跟随全局时显示的文字 */
  placeholder?: string;
  disabled?: boolean;
}) {
  const current = value === null ? null : options.find((o) => !o.heading && o.value === value);
  const text = current
    ? current.label
    : value !== null
      ? value
      : inheritLabel !== undefined
        ? `跟随全局 · ${inheritLabel}`
        : (placeholder ?? "请选择");
  return (
    <TButton
      type="button"
      variant="secondary"
      size="compact"
      className={`set-choice${value === null ? " inherit" : ""}`}
      aria-label={`${label}：${text}`}
      aria-haspopup="menu"
      disabled={disabled}
      onClick={(event) => {
        const entries: MenuEntry[] = [];
        if (inheritLabel !== undefined) {
          entries.push({
            label: "跟随全局",
            hint: inheritLabel,
            checked: value === null,
            run: () => onChange(null),
          });
          entries.push({ label: "", separator: true });
        }
        for (const option of options) {
          if (option.heading) {
            entries.push({ label: option.label, heading: true });
            continue;
          }
          entries.push({
            label: option.label,
            hint: option.hint,
            disabled: option.disabled,
            checked: value === option.value,
            run: () => onChange(option.value),
          });
        }
        props.menu(event.currentTarget, entries);
      }}
    >
      <span className="set-choice-t">{text}</span>
      <Icon name="down" className="dd" />
    </TButton>
  );
}

/**
 * 失焦 / Enter 才提交的输入框（自动保存用）。Esc 撤销未提交的改动；
 * 组件卸载（切换项目、返回列表、关闭设置）时还有未提交的改动会先提交，不会悄悄丢掉。
 */
export function CommitInput({
  value,
  onCommit,
  placeholder,
  label,
  multiline,
  mono,
  type,
}: {
  value: string;
  onCommit: (next: string) => void;
  placeholder?: string;
  label: string;
  multiline?: boolean;
  mono?: boolean;
  type?: "text" | "password";
}) {
  const [draft, setDraft] = useState(value);
  const latest = useRef({ draft: value, value, onCommit });
  latest.current = { draft, value, onCommit };
  useEffect(() => setDraft(value), [value]);
  useEffect(
    () => () => {
      const { draft: d, value: v, onCommit: commit } = latest.current;
      if (d.trim() !== v.trim()) commit(d);
    },
    [],
  );
  const commit = () => {
    if (draft.trim() !== value.trim()) onCommit(draft);
  };
  const shared = {
    className: `tinput sm set-commit${mono ? " mono" : ""}`,
    "aria-label": label,
    placeholder,
    value: draft,
    onBlur: commit,
  };
  if (multiline) {
    return (
      <TTextarea
        {...shared}
        rows={3}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape" && draft !== value) {
            event.stopPropagation();
            setDraft(value);
          }
        }}
      />
    );
  }
  return (
    <TInput
      {...shared}
      type={type ?? "text"}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft !== value) {
          event.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}

/** 标签输入：Enter 或逗号添加，× 删除，输入框为空时 Backspace 删掉最后一个；粘贴逗号分隔的列表会拆开 */
export function TagInput({
  tags,
  onChange,
  placeholder,
  label,
  mono = true,
}: {
  tags: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  label: string;
  mono?: boolean;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const add = (raw: string) => {
    const parts = raw
      .split(/[,，\n]/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...tags];
    for (const part of parts) if (!next.includes(part)) next.push(part);
    onChange(next);
    setText("");
  };
  return (
    <div className="set-tags" onMouseDown={(event) => {
      if (event.target === event.currentTarget) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }}>
      {tags.map((tag) => (
        <span key={tag} className={`set-tag${mono ? " mono" : ""}`}>
          <span>{tag}</span>
          <TButton variant="ghost" size="compact"
            type="button"
            aria-label={`移除 ${tag}`}
            onClick={() => onChange(tags.filter((t) => t !== tag))}
          >
            <Icon name="x" size={10} />
          </TButton>
        </span>
      ))}
      <TInput
        ref={inputRef}
        aria-label={label}
        placeholder={tags.length === 0 ? placeholder : ""}
        value={text}
        spellCheck={false}
        onChange={(event) => {
          const value = event.target.value;
          if (/[,，]/.test(value)) add(value);
          else setText(value);
        }}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData("text");
          if (/[,，\n]/.test(pasted)) {
            event.preventDefault();
            add(text + pasted);
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            add(text);
          } else if (event.key === "Backspace" && !text && tags.length > 0) {
            onChange(tags.slice(0, -1));
          }
        }}
        onBlur={() => add(text)}
      />
    </div>
  );
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 叠在设置对话框之上的表单对话框（添加账号等）。挂到 body，复用 .scrim / .dlg 外观；
 * Esc 在 window 捕获阶段处理，先于设置对话框自己的 Esc。
 */
export function FormDialog({
  open,
  title,
  description,
  children,
  footer,
  onClose,
  onSubmit,
  wide,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
  onSubmit: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => {
      ref.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const prev = returnFocus.current;
      if (prev?.isConnected) requestAnimationFrame(() => prev.focus());
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('[role="menu"]')) return;
      if (event.key === "Escape") {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null,
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!ref.current.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <>
      <div className="scrim show" onMouseDown={onClose} />
      <form
        ref={ref}
        className={`dlg show set-form-dlg${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <h3>{title}</h3>
        {description && <p>{description}</p>}
        <div className="set-form-body">{children}</div>
        <div className="inline-acts">{footer}</div>
      </form>
    </>,
    document.body,
  );
}

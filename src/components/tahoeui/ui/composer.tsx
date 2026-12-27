"use client";
/* Sonnet 改动（npx tahoeui@latest update 会覆盖，更新前先备份本文件）：
   - 可受控：传 value / onValueChange 时由调用方管草稿（Sonnet 的草稿要跨会话记住、支持 @ 引用和 / 命令）；
   - textareaRef / textareaProps 透传给输入框（粘贴附件、光标同步、快捷键都在 Sonnet 那边）；
   - top / toolbar 两个插槽：上方放引用胶囊，下方一行放附件、权限、模型按钮，有 toolbar 时改为上下两行布局；
   - action / pending / canSend / 中文按钮名：发送和停止仍是同一个按钮，但何时算「忙」由调用方决定
     （Sonnet 运行中输入了内容时按钮是「插话 / 加入队列」而不是停止）。 */
import type { ChatStatus } from "ai";
import { useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type TextareaHTMLAttributes } from "react";
import { useTouchPrimary } from "../hooks/use-touch-primary";
import { Elevated } from "../lib/elevated";
import { useIcons } from "../lib/icon-context";
import { useShape } from "../lib/shape-context";
import { fieldTouchClass, useSizeVariant } from "../lib/size-context";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { IconSwap } from "./icon-swap";

interface ComposerProps {
  /** useChat's status. */
  status: ChatStatus;
  onSend: (text: string) => void;
  /** useChat's stop. */
  onStop: () => void;
  /** Holds sending back while the draft stays editable, such as while an approval is open. */
  blocked?: boolean;
  placeholder?: string;
  className?: string;
  /** Sonnet：受控草稿。 */
  value?: string;
  onValueChange?: (text: string) => void;
  textareaRef?: Ref<HTMLTextAreaElement>;
  textareaProps?: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "placeholder">;
  /** Sonnet：输入框上方（引用胶囊）与下方工具行。 */
  top?: ReactNode;
  toolbar?: ReactNode;
  /** Sonnet：按钮当前是发送还是停止；不传时按 status 判断。 */
  action?: "send" | "stop";
  /** Sonnet：发送中（检测账号、上传附件），按钮转圈且不可点。 */
  pending?: boolean;
  /** Sonnet：调用方自己判断能否发送（受控时用）。 */
  canSend?: boolean;
  sendLabel?: string;
  stopLabel?: string;
  /** Sonnet：调用方接管 Enter（受控时由 textareaProps.onKeyDown 处理发送）。 */
  handleEnter?: boolean;
}

/** The message field. One button sends or stops; you can keep writing while the reply streams. */
export function Composer({
  status,
  onSend,
  onStop,
  blocked = false,
  placeholder = "发送消息",
  className,
  value,
  onValueChange,
  textareaRef,
  textareaProps,
  top,
  toolbar,
  action,
  pending = false,
  canSend,
  sendLabel = "发送",
  stopLabel = "停止",
  handleEnter = true,
}: ComposerProps) {
  const [ownText, setOwnText] = useState("");
  const controlled = value !== undefined;
  const text = controlled ? value : ownText;
  const setText = (next: string) => (controlled ? onValueChange?.(next) : setOwnText(next));
  const field = useRef<HTMLTextAreaElement | null>(null);
  const setField = (node: HTMLTextAreaElement | null) => {
    field.current = node;
    if (typeof textareaRef === "function") textareaRef(node);
    else if (textareaRef) (textareaRef as { current: HTMLTextAreaElement | null }).current = node;
  };
  const shape = useShape();
  const compact = useSizeVariant() === "compact";
  const touch = useTouchPrimary();
  const { "arrow-up": Up, square: Square } = useIcons();
  const busy = action ? action === "stop" : status === "submitted" || status === "streaming";
  const ready = !busy && !blocked && !pending && (canSend ?? text.trim() !== "");

  function send() {
    if (!ready) return;
    onSend(text.trim());
    // 受控时由调用方决定发送成功后是否清空（失败要保留草稿）
    if (!controlled) setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    textareaProps?.onKeyDown?.(event);
    if (event.defaultPrevented || !handleEnter) return;
    // Enter also confirms a word in a Chinese, Japanese or Korean input method. Safari ends the
    // composition before the key arrives and marks it only with keyCode 229.
    if (event.key !== "Enter" || event.shiftKey || touch || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  }

  const button = () => (
      <Button
        variant={busy ? "solid" : ready ? "primary" : "secondary"}
        size={compact ? "icon-compact" : "icon"}
        aria-label={busy ? stopLabel : sendLabel}
        title={busy ? stopLabel : sendLabel}
        loading={pending}
        disabled={!busy && !ready}
        onClick={() => {
          if (busy) onStop();
          else send();
          if (!touch) field.current?.focus();
        }}
        // Sonnet：测试和窗口拖拽区用 data-composer-action 找按钮
        data-composer-action={busy ? "stop" : "send"}
        className="shrink-0"
      >
        <IconSwap id={busy ? "stop" : "send"}>{busy ? <Square className="scale-75 fill-current" /> : <Up />}</IconSwap>
      </Button>
  );

  return (
    <Elevated
      offset={2}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        field.current?.focus();
      }}
      // The corner is the button's own radius plus the 6px around it, so the two curves share a centre.
      className={cn(toolbar || top ? "flex cursor-text flex-col gap-1 p-1.5" : "flex cursor-text items-end gap-2 p-1.5", " transition-shadow has-[textarea:focus]:ring-1 has-[textarea:focus]:ring-foreground/20 not-has-[textarea:focus]:hover:ring-1 not-has-[textarea:focus]:hover:ring-border", shape.variant === "sharp" ? shape.container : "rounded-3xl", className)}
    >
      {top}
      <textarea
        {...textareaProps}
        ref={setField}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label={textareaProps?.["aria-label"] ?? placeholder}
        onChange={(event) => (textareaProps?.onChange ? textareaProps.onChange(event) : setText(event.target.value))}
        onKeyDown={onKeyDown}
        className={cn(
          "field-sizing-content min-w-0 flex-1 resize-none outline-none placeholder:text-muted-foreground",
          fieldTouchClass,
          compact ? "max-h-40 py-1 pl-2.5 text-subtitle" : "max-h-60 py-1.25 pl-3.5 text-reading",
          (toolbar || top) && "w-full min-h-12 pr-3.5",
          textareaProps?.className,
        )}
      />
      {toolbar ? (
        <div className="flex min-w-0 items-center gap-1.5">
          {toolbar}
          {button()}
        </div>
      ) : (
        button()
      )}
    </Elevated>
  );
}

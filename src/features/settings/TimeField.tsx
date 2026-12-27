import { TInput } from "../../components/tahoeui/sonnet/controls";
import { useEffect, useState } from "react";

/** 把「9:5」「0930」「21:00」等输入规范成 HH:MM；无法识别返回 undefined，空串返回 null。 */
export function normalizeTime(raw: string): string | null | undefined {
  const text = raw.trim().replace("：", ":");
  if (text === "") return null;
  const m = /^(\d{1,2})(?::?(\d{2}))?$/.exec(text);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * 24 小时制时间输入框。替代系统的 <input type="time">：
 * 后者在英文系统下显示「--:-- --」并带 AM/PM，和界面风格不符。
 * 失焦或回车时提交；输入无法识别时恢复原值。
 */
export function TimeField({
  value,
  label,
  placeholder,
  onCommit,
}: {
  value: string;
  label: string;
  placeholder: string;
  onCommit: (next: string | null) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    const next = normalizeTime(draft);
    if (next === undefined) {
      setDraft(value);
      return;
    }
    setDraft(next ?? "");
    if ((next ?? "") !== value) onCommit(next);
  };

  return (
    <TInput
      type="text"
      inputMode="numeric"
      className="sm"
      aria-label={label}
      placeholder={placeholder}
      maxLength={5}
      style={{ width: 72, fontFamily: "var(--mono)", textAlign: "center" }}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") setDraft(value);
      }}
    />
  );
}

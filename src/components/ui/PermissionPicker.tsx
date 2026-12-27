import { TButton } from "../tahoeui/sonnet/controls";
import { useEffect, useRef, useState } from "react";
import type { ApprovalMode } from "../../ipc";
import { Icon, type IconName } from "../visual";
import { Segmented } from "./Segmented";
import { Switch } from "./Switch";
import "./permission.css";

/**
 * 输入框权限开关（T3 式）：一排四个图标档位（由严到松），下面一行说明当前档；
 * 计划是独立开关（它决定「先出计划再动手」，和放开多少权限不是一回事）。
 * - 切档 / 开关计划都不关闭浮层，立即显示新状态（真实值随快照回流）；
 * - 不支持的档位不能选，悬停 / 方向键移到上面时，说明行改为显示该档不能用的原因；
 * - ←/→ 在档位间移动并选中（Segmented），Tab 在档位与计划开关之间切换，Esc 关闭。
 * 数据由调用方（Composer）构造，这里只负责呈现与交互。
 */
export interface PermissionLevelOption {
  value: ApprovalMode;
  label: string;
  desc: string;
  icon: IconName;
  /** 不支持时的原因；有值即不可选 */
  reason?: string;
  /** 高风险档位（完全访问）：选中时说明行用告警色 */
  warning?: boolean;
}

export interface PermissionPickerData {
  levels: PermissionLevelOption[];
  mode: ApprovalMode;
  /** 计划开关；null = 不显示 */
  plan: { label: string; desc: string; reason?: string } | null;
  /** 底部一行快捷键提示 */
  hint: string;
  set: (mode: ApprovalMode) => void | Promise<unknown>;
}

export function PermissionPicker({ data, onError }: { data: PermissionPickerData; onError?: (error: unknown) => void }) {
  const [mode, setMode] = useState(data.mode);
  const [preview, setPreview] = useState<ApprovalMode | null>(null);
  // 关掉计划时回到的档位：打开前的档位，打开时已在计划里就回到逐项审批
  const base = useRef<ApprovalMode>(data.mode === "Plan" ? "Ask" : data.mode);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => setMode(data.mode), [data.mode]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      root.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"], [role="switch"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const apply = (next: ApprovalMode) => {
    if (next === mode) return;
    const prev = mode;
    if (next !== "Plan") base.current = next;
    setMode(next);
    void Promise.resolve()
      .then(() => data.set(next))
      .catch((error: unknown) => {
        setMode(prev);
        onError?.(error);
      });
  };

  const planOn = mode === "Plan";
  const shown = data.levels.find((level) => level.value === (preview ?? mode));
  const planShown = !preview && planOn && data.plan;
  const reason = preview ? shown?.reason : undefined;
  return (
    <div className="perm-picker" ref={root}>
      <div className="pp-head">访问权限</div>
      <Segmented label="访问权限" className="pp-seg" slide>
        {data.levels.map((level) => (
          <TButton variant="ghost" size="compact"
            key={level.value}
            type="button"
            role="radio"
            aria-checked={mode === level.value}
            aria-disabled={level.reason ? true : undefined}
            aria-label={level.reason ? `${level.label}（${level.reason}）` : level.label}
            data-level={level.value}
            data-warning={level.warning || undefined}
            onPointerEnter={() => setPreview(level.value)}
            onPointerLeave={() => setPreview(null)}
            onFocus={() => setPreview(level.value === mode ? null : level.value)}
            onBlur={() => setPreview(null)}
            onClick={() => {
              if (level.reason) return;
              setPreview(null);
              apply(level.value);
            }}
          >
            {/* Tahoe 页签只显示文字：档位名代替原来的图标 */}
            {level.label}
          </TButton>
        ))}
      </Segmented>
      <div className="pp-desc" aria-live="polite" data-warning={(!planShown && !reason && shown?.warning) || undefined}>
        {planShown ? (
          <>
            <b>{data.plan!.label}</b>
            <span>{data.plan!.desc}</span>
          </>
        ) : shown ? (
          <>
            <b>
              {shown.label}
              {reason ? <em>不可用</em> : null}
            </b>
            <span className={reason ? "pp-reason" : undefined}>{reason ?? shown.desc}</span>
          </>
        ) : null}
      </div>
      {data.plan ? (
        <div className="pp-plan" data-disabled={data.plan.reason ? true : undefined} data-tip={data.plan.reason}>
          <Icon name="note" size={14} />
          <span className="pp-plan-text">
            <span>{data.plan.label}</span>
            <small>
              {data.plan.reason ??
                (planOn
                  ? `关闭后回到「${data.levels.find((level) => level.value === base.current)?.label ?? ""}」`
                  : "先拟定计划，确认后再实施")}
            </small>
          </span>
          <Switch
            label={data.plan.reason ? `${data.plan.label}（${data.plan.reason}）` : data.plan.label}
            checked={planOn}
            onToggle={() => {
              if (data.plan?.reason) return;
              apply(planOn ? base.current : "Plan");
            }}
          />
        </div>
      ) : null}
      <div className="pp-hint">{data.hint}</div>
    </div>
  );
}

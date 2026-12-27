import { TButton } from "../tahoeui/sonnet/controls";
import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const appWindow = isTauri() ? getCurrentWindow() : null;

/**
 * Windows 自绘标题栏按钮（tauri.conf.json decorations:false）。
 * 主界面里以 className="caption" 固定在整个窗口右上角，位置不随哪一栏在最右边而变化；
 * 它下方的标题行用 --caption-reserve 让出宽度（见 prototype.css）。
 */
export function WindowControls({
  onError,
  className,
}: {
  onError: (error: unknown) => void;
  className?: string;
}) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!appWindow) return;
    let active = true;
    const sync = () => {
      appWindow
        .isMaximized()
        .then((value) => {
          if (active) setMaximized(value);
        })
        .catch(onError);
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      active = false;
      window.removeEventListener("resize", sync);
    };
  }, [onError]);

  if (!appWindow) return null;
  const actions = [
    {
      id: "minimize",
      label: "最小化",
      path: "M2 6.2 Q6 5.75 10 6.2",
      run: () => appWindow.minimize(),
    },
    {
      id: "maximize",
      label: maximized ? "还原" : "最大化",
      path: maximized
        ? "M4.2 3.2 V2.8 Q4.2 1.8 5.2 1.8 H9.2 Q10.2 1.8 10.2 2.8 V6.8 Q10.2 7.8 9.2 7.8 H8.8 M2.8 4.2 H6.8 Q7.8 4.2 7.8 5.2 V9.2 Q7.8 10.2 6.8 10.2 H2.8 Q1.8 10.2 1.8 9.2 V5.2 Q1.8 4.2 2.8 4.2 Z"
        : "M3 2 H9 Q10 2 10 3 V9 Q10 10 9 10 H3 Q2 10 2 9 V3 Q2 2 3 2 Z",
      run: () => appWindow.toggleMaximize(),
    },
    {
      id: "close",
      label: "关闭",
      path: "M9.8 2.2 Q6 6 2.2 9.8 M2.2 2.2 Q4.1 4 4.9 4.9 M7.1 7.1 Q8.3 8.3 9.8 9.8",
      run: () => appWindow.close(),
    },
  ];
  return (
    <div className={className ? `win ${className}` : "win"} role="group" aria-label="窗口控制">
      {actions.map(({ id, label, path, run }) => (
        <TButton variant="ghost" size="compact" data-layout="sonnet"
          key={id}
          type="button"
          className={id}
          aria-label={label}
          data-tip={label}
          onClick={() => void run().catch(onError)}
        >
          <svg
            aria-hidden="true"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={path} />
          </svg>
        </TButton>
      ))}
    </div>
  );
}

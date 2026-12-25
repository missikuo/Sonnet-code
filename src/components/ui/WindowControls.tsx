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
      path: "M1.6 6.5 Q6 6.15 10.4 6.45",
      run: () => appWindow.minimize(),
    },
    {
      id: "maximize",
      label: maximized ? "还原" : "最大化",
      path: maximized
        ? "M3.8 4.0 Q3.85 2.4 4.1 2.05 Q7.0 1.9 10.0 2.1 Q10.15 5.0 9.95 7.9 Q9.1 8.0 8.5 7.95 M1.9 4.1 Q5.2 3.95 8.35 4.15 Q8.55 7.0 8.35 9.9 Q5.2 10.05 1.95 9.85 Q1.75 7.0 1.9 4.1 Z"
        : "M2.1 2.2 Q6 1.95 9.9 2.25 Q10.15 6 9.85 9.85 Q6 10.1 2.15 9.8 Q1.9 6 2.1 2.2 Z",
      run: () => appWindow.toggleMaximize(),
    },
    {
      id: "close",
      label: "关闭",
      path: "M2.2 2.25 Q6.05 5.85 9.8 9.85 M9.75 2.2 Q5.95 5.95 2.15 9.8",
      run: () => appWindow.close(),
    },
  ];
  return (
    <div className={className ? `win ${className}` : "win"} role="group" aria-label="窗口控制">
      {actions.map(({ id, label, path, run }) => (
        <button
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
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={path} />
          </svg>
        </button>
      ))}
    </div>
  );
}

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
      path: "M1 6.5h10",
      run: () => appWindow.minimize(),
    },
    {
      id: "maximize",
      label: maximized ? "还原" : "最大化",
      path: maximized
        ? "M3.5 3.5v-2h7v7h-2 M1.5 3.5h7v7h-7z"
        : "M1.5 1.5h9v9h-9z",
      run: () => appWindow.toggleMaximize(),
    },
    {
      id: "close",
      label: "关闭",
      path: "M1 1l10 10M11 1L1 11",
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
          >
            <path d={path} />
          </svg>
        </button>
      ))}
    </div>
  );
}

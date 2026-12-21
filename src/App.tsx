import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { runtimeInfo } from "./ipc";

const desktop = isTauri() ? getCurrentWindow() : null;

export default function App() {
  const [status, setStatus] = useState(
    desktop ? "正在读取运行环境…" : "浏览器预览",
  );

  useEffect(() => {
    if (!desktop) return;
    void runtimeInfo().then(
      ({ version, os, arch }) => setStatus(`${version} · ${os} · ${arch}`),
      (error) => setStatus(`读取运行环境失败：${String(error)}`),
    );
  }, []);

  return (
    <>
      <header
        data-tauri-drag-region
        style={{ display: "flex", height: 40, alignItems: "center", gap: 8 }}
      >
        <span data-tauri-drag-region style={{ flex: 1 }}>
          Sonnet
        </span>
        {desktop && (
          <>
            <button onClick={() => desktop.minimize()}>最小化</button>
            <button onClick={() => desktop.toggleMaximize()}>
              最大化或还原
            </button>
            <button onClick={() => desktop.close()}>关闭</button>
          </>
        )}
      </header>
      <main>{status}</main>
    </>
  );
}

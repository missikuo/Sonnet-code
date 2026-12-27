import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// 随应用打包的字体：不依赖用户电脑上是否装了 Instrument Sans / JetBrains Mono / Crimson Pro。
// 界面字体 Instrument Sans；代码 JetBrains Mono；衬线对话字体 Crimson Pro（data-chat-font="serif"）。
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/crimson-pro";
// 品牌字标「Sonnet」用的衬线斜体（仅拉丁字符，约 30 KB）。
import "@fontsource/source-serif-4/latin-400-italic.css";
import "./styles/index.css";
import App from "./App";
import { TahoeIsland } from "./components/tahoeui/sonnet/TahoeIsland";

// 滚动时才显示滚动条：用捕获阶段 passive 监听，停滚 800ms 后自动隐藏（零布局抖动）。
if (typeof document !== "undefined") {
  const timers = new WeakMap<Element, number>();
  const SCROLL_IDLE_MS = 800;
  document.addEventListener(
    "scroll",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      target.setAttribute("data-scrolling", "true");
      const prev = timers.get(target);
      if (prev !== undefined) window.clearTimeout(prev);
      const id = window.setTimeout(() => {
        target.removeAttribute("data-scrolling");
        timers.delete(target);
      }, SCROLL_IDLE_MS);
      timers.set(target, id);
    },
    { capture: true, passive: true },
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Tahoe UI 实验：整个应用放进一个 Tahoe 范围（不产生盒子），各处可以直接用 Tahoe 组件 */}
    <TahoeIsland contents>
      <App />
    </TahoeIsland>
  </StrictMode>,
);

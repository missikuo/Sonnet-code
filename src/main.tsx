import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// 随应用打包的字体：不依赖用户电脑上是否装了 Inter / JetBrains Mono。
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
// 品牌字标「Sonnet」用的衬线斜体（仅拉丁字符，约 30 KB）。
import "@fontsource/source-serif-4/latin-400-italic.css";
import "./styles/index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

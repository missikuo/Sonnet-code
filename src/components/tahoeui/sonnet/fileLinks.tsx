/**
 * Tahoe 的 Markdown 渲染里识别文件路径：正文里的 src/App.tsx、`src/App.tsx` 都能点开到代码视图，
 * 和 Sonnet 原来的回复渲染一致。路径规则沿用 workbench/utils 的 FILE_PATH_REGEX。
 */
import { Children, createContext, isValidElement, useContext, type ReactNode } from "react";
import { FILE_PATH_REGEX } from "../../../features/workbench/utils";

const OpenFileContext = createContext<((path: string) => void) | null>(null);
export const OpenFileProvider = OpenFileContext.Provider;
export const useOpenFile = () => useContext(OpenFileContext);

const TRAILING_PUNCT = /^[。，；：、！？）.,;:)!?]+/;

function FileLink({ path }: { path: string }) {
  const open = useOpenFile();
  return (
    <button type="button" className="text-[color:var(--sonnet-accent)] hover:underline" onClick={() => open?.(path)}>
      {path}
    </button>
  );
}

function linkText(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const regex = new RegExp(FILE_PATH_REGEX.source, "g");
  let cursor = 0;
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    if (match.index > cursor) out.push(text.slice(cursor, match.index));
    const end = match.index + match[0].length;
    const punct = TRAILING_PUNCT.exec(text.slice(end))?.[0] ?? "";
    out.push(<FileLink key={`${key}-${match.index}`} path={match[1]} />, punct);
    cursor = end + punct.length;
    regex.lastIndex = cursor;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

/** 把子节点里的纯文本换成「文字 + 可点击路径」，其余节点原样保留。 */
export function LinkFiles({ children }: { children: ReactNode }) {
  const open = useOpenFile();
  if (!open) return <>{children}</>;
  return <>{Children.toArray(children).flatMap((child, i) => (typeof child === "string" ? linkText(child, String(i)) : [child]))}</>;
}

/** 行内代码整段就是一个路径时，让它可点。 */
export function isFilePath(node: ReactNode): string | null {
  const text = typeof node === "string" ? node : Array.isArray(node) && node.every((n) => typeof n === "string") ? node.join("") : null;
  if (!text || isValidElement(node)) return null;
  const match = new RegExp(`^${FILE_PATH_REGEX.source}$`).exec(text.trim());
  return match ? match[1] : null;
}

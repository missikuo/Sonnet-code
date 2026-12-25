/**
 * 流式 Markdown 预处理（vibedesign 030）。
 *
 * 回答是一段一段到的，末尾经常停在半截标记上：`**加粗` 还没闭合、`[链接](http` 写了一半、
 * 代码围栏只来了 "``"。直接解析会先按普通文字显示、闭合那一刻再变成粗体 / 链接 / 代码块，
 * 字形和折行来回跳。这里只处理「最后一行」（更早的行已经定稿，渲染器按行解析行内标记），
 * 把未闭合的标记先补齐或先藏起来，让流式中途和最终结果长得一样。
 *
 * 只在 streaming 时调用；完成后用原文渲染。
 */

/** 代码围栏开/闭行（info string 不含反引号，兼容 ```ts、```c#、```ts title="x"）：与 ReplyMarkdown 共用 */
export const FENCE_OPEN_RE = /^```([^`\n]*)$/

/** 标题行（# 至 #### 后跟空白与正文）：与 ReplyMarkdown 共用，避免匹配与段落守卫失配 */
export const HEADING_RE = /^(#{1,4})\s+(.+)$/

/** 表格分隔行（`| --- | :-: |`）：渲染器（ReplyMarkdown）与流式预处理共用同一判断 */
export function isTableSeparator(line: string): boolean {
  return /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line.trim())
}

/** 正在输入的分隔行：只含 | : - 空白（包括刚换行、还是空行） */
const PARTIAL_SEPARATOR_RE = /^\s*[|:\-\s]*$/

/**
 * 流式表格（vibedesign 030）：表头行先到、分隔行还没到时，渲染器会先把表头当成一段文字画出来，
 * 分隔行一到又整块变成表格——高度和字形都跳一下。末尾是「表头 + 还没写完的分隔行」时先把它们扣住，
 * 分隔行成形（渲染器认得出）那一刻表格整体出现；之后的数据行按行流入（半截行渲染器也能画）。
 * 只扣「以 | 开头、且上一行不含 |」的表头：上一行本身含 | 时，它属于已经成形的表格；
 * 不以 | 开头的写法（`a | b`）和正文太难区分，扣住会让普通段落整行消失一下，仍按旧行为处理。
 */
function holdPartialTable(lines: string[]): string[] {
  const n = lines.length
  const isHeader = (i: number) =>
    i >= 0 && lines[i].trim().startsWith('|') && (i === 0 || !lines[i - 1].includes('|'))
  // 末行就是表头（还在输入，或刚写完还没换行）
  if (isHeader(n - 1)) return lines.slice(0, n - 1)
  // 表头 + 正在输入的分隔行（含刚换行后的空行）
  const last = lines[n - 1]
  if (n >= 2 && isHeader(n - 2) && PARTIAL_SEPARATOR_RE.test(last) && !isTableSeparator(last)) {
    return lines.slice(0, n - 2)
  }
  return lines
}

/** 去掉行内代码段，避免把代码里的 * [ ~ 当成标记 */
function maskCode(line: string): string {
  return line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length))
}

function countToken(line: string, token: string): number {
  let n = 0
  for (let i = line.indexOf(token); i >= 0; i = line.indexOf(token, i + token.length)) n += 1
  return n
}

/** 补齐 / 隐藏最后一行里未闭合的行内标记 */
export function closeInline(line: string): string {
  let out = line

  // 行内代码：反引号成对；末尾刚开了一个空的 ` 就先藏起来，否则补上闭合
  if (countToken(out, '`') % 2 === 1) {
    out = out.endsWith('`') ? out.slice(0, -1) : `${out}\``
  }

  // 链接：最后一个未完成的 [文字](地址 只显示文字，等地址闭合再变成链接
  const masked = maskCode(out)
  const open = masked.lastIndexOf('[')
  if (open >= 0) {
    const rest = out.slice(open)
    const partial =
      /^\[([^\]\n]*)$/.exec(rest) ?? // [文字
      /^\[([^\]\n]+)\]\(?$/.exec(rest) ?? // [文字] / [文字](
      /^\[([^\]\n]+)\]\([^)\s]*$/.exec(rest) // [文字](http…
    if (partial) out = out.slice(0, open) + partial[1]
  }

  // 粗体 / 删除线：成对；末尾刚出现的开标记先藏起来，已有内容就补上闭合，避免闭合时整段变粗
  for (const token of ['**', '~~']) {
    const m = maskCode(out)
    if (countToken(m, token) % 2 === 1) {
      const trimmed = out.replace(/\s+$/, '')
      if (trimmed.endsWith(token)) out = trimmed.slice(0, -token.length)
      else out = `${trimmed}${token}`
    }
  }

  // 斜体：行尾落单的 * 可能是 ** 的前半，先藏起来（列表项 "* " 不在行尾，不受影响）
  const m = maskCode(out)
  if (/(^|[^*])\*$/.test(m) && !/^\s*\*$/.test(m)) out = out.slice(0, -1)

  return out
}

export function prepareStreamingMarkdown(text: string): string {
  if (!text) return text
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let inFence = false
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (FENCE_OPEN_RE.test(lines[i])) inFence = !inFence
  }
  const last = lines[lines.length - 1]

  if (inFence) {
    // 代码块里：只来了一半的闭合围栏（` / ``）先不显示，免得它作为代码出现一下又消失
    if (/^`{1,2}$/.test(last)) lines.pop()
    return lines.join('\n')
  }

  // 正文里：只来了一半的开围栏（` / `` / ```ts title="x" 还没换行）先不显示，换行后才确定是代码块
  if (/^`{1,2}$/.test(last) || FENCE_OPEN_RE.test(last)) {
    lines.pop()
    return lines.join('\n')
  }
  // 只有 #（含尾随空白）还没有标题文字时，不先当成普通段落或半截标题画出来
  if (/^#{1,4}\s*$/.test(last)) {
    lines.pop()
    return lines.join('\n')
  }

  const held = holdPartialTable(lines)
  if (held.length !== lines.length) return held.join('\n').replace(/\n+$/, '')

  lines[lines.length - 1] = closeInline(last)
  return lines.join('\n')
}

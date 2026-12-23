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

const FENCE_RE = /^```/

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
    if (FENCE_RE.test(lines[i])) inFence = !inFence
  }
  const last = lines[lines.length - 1]

  if (inFence) {
    // 代码块里：只来了一半的闭合围栏（` / ``）先不显示，免得它作为代码出现一下又消失
    if (/^`{1,2}$/.test(last)) lines.pop()
    return lines.join('\n')
  }

  // 正文里：只来了一半的开围栏（` / `` / ```py 还没换行）先不显示，换行后才确定是代码块
  if (/^`{1,3}[\w.+-]*$/.test(last)) {
    lines.pop()
    return lines.join('\n')
  }
  // 只有 # 还没有标题文字时，不先当成普通段落画出来
  if (/^#{1,4}$/.test(last)) {
    lines.pop()
    return lines.join('\n')
  }

  lines[lines.length - 1] = closeInline(last)
  return lines.join('\n')
}

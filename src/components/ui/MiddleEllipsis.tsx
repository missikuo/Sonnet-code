import type { HTMLAttributes } from 'react'

/**
 * 中间省略（vibedesign 029）：只用于文件路径——开头的目录相近、尾部的文件名才有区分度，
 * 省略号放在中间，文件名（含扩展名）始终可见。
 * 分支名不用它：分支名保持末尾省略（.wb-t3-trunc / .sn-term-branch 等），截断时由 TooltipHost 弹全文。
 *
 * 纯 CSS 实现：头部可收缩并带省略号，尾部不收缩；窗口缩放时不用重新测量。
 * 完整文字仍在 DOM 里（头 + 尾 = 原文），读屏和复制拿到的都是全文；
 * 只有真的被截断时 TooltipHost 才弹出全文（.mid-trunc 由 Tooltip.isCut 识别）。
 */

/** 尾部最长保留的字符数；超过时只保留最后 TAIL_MIN 个字符（足够看到扩展名） */
const TAIL_MAX = 28
const TAIL_MIN = 14

export function splitMiddle(text: string, tailLength = TAIL_MIN): [head: string, tail: string] {
  const sep = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  // 尾部从最后一个分隔符开始（带上分隔符，省略号落在目录名里）
  let cut = sep > 0 ? sep : 0
  if (text.length - cut > TAIL_MAX || cut === 0) cut = Math.max(0, text.length - tailLength)
  // 不把代理对（emoji 等）劈成两半
  const code = text.charCodeAt(cut)
  if (cut > 0 && code >= 0xdc00 && code <= 0xdfff) cut -= 1
  return [text.slice(0, cut), text.slice(cut)]
}

interface MiddleEllipsisProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  text: string
  tailLength?: number
}

export function MiddleEllipsis({ text, tailLength, className, ...rest }: MiddleEllipsisProps) {
  const [head, tail] = splitMiddle(text, tailLength)
  const cls = `mid-trunc${className ? ` ${className}` : ''}`
  return (
    <span {...rest} className={cls} data-tip-full={text}>
      {head && <span className="mid-trunc-head">{head}</span>}
      <span className="mid-trunc-tail">{tail}</span>
    </span>
  )
}

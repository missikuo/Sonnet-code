import { useEffect, useRef, useState } from 'react'
import { STREAM } from '../../styles/tokens'

/** 系统「减少动效」或应用里关掉视觉效果（.nomotion）时不做缓冲，到多少显示多少。 */
function motionReduced(): boolean {
  return (
    document.documentElement.classList.contains('nomotion') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 不把代理对（emoji / 生僻字）劈成两半 */
function safeCut(text: string, n: number): number {
  if (n <= 0 || n >= text.length) return Math.max(0, Math.min(n, text.length))
  const code = text.charCodeAt(n)
  return code >= 0xdc00 && code <= 0xdfff ? n + 1 : n
}

/**
 * 流式文字匀速输出（vibedesign 030）。
 *
 * 模型往往一阵一阵地吐字：一次来几十个字、然后停顿。直接渲染就是「卡一下、跳一大段」。
 * 这里把收到的文字放进缓冲，按稳定速度逐帧放出：
 * - 平时按 STREAM.baseCps 匀速；
 * - 积压变多时提速，让显示进度始终只落后约 STREAM.lagMs（积压 / lag 作为下限速度），不会越落越远；
 * - streaming 结束（完成 / 停止）立即把剩余部分一次放完；
 * - 减少动效时不缓冲；挂载时已有的文字直接显示；
 * - 文字被替换（不是在末尾追加，比如重新生成）时直接跳到新文字。
 */
export function useSmoothStream(text: string, streaming: boolean): string {
  // 挂载时已经在屏上的文字（例如切回一个正在运行的会话）直接显示，只缓冲之后新到的部分
  const [, setShown] = useState(text.length)
  const shownRef = useRef(text.length)
  const targetRef = useRef(text)
  const carry = useRef(0)
  const frame = useRef<number | undefined>(undefined)

  // 记下目标；不是追加（被替换 / 变短）时直接对齐，不从头再放一遍
  const prev = targetRef.current
  targetRef.current = text
  if (!text.startsWith(prev.slice(0, shownRef.current))) {
    shownRef.current = text.length
    carry.current = 0
  }

  useEffect(() => {
    const stop = () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
    if (!streaming || motionReduced()) {
      stop()
      shownRef.current = text.length
      carry.current = 0
      setShown(text.length)
      return
    }
    if (shownRef.current >= text.length) {
      setShown(shownRef.current)
      return
    }
    if (frame.current !== undefined) return
    let last = performance.now()
    const tick = (now: number) => {
      const target = targetRef.current
      const dt = Math.min(now - last, STREAM.maxFrameMs)
      last = now
      const backlog = target.length - shownRef.current
      if (backlog <= 0) {
        frame.current = undefined
        return
      }
      // 速度 = max(基础速度, 积压 / 允许落后的时长)：积压越多放得越快
      const cps = Math.max(STREAM.baseCps, (backlog * 1000) / STREAM.lagMs)
      carry.current += (cps * dt) / 1000
      const step = Math.floor(carry.current)
      if (step > 0) {
        carry.current -= step
        shownRef.current = safeCut(target, shownRef.current + step)
        setShown(shownRef.current)
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }, [text, streaming])

  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    },
    [],
  )

  if (!streaming) return text
  return text.slice(0, Math.min(shownRef.current, text.length))
}

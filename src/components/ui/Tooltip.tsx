import { TipBubble } from '../tahoeui/sonnet/DialogSurface'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { durationMs } from '../../styles/tokens'
import { overlayPosition, type OverlayPlacement } from './overlayPosition'

interface TipState {
  text: string
  anchor: DOMRect
  left: number
  top: number
  /** overflow：被截断文字的全文提示，贴在文字上方、与文字起点对齐（vibedesign 029） */
  overflow: boolean
  placement?: OverlayPlacement
}

const TIP_ID = 'sonnet-tooltip'

/** 文字是否真的被截断：单行省略号看 scrollWidth，多行 line-clamp 看 scrollHeight。 */
function isCut(el: HTMLElement): boolean {
  // 中间省略（MiddleEllipsis）：头或尾任一段被截断即视为截断
  if (el.classList.contains('mid-trunc')) {
    return Array.from(el.children).some((child) => isCut(child as HTMLElement))
  }
  if (el.clientWidth === 0) return false
  const style = getComputedStyle(el)
  if (style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) return true
  const clamp = style.getPropertyValue('-webkit-line-clamp')
  return !!clamp && clamp !== 'none' && el.scrollHeight > el.clientHeight + 1
}

/**
 * 找悬停 / 聚焦目标对应的提示：
 * 1. 显式的 [data-tip]；
 * 2. 否则向上最多 4 层找「确实被截断」的文字（省略号或 line-clamp），只在截断时用全文做提示，
 *    放得下的文字不弹重复气泡。[data-tip-off] 或自带原生 title 的区域跳过。
 */
function findTip(target: HTMLElement | null): { el: HTMLElement; text: string; overflow: boolean } | null {
  const explicit = target?.closest<HTMLElement>('[data-tip]') ?? null
  if (explicit) return explicit.dataset.tip ? { el: explicit, text: explicit.dataset.tip, overflow: false } : null
  let el = target
  for (let depth = 0; el && depth < 4; depth += 1, el = el.parentElement) {
    if (el.closest('[data-tip-off], .tip, .composer, [contenteditable="true"], input, textarea')) return null
    if (isCut(el)) {
      if (el.closest('[title]')) return null
      // 中间省略的某一段被截断：提示锚在整段文字上，全文取 data-tip-full
      el = el.closest<HTMLElement>('.mid-trunc') ?? el
      const text = (el.dataset.tipFull ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()
      return text ? { el, text, overflow: true } : null
    }
  }
  return null
}

export function TooltipHost() {
  const [tip, setTip] = useState<TipState | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const describedElRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return
    const el = tipRef.current
    let { left, top, placement } = overlayPosition(el, tip.anchor, !tip.overflow)
    if (tip.overflow) {
      // 截断全文：优先放在文字正上方，文字起点与提示里的文字起点对齐，避开下一行的浏览路径
      const style = getComputedStyle(el)
      const unit = parseFloat(style.getPropertyValue('--unit')) || 3
      const gap = parseFloat(style.getPropertyValue('--menu-offset')) || 2 * unit
      const inset = parseFloat(style.getPropertyValue('--viewport-inset')) || 4 * unit
      const above = tip.anchor.top - gap - el.offsetHeight
      if (above >= inset) {
        top = above
        placement = 'above'
      }
      const padLeft = parseFloat(style.paddingLeft) || 0
      left = Math.max(inset, Math.min(tip.anchor.left - padLeft, window.innerWidth - inset - el.offsetWidth))
    }
    if (Math.abs(left - tip.left) > 0.5 || Math.abs(top - tip.top) > 0.5 || placement !== tip.placement) {
      setTip((prev) => (prev ? { ...prev, left, top, placement } : null))
    }
  }, [tip])

  useEffect(() => {
    let timer: number | undefined
    let activeTarget: HTMLElement | null = null
    // vibedesign 025：第一次悬停等 500ms；提示出现过后 400ms 内移到邻近按钮立即显示（同组暖启动）
    let warmUntil = 0
    // 按下过的触发器：在指针离开它之前不再弹出提示
    let pressedTarget: HTMLElement | null = null

    const clearDescribed = () => {
      if (describedElRef.current) {
        if (describedElRef.current.getAttribute('aria-describedby') === TIP_ID) {
          describedElRef.current.removeAttribute('aria-describedby')
        }
        describedElRef.current = null
      }
    }

    const clear = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
      if (activeTarget && describedElRef.current) {
        warmUntil = performance.now() + durationMs.tooltipGroupGrace
      }
      activeTarget = null
      clearDescribed()
      setTip(null)
    }

    const showFor = (target: HTMLElement | null, delay: number) => {
      const found = findTip(target)
      const match = found?.el ?? null
      if (!found || !match || match === activeTarget || match === pressedTarget) return
      clear()
      activeTarget = match
      const { text, overflow } = found
      const wait = performance.now() < warmUntil ? 0 : delay
      timer = window.setTimeout(() => {
        if (!match.isConnected) {
          clear()
          return
        }
        const anchor = match.getBoundingClientRect()
        if (anchor.width === 0 && anchor.height === 0) return
        if (!match.hasAttribute('aria-describedby')) {
          match.setAttribute('aria-describedby', TIP_ID)
          describedElRef.current = match
        }
        setTip({ text, anchor, left: anchor.left, top: anchor.bottom, overflow })
      }, wait)
    }

    const onOver = (event: MouseEvent) => {
      showFor(event.target as HTMLElement | null, durationMs.tooltipHover)
    }

    const onOut = (event: MouseEvent) => {
      const related = event.relatedTarget as Node | null
      if (pressedTarget && (!related || !pressedTarget.contains(related))) pressedTarget = null
      if (!activeTarget) return
      if (!related || !activeTarget.contains(related)) clear()
    }

    const onDown = (event: MouseEvent) => {
      pressedTarget = findTip(event.target as HTMLElement | null)?.el ?? null
      clear()
      warmUntil = 0
    }

    const onFocusIn = (event: FocusEvent) => {
      showFor(event.target as HTMLElement | null, durationMs.tooltipFocus)
    }

    const onFocusOut = () => clear()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear()
    }

    document.addEventListener('mouseover', onOver)
    document.addEventListener('mouseout', onOut)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    window.addEventListener('keydown', onKey, true)
    return () => {
      clear()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', clear, true)
      window.removeEventListener('resize', clear)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  if (!tip) return null
  return (
    <div id={TIP_ID} ref={tipRef} role="tooltip" className={`tip show tip-tahoe${tip.overflow ? ' full' : ''}`} data-placement={tip.placement} style={{ left: tip.left, top: tip.top }}>
      <TipBubble>{tip.text}</TipBubble>
    </div>
  )
}

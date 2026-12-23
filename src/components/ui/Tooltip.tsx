import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { durationMs } from '../../styles/tokens'
import { overlayPosition } from './overlayPosition'

interface TipState {
  text: string
  anchor: DOMRect
  left: number
  top: number
}

const TIP_ID = 'sonnet-tooltip'

export function TooltipHost() {
  const [tip, setTip] = useState<TipState | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const describedElRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return
    const { left, top } = overlayPosition(tipRef.current, tip.anchor, true)
    if (Math.abs(left - tip.left) > 0.5 || Math.abs(top - tip.top) > 0.5) {
      setTip((prev) => (prev ? { ...prev, left, top } : null))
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
      const match = target?.closest<HTMLElement>('[data-tip]') ?? null
      if (!match || match === activeTarget || match === pressedTarget) return
      clear()
      activeTarget = match
      const text = match.dataset.tip
      if (!text) return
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
        setTip({ text, anchor, left: anchor.left, top: anchor.bottom })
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
      pressedTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]') ?? null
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
    <div id={TIP_ID} ref={tipRef} role="tooltip" className="tip show" style={{ left: tip.left, top: tip.top }}>
      {tip.text}
    </div>
  )
}

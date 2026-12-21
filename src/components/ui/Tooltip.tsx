import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { durationMs } from '../../styles/tokens'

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
    const rect = tipRef.current.getBoundingClientRect()
    const pad = 8
    let left = tip.anchor.left + tip.anchor.width / 2 - rect.width / 2
    left = Math.min(Math.max(pad, left), Math.max(pad, window.innerWidth - rect.width - pad))
    const belowTop = tip.anchor.bottom + 8
    const top =
      belowTop + rect.height > window.innerHeight - pad
        ? Math.max(pad, tip.anchor.top - rect.height - 8)
        : belowTop
    if (Math.abs(left - tip.left) > 0.5 || Math.abs(top - tip.top) > 0.5) {
      setTip((prev) => (prev ? { ...prev, left, top } : null))
    }
  }, [tip])

  useEffect(() => {
    let timer: number | undefined
    let activeTarget: HTMLElement | null = null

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
      activeTarget = null
      clearDescribed()
      setTip(null)
    }

    const showFor = (target: HTMLElement | null, delay: number) => {
      const match = target?.closest<HTMLElement>('[data-tip]') ?? null
      if (!match || match === activeTarget) return
      clear()
      activeTarget = match
      const text = match.dataset.tip
      if (!text) return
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
        setTip({ text, anchor, left: anchor.left, top: anchor.bottom + 8 })
      }, delay)
    }

    const onOver = (event: MouseEvent) => {
      showFor(event.target as HTMLElement | null, durationMs.tooltipHover)
    }

    const onOut = (event: MouseEvent) => {
      if (!activeTarget) return
      const related = event.relatedTarget as Node | null
      if (!related || !activeTarget.contains(related)) clear()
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
    document.addEventListener('mousedown', clear)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    window.addEventListener('keydown', onKey, true)
    return () => {
      clear()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('mousedown', clear)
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

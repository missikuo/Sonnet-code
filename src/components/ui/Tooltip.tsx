import { useEffect, useState } from 'react'

interface TipState {
  text: string
  left: number
  top: number
}

export function TooltipHost() {
  const [tip, setTip] = useState<TipState | null>(null)

  useEffect(() => {
    let timer: number | undefined
    let activeTarget: HTMLElement | null = null

    const clear = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
      activeTarget = null
      setTip(null)
    }

    const onOver = (event: MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]')
      if (!target || target === activeTarget) return
      clear()
      activeTarget = target
      const text = target.dataset.tip
      if (!text) return
      timer = window.setTimeout(() => {
        const rect = target.getBoundingClientRect()
        const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 40), window.innerWidth - 180)
        const top = rect.bottom + 8 + 26 > window.innerHeight ? rect.top - 30 : rect.bottom + 8
        setTip({ text, left, top })
      }, 450)
    }

    const onOut = (event: MouseEvent) => {
      if (!activeTarget) return
      const related = event.relatedTarget as Node | null
      if (!related || !activeTarget.contains(related)) clear()
    }

    document.addEventListener('mouseover', onOver)
    document.addEventListener('mouseout', onOut)
    document.addEventListener('mousedown', clear)
    return () => {
      clear()
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('mousedown', clear)
    }
  }, [])

  if (!tip) return null
  return (
    <div className="tip show" style={{ left: tip.left, top: tip.top }}>
      {tip.text}
    </div>
  )
}

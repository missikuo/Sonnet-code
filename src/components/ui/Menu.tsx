import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../visual'
import type { MenuEntry } from '../../features/context'

export interface MenuState {
  anchor: DOMRect
  entries: MenuEntry[]
}

interface MenuProps {
  state: MenuState | null
  onClose: () => void
}

export function Menu({ state, onClose }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 })

  useLayoutEffect(() => {
    if (!state || !ref.current) return
    const rect = ref.current.getBoundingClientRect()
    const pad = 8
    let left = state.anchor.left
    let top = state.anchor.bottom + 4
    if (left + rect.width > window.innerWidth - pad) {
      left = Math.max(pad, state.anchor.right - rect.width)
    }
    if (top + rect.height > window.innerHeight - pad) {
      top = Math.max(pad, state.anchor.top - rect.height - 4)
    }
    setPos({ left, top })
  }, [state])

  useEffect(() => {
    if (!state) return
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [state, onClose])

  if (!state) return null

  return (
    <div
      ref={ref}
      className="pop show"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
    >
      {state.entries.map((entry, idx) =>
        entry.heading ? (
          <div key={`h-${idx}`} className={idx > 0 ? 'mh mgap' : 'mh'}>
            {entry.label}
          </div>
        ) : (
          <button
            key={`i-${idx}-${entry.label}`}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={`mi ${entry.danger ? 'dg' : ''} ${entry.disabled ? 'dis' : ''}`.trim()}
            onClick={() => {
              onClose()
              void entry.run?.()
            }}
          >
            {entry.icon}
            <span>{entry.label}</span>
            {entry.checked ? (
              <span className="ck" aria-hidden="true">
                <Icon name="check" size={13} />
              </span>
            ) : entry.hint ? (
              <span className="r">{entry.hint}</span>
            ) : null}
          </button>
        ),
      )}
    </div>
  )
}

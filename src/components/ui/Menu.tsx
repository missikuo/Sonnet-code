import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../visual'
import type { MenuEntry } from '../../features/context'

export interface MenuState {
  anchor: DOMRect
  anchorEl?: HTMLElement | null
  entries: MenuEntry[]
}

interface MenuProps {
  state: MenuState | null
  onClose: () => void
  onError?: (error: unknown) => void
}

export function Menu({ state, onClose, onError }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const shouldRestoreRef = useRef(false)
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
    shouldRestoreRef.current = true
    returnFocusRef.current =
      state.anchorEl ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)

    const getItems = () =>
      Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])

    const frame = requestAnimationFrame(() => {
      const items = getItems()
      if (items.length > 0) items[0].focus()
    })

    const closeWithFocusRestore = (restore: boolean) => {
      shouldRestoreRef.current = restore
      onClose()
    }

    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (ref.current?.contains(target)) return
      if (state.anchorEl && state.anchorEl.contains(target)) {
        // Ignore mousedown on the trigger itself so click toggles instead of reopen-bounce
        closeWithFocusRestore(false)
        return
      }
      closeWithFocusRestore(false)
    }

    const onScroll = (event: Event) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) {
        return
      }
      closeWithFocusRestore(false)
    }

    const onResize = () => closeWithFocusRestore(false)

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        closeWithFocusRestore(true)
        return
      }
      if (event.key === 'Tab') {
        closeWithFocusRestore(false)
        return
      }
      const items = getItems()
      if (items.length === 0) return
      const curIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const next = curIdx < 0 ? 0 : (curIdx + 1) % items.length
        items[next].focus()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        const next = curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length
        items[next].focus()
      } else if (event.key === 'Home') {
        event.preventDefault()
        items[0].focus()
      } else if (event.key === 'End') {
        event.preventDefault()
        items[items.length - 1].focus()
      } else if ((event.key === 'Enter' || event.key === ' ') && curIdx >= 0) {
        event.preventDefault()
        items[curIdx].click()
      }
    }

    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onKey, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('keydown', onKey, true)
      const prev = returnFocusRef.current
      const restore = shouldRestoreRef.current
      returnFocusRef.current = null
      if (restore && prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus())
      }
    }
  }, [state, onClose])

  if (!state) return null

  return (
    <div ref={ref} className="pop show" role="menu" style={{ left: pos.left, top: pos.top }}>
      {state.entries.map((entry, idx) =>
        entry.heading ? (
          <div key={`h-${idx}`} className={idx > 0 ? 'mh mgap' : 'mh'} role="presentation">
            {entry.label}
          </div>
        ) : (
          <button
            key={`i-${idx}-${entry.label}`}
            type="button"
            role={entry.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={entry.checked !== undefined ? Boolean(entry.checked) : undefined}
            disabled={entry.disabled}
            className={`mi ${entry.danger ? 'dg' : ''} ${entry.disabled ? 'dis' : ''}`.trim()}
            onClick={() => {
              shouldRestoreRef.current = false
              onClose()
              void Promise.resolve(entry.run?.()).catch((error: unknown) => {
                if (onError) onError(error)
                else console.error('菜单操作失败', error)
              })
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

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../visual'
import { Picker } from './Picker'
import './picker.css'
import type { MenuEntry, ViewProps } from '../../features/context'
import type { DesktopSnapshot } from '../../ipc'

export interface MenuState {
  anchor: DOMRect
  anchorEl?: HTMLElement | null
  entries: Parameters<ViewProps['menu']>[1]
}

interface MenuProps {
  state: MenuState | null
  snapshot: DesktopSnapshot
  onClose: () => void
  onError?: (error: unknown) => void
}

export function Menu({ state, snapshot, onClose, onError }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const entries = typeof state?.entries === 'function' ? state.entries(snapshot) : state?.entries ?? []
  const picker = entries[0]?.searchPlaceholder
  const close = useRef(onClose)
  close.current = onClose
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const shouldRestoreRef = useRef(false)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 })

  useLayoutEffect(() => {
    if (!state || !ref.current) return
    const element = ref.current
    const position = () => {
      const rect = element.getBoundingClientRect()
      const pad = 8
      const left = Math.max(pad, Math.min(state.anchor.left, window.innerWidth - rect.width - pad))
      const below = state.anchor.bottom + 4
      const above = state.anchor.top - rect.height - 4
      const top = below + rect.height <= window.innerHeight - pad ? below : Math.max(pad, above)
      setPos({ left, top })
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(element)
    return () => observer.disconnect()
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
      const input = ref.current?.querySelector('input')
      if (input) input.focus()
      else items[0]?.focus()
    })

    const closeWithFocusRestore = (restore: boolean) => {
      shouldRestoreRef.current = restore
      close.current()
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
      if (event.isComposing) return
      if (event.target instanceof HTMLInputElement) {
        if (event.key === 'Enter') {
          event.preventDefault()
          ref.current?.querySelector<HTMLButtonElement>('.choice-row button[role]:not(:disabled)')?.click()
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        closeWithFocusRestore(true)
        return
      }
      if (event.key === 'Tab') {
        if (picker) {
          const focusable = Array.from(ref.current?.querySelectorAll<HTMLElement>('input,button:not(:disabled)') ?? [])
          const index = focusable.indexOf(document.activeElement as HTMLElement)
          event.preventDefault()
          focusable[(index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]?.focus()
          return
        }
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
  }, [state, picker])

  if (!state) return null

  const choose = (entry: MenuEntry) => {
    shouldRestoreRef.current = false
    onClose()
    void Promise.resolve().then(() => entry.run?.()).catch((error: unknown) => {
      if (onError) onError(error)
      else console.error('菜单操作失败', error)
    })
  }
  return (
    <div ref={ref} className="pop show" role="menu" style={{ left: pos.left, top: pos.top }}>
      {picker ? <Picker key={picker} entries={entries} choose={choose} onError={onError} /> : entries.map((entry, idx) =>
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
            onClick={() => choose(entry)}
          >
            {entry.icon}
            <span>{entry.label}</span>
            {entry.checked ? (
              <span className="ck" aria-hidden="true">
                <Icon name="check" size={13} />
              </span>
            ) : null}
            {entry.hint && (!entry.checked || entry.account) && <span className="r">{entry.hint}</span>}
          </button>
        ),
      )}
    </div>
  )
}

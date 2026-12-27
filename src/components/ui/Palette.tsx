import { TInput, TButton } from "../tahoeui/sonnet/controls";
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Icon, Loader } from '../visual'
import { durationMs } from '../../styles/tokens'

export interface PaletteItem {
  id: string
  group: string
  label: string
  detail?: string
  hint?: string
  leading?: ReactNode
  run: () => void | Promise<unknown>
}

interface PaletteProps {
  open: boolean
  items: PaletteItem[]
  onClose: () => void
  onError?: (error: unknown) => void
  search?: (query: string) => Promise<PaletteItem[]>
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function Palette({ open, items, onClose, onError, search }: PaletteProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [remoteItems, setRemoteItems] = useState<PaletteItem[]>([])
  const [searching, setSearching] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const restoreOnCloseRef = useRef(false)
  const searchSeqRef = useRef(0)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const base = !q
      ? items
      : items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.group.toLowerCase().includes(q) ||
            (item.detail?.toLowerCase().includes(q) ?? false),
        )
    if (remoteItems.length === 0) return base
    const seen = new Set(base.map((i) => i.id))
    return [...base, ...remoteItems.filter((i) => !seen.has(i.id))]
  }, [items, query, remoteItems])

  useEffect(() => {
    if (!open || !search) {
      setRemoteItems([])
      setSearching(false)
      return
    }
    const q = query.trim()
    if (!q) {
      setRemoteItems([])
      setSearching(false)
      return
    }
    const seq = ++searchSeqRef.current
    setSearching(true)
    const timer = window.setTimeout(() => {
      void search(q)
        .then((res) => {
          if (searchSeqRef.current === seq) {
            setRemoteItems(res)
            setSearching(false)
          }
        })
        .catch(() => {
          if (searchSeqRef.current === seq) {
            setRemoteItems([])
            setSearching(false)
          }
        })
    }, durationMs.paletteSearch)
    return () => window.clearTimeout(timer)
  }, [open, query, search])

  useEffect(() => {
    if (!open) return
    restoreOnCloseRef.current = true
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setActive(0)
    setRemoteItems([])
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      cancelAnimationFrame(frame)
      const prev = returnFocusRef.current
      const restore = restoreOnCloseRef.current
      returnFocusRef.current = null
      if (restore && prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus())
      }
    }
  }, [open])

  useEffect(() => {
    if (active >= filtered.length) setActive(0)
  }, [filtered.length, active])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-pal-idx="${active}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [open, active, filtered.length])

  const executeItem = (target: PaletteItem) => {
    restoreOnCloseRef.current = false
    onClose()
    void Promise.resolve(target.run()).catch((error: unknown) => {
      if (onError) onError(error)
      else console.error('命令执行失败', error)
    })
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Tab') {
        const root = rootRef.current
        if (!root) return
        const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        if (focusables.length === 0) {
          event.preventDefault()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const cur = document.activeElement as HTMLElement | null
        if (!cur || !root.contains(cur)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        } else if (event.shiftKey && cur === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && cur === last) {
          event.preventDefault()
          first.focus()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        restoreOnCloseRef.current = true
        onClose()
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((prev) => (filtered.length ? (prev + 1) % filtered.length : 0))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0))
      } else if (event.key === 'Enter' && filtered[active]) {
        event.preventDefault()
        executeItem(filtered[active])
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, filtered, active, onClose, onError])

  if (!open) return null

  const groups: string[] = []
  for (const item of filtered) {
    if (!groups.includes(item.group)) groups.push(item.group)
  }

  const activeItem = filtered[active]
  let flatIndex = -1

  return (
    <>
      <div
        className="scrim show clear"
        onMouseDown={() => {
          restoreOnCloseRef.current = true
          onClose()
        }}
      />
      <div ref={rootRef} className="pal show" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="field">
          {searching ? <Loader kind="searching" size={14} /> : <Icon name="search" size={14} />}
          <TInput
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="palres"
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? `pal-opt-${activeItem.id}` : undefined}
            placeholder="搜索会话、文件、笔记或命令"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div id="palres" ref={listRef} role="listbox" aria-label="命令与搜索结果">
          {filtered.length === 0 ? (
            <div className="blank">没有匹配的结果</div>
          ) : (
            groups.map((group) => (
              <div key={group} role="group" aria-label={group}>
                <div className="mh" role="presentation">
                  {group}
                </div>
                {filtered
                  .filter((item) => item.group === group)
                  .map((item) => {
                    flatIndex += 1
                    const idx = flatIndex
                    return (
                      <TButton variant="ghost" size="compact" data-layout="sonnet"
                        key={item.id}
                        id={`pal-opt-${item.id}`}
                        data-pal-idx={idx}
                        type="button"
                        role="option"
                        aria-selected={idx === active}
                        className={`mi ${idx === active ? 'hl' : ''}`.trim()}
                        onMouseEnter={() => setActive(idx)}
                        onClick={() => executeItem(item)}
                      >
                        {item.leading}
                        <span>{item.label}</span>
                        {item.detail && <small>{item.detail}</small>}
                        {item.hint && <kbd>{item.hint}</kbd>}
                      </TButton>
                    )
                  })}
              </div>
            ))
          )}
        </div>
      </div>
    </>
  )
}

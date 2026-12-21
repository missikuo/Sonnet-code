import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../visual'

export interface PaletteItem {
  id: string
  group: string
  label: string
  detail?: string
  hint?: string
  run: () => void | Promise<unknown>
}

interface PaletteProps {
  open: boolean
  items: PaletteItem[]
  onClose: () => void
}

export function Palette({ open, items, onClose }: PaletteProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.detail?.toLowerCase().includes(q) ?? false),
    )
  }, [items, query])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  useEffect(() => {
    if (active >= filtered.length) setActive(0)
  }, [filtered.length, active])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((prev) => (filtered.length ? (prev + 1) % filtered.length : 0))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0))
      } else if (event.key === 'Enter' && filtered[active]) {
        event.preventDefault()
        const target = filtered[active]
        onClose()
        void target.run()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, filtered, active, onClose])

  if (!open) return null

  const groups: string[] = []
  for (const item of filtered) {
    if (!groups.includes(item.group)) groups.push(item.group)
  }

  let flatIndex = -1

  return (
    <>
      <div className="scrim show clear" onMouseDown={onClose} />
      <div className="pal show" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="field">
          <Icon name="search" size={14} />
          <input
            ref={inputRef}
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
        <div id="palres">
          {filtered.length === 0 ? (
            <div className="blank">没有匹配的结果</div>
          ) : (
            groups.map((group) => (
              <div key={group}>
                <div className="mh">{group}</div>
                {filtered
                  .filter((item) => item.group === group)
                  .map((item) => {
                    flatIndex += 1
                    const idx = flatIndex
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`mi ${idx === active ? 'hl' : ''}`.trim()}
                        onMouseEnter={() => setActive(idx)}
                        onClick={() => {
                          onClose()
                          void item.run()
                        }}
                      >
                        <span>{item.label}</span>
                        {item.detail && <small>{item.detail}</small>}
                        {item.hint && <kbd>{item.hint}</kbd>}
                      </button>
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

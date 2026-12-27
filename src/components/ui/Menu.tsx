import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Picker } from './Picker'
import { ModelPicker } from './ModelPicker'
import { PermissionPicker } from './PermissionPicker'
import { overlayPosition } from './overlayPosition'
import './picker.css'
import { TahoeIsland } from '../tahoeui/sonnet/TahoeIsland'
import { MenuHeading, MenuRow, MenuSeparator, MenuSurface } from '../tahoeui/sonnet/MenuSurface'
import type { MenuEntry, ViewProps } from '../../features/context'
import type { DesktopSnapshot } from '../../ipc'

export interface MenuState {
  anchor: DOMRect
  anchorEl?: HTMLElement | null
  /** 右键菜单：在光标处弹出（anchorEl 仍用于焦点归还） */
  point?: { x: number; y: number }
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
  const modelPicker = entries[0]?.modelPicker
  const permissionPicker = entries[0]?.permissionPicker
  const picker = modelPicker ? 'model' : permissionPicker ? 'permission' : entries[0]?.searchPlaceholder
  const close = useRef(onClose)
  close.current = onClose
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const shouldRestoreRef = useRef(false)
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight?: number; placement?: 'below' | 'above' }>({ left: -9999, top: -9999 })

  useLayoutEffect(() => {
    if (!state || !ref.current) return
    const element = ref.current
    const position = () => {
      const anchor = state.point
        ? new DOMRect(state.point.x, state.point.y, 0, 0)
        : (state.anchorEl?.getBoundingClientRect() ?? state.anchor)
      setPos(overlayPosition(element, anchor))
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(element)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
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

    // 触发器的打开态：aria-expanded 同时驱动样式（按下底色），关闭时还原
    const anchorEl = state.anchorEl
    const prevExpanded = anchorEl?.getAttribute('aria-expanded') ?? null
    anchorEl?.setAttribute('aria-expanded', 'true')

    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (ref.current?.contains(target)) return
      if (anchorEl?.contains(target)) {
        // 再点一次触发器 = 收起：吞掉这次 click，免得触发器的 onClick 又把菜单打开
        if (event.button !== 0) return
        const swallow = (click: MouseEvent) => {
          if (anchorEl.contains(click.target as Node)) {
            click.stopPropagation()
            click.preventDefault()
          }
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        // 没有产生 click（拖出触发器再松开）时也要撤掉
        window.addEventListener('mouseup', () => setTimeout(() => window.removeEventListener('click', swallow, true)), { capture: true, once: true })
        closeWithFocusRestore(true)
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

    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      // 模型选择器自己处理 ↑/↓/Enter（焦点留在搜索框，aria-activedescendant 指向高亮行）；这里只管 Esc / Tab
      if (picker === 'model' && !['Escape', 'Tab'].includes(event.key)) return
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
    window.addEventListener('keydown', onKey, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('keydown', onKey, true)
      if (prevExpanded !== null && prevExpanded !== 'true') anchorEl?.setAttribute('aria-expanded', prevExpanded)
      else if (anchorEl?.hasAttribute('aria-haspopup')) anchorEl.setAttribute('aria-expanded', 'false')
      else anchorEl?.removeAttribute('aria-expanded')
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
    state.anchorEl?.focus({ preventScroll: true })
    onClose()
    void Promise.resolve().then(() => entry.run?.()).catch((error: unknown) => {
      if (onError) onError(error)
      else console.error('菜单操作失败', error)
    })
  }
  const chooseRun = (run: () => void | Promise<unknown>) => choose({ label: '', run })
  return (
    <div
      ref={ref}
      className="pop show pop-tahoe"
      data-placement={pos.placement}
      role={modelPicker || permissionPicker ? 'dialog' : 'menu'}
      aria-label={modelPicker ? '选择模型' : permissionPicker ? '访问权限' : undefined}
      style={{ left: pos.left, top: pos.top, '--pop-room': pos.maxHeight === undefined ? undefined : `${pos.maxHeight}px` } as CSSProperties}
    >
      {modelPicker || permissionPicker || picker ? (
        // Tahoe UI 实验：模型 / 权限 / 搜索选择器也放进 Tahoe 浮层
        <MenuSurface>
          {modelPicker ? <ModelPicker data={modelPicker} choose={chooseRun} onError={onError} /> : permissionPicker ? <PermissionPicker data={permissionPicker} onError={onError} /> : <Picker key={picker} entries={entries} choose={choose} onError={onError} />}
        </MenuSurface>
      ) : (
        // Tahoe UI 实验：普通菜单用 Tahoe 的浮层与菜单行；模型 / 权限 / 搜索选择器保持原样
        <TahoeIsland>
          <MenuSurface>
            {entries.map((entry, idx) =>
              entry.separator ? (
                <MenuSeparator key={`s-${idx}`} />
              ) : entry.heading ? (
                <MenuHeading key={`h-${idx}`} gap={idx > 0}>
                  {entry.label}
                </MenuHeading>
              ) : (
                <MenuRow
                  key={`i-${idx}-${entry.label}`}
                  role={entry.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                  checked={entry.checked !== undefined ? Boolean(entry.checked) : undefined}
                  disabled={entry.disabled}
                  danger={entry.danger}
                  icon={entry.icon}
                  label={entry.label}
                  hint={entry.hint && (!entry.checked || entry.account) ? entry.hint : undefined}
                  onClick={() => choose(entry)}
                />
              ),
            )}
          </MenuSurface>
        </TahoeIsland>
      )}
    </div>
  )
}

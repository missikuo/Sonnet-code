import type { ViewProps, MenuEntry } from '../../features/context'
import type { DesktopSnapshot } from '../../ipc'
import { TahoeMenu } from '../tahoeui/sonnet/TahoeMenu'
import { TahoeModelMenu, TahoePermissionMenu } from '../tahoeui/sonnet/TahoePickers'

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

/**
 * Sonnet 的菜单入口（wb.menu）。Tahoe UI 实验（方向 B）：全部交给 Tahoe Dropdown——
 * 普通 / 带搜索的菜单走 TahoeMenu，模型和权限选择走 TahoePickers；
 * 定位用 anchor（触发元素，右键时是光标位置），键盘、点外面关闭、滑动高亮都由 Tahoe 负责。
 */
export function Menu({ state, snapshot, onClose, onError }: MenuProps) {
  if (!state) return null
  const entries = typeof state.entries === 'function' ? state.entries(snapshot) : state.entries
  const anchor = state.point
    ? { getBoundingClientRect: () => new DOMRect(state.point!.x, state.point!.y, 0, 0) }
    : state.anchorEl ?? { getBoundingClientRect: () => state.anchor }
  const key = `${state.anchor.x},${state.anchor.y},${state.point?.x ?? ''},${entries.length}`

  const choose = (entry: MenuEntry) => {
    state.anchorEl?.focus({ preventScroll: true })
    onClose()
    void Promise.resolve().then(() => entry.run?.()).catch((error: unknown) => {
      if (onError) onError(error)
      else console.error('菜单操作失败', error)
    })
  }
  const chooseRun = (run: () => void | Promise<unknown>) => choose({ label: '', run })

  const modelPicker = entries[0]?.modelPicker
  const permissionPicker = entries[0]?.permissionPicker
  if (modelPicker) return <TahoeModelMenu key={key} data={modelPicker} anchor={anchor} onClose={onClose} choose={chooseRun} onError={onError} />
  if (permissionPicker) return <TahoePermissionMenu key={key} data={permissionPicker} anchor={anchor} onClose={onClose} onError={onError} />
  return <TahoeMenu key={key} entries={entries} anchor={anchor} onClose={onClose} onChoose={choose} />
}

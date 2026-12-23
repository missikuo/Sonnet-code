export interface ToastState {
  message: string
  hasUndo: boolean
  /** error：操作失败，需要用户看到——不自动消失、以 alert 播报 */
  tone?: 'info' | 'error'
}

interface ToastProps {
  state: ToastState | null
  onUndo: () => void
  onDismiss?: () => void
  onPauseChange?: (paused: boolean) => void
}

export function Toast({ state, onUndo, onDismiss, onPauseChange }: ToastProps) {
  if (!state) return null
  return (
    <div
      className={state.tone === 'error' ? 'toast show error' : 'toast show'}
      role={state.tone === 'error' ? 'alert' : 'status'}
      aria-live={state.tone === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => onPauseChange?.(true)}
      onMouseLeave={() => onPauseChange?.(false)}
      onFocus={() => onPauseChange?.(true)}
      onBlur={() => onPauseChange?.(false)}
    >
      <span>{state.message}</span>
      {state.hasUndo && (
        <button type="button" className="btn ghost" onClick={onUndo}>
          撤销 <kbd>Ctrl Z</kbd>
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          className="ib toast-close"
          aria-label="关闭提示"
          onClick={onDismiss}
        >
          ×
        </button>
      )}
    </div>
  )
}

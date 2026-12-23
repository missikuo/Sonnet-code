export interface ToastState {
  message: string
  hasUndo: boolean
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
      className="toast show"
      role="status"
      aria-live="polite"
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
          className="ib"
          aria-label="关闭提示"
          style={{ width: 20, height: 20, marginLeft: "var(--space-1)" }}
          onClick={onDismiss}
        >
          ×
        </button>
      )}
    </div>
  )
}

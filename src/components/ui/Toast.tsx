export interface ToastState {
  message: string
  hasUndo: boolean
}

interface ToastProps {
  state: ToastState | null
  onUndo: () => void
}

export function Toast({ state, onUndo }: ToastProps) {
  if (!state) return null
  return (
    <div className="toast show" role="status" aria-live="polite">
      <span>{state.message}</span>
      {state.hasUndo && (
        <button type="button" className="btn ghost" onClick={onUndo}>
          撤销 <kbd>Ctrl Z</kbd>
        </button>
      )}
    </div>
  )
}

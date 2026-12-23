import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type DialogRequest =
  | {
      kind: 'confirm'
      title: string
      body: string
      action: string
      danger?: boolean
      resolve: (ok: boolean) => void
    }
  | {
      kind: 'prompt'
      title: string
      initial: string
      action: string
      resolve: (value: string | null) => void
    }
  | {
      kind: 'conflict'
      conflictTitle: string
      resolve: (choice: 'tree' | 'wait' | 'current' | null) => void
    }

interface DialogProps {
  request: DialogRequest | null
  onClose: () => void
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function Dialog({ request, onClose }: DialogProps) {
  const [value, setValue] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const settledRef = useRef(false)

  useLayoutEffect(() => {
    if (!request) return
    settledRef.current = false
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (request.kind === 'prompt') {
      setValue(request.initial)
    } else {
      setValue('')
    }
  }, [request])

  useEffect(() => {
    if (!request) return
    const frame = requestAnimationFrame(() => {
      if (request.kind === 'prompt') {
        inputRef.current?.focus()
        inputRef.current?.select()
      } else if (request.kind === 'confirm' && request.danger) {
        // 危险操作：默认焦点放在「取消」，避免顺手按 Enter 就执行不可撤销的操作
        cancelRef.current?.focus()
      } else {
        confirmRef.current?.focus()
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      const prev = returnFocusRef.current
      returnFocusRef.current = null
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus())
      }
    }
  }, [request])

  useEffect(() => {
    if (!request) return
    const finish = (cb: () => void) => {
      if (settledRef.current) return
      settledRef.current = true
      cb()
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Tab') {
        const root = dialogRef.current
        if (!root) return
        const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement,
        )
        if (focusables.length === 0) {
          event.preventDefault()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement as HTMLElement | null
        if (!active || !root.contains(active)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        } else if (event.shiftKey && active === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        finish(() => {
          if (request.kind === 'confirm') request.resolve(false)
          else request.resolve(null)
        })
        return
      }
      if (event.key === 'Enter') {
        if (event.target instanceof HTMLButtonElement) return
        event.preventDefault()
        if (request.kind === 'confirm') {
          if (request.danger) return
          finish(() => request.resolve(true))
        } else if (request.kind === 'prompt') {
          const trimmed = value.trim()
          if (!trimmed) return
          finish(() => request.resolve(trimmed))
        } else if (request.kind === 'conflict') {
          finish(() => request.resolve('tree'))
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request, value, onClose])

  if (!request) return null

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    if (request.kind === 'confirm') request.resolve(false)
    else request.resolve(null)
    onClose()
  }

  const trimmedPrompt = value.trim()
  // 点遮罩关闭：改过内容的输入框不丢弃，只能用「取消」/ Esc 明确放弃
  const dirty = request.kind === 'prompt' && value !== request.initial

  return (
    <>
      <div className="scrim show" onMouseDown={dirty ? () => inputRef.current?.focus() : cancel} />
      <div
        ref={dialogRef}
        className="dlg show"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dlg-title"
      >
        {request.kind === 'confirm' && (
          <>
            <h3 id="dlg-title">{request.title}</h3>
            <p>{request.body}</p>
            <div className="inline-acts">
              <button ref={cancelRef} type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                ref={confirmRef}
                type="button"
                className={`btn ${request.danger ? 'dangerf' : 'pri'}`}
                onClick={() => {
                  if (settledRef.current) return
                  settledRef.current = true
                  request.resolve(true)
                  onClose()
                }}
              >
                {request.action}
              </button>
            </div>
          </>
        )}
        {request.kind === 'prompt' && (
          <>
            <h3 id="dlg-title">{request.title}</h3>
            <input
              ref={inputRef}
              className="tinput"
              value={value}
              aria-label={request.title}
              onChange={(event) => setValue(event.target.value)}
            />
            <div className="inline-acts">
              <button type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                type="button"
                className="btn pri"
                disabled={!trimmedPrompt}
                onClick={() => {
                  if (!trimmedPrompt || settledRef.current) return
                  settledRef.current = true
                  request.resolve(trimmedPrompt)
                  onClose()
                }}
              >
                {request.action}
              </button>
            </div>
          </>
        )}
        {request.kind === 'conflict' && (
          <>
            <h3 id="dlg-title">当前目录已有运行中的任务</h3>
            <p>「{request.conflictTitle}」正在使用当前工作目录，请选择如何继续：</p>
            <div className="inline-acts wrap">
              <button type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  if (settledRef.current) return
                  settledRef.current = true
                  request.resolve('current')
                  onClose()
                }}
              >
                仍在当前目录运行
              </button>
              <button
                type="button"
                className="btn sec"
                onClick={() => {
                  if (settledRef.current) return
                  settledRef.current = true
                  request.resolve('wait')
                  onClose()
                }}
              >
                排队到新分支
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="btn pri"
                onClick={() => {
                  if (settledRef.current) return
                  settledRef.current = true
                  request.resolve('tree')
                  onClose()
                }}
              >
                新建工作树 · 推荐
              </button>
            </div>
          </>
        )}
      </div>
    </>
  )
}

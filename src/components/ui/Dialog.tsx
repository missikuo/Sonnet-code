import { useEffect, useRef, useState } from 'react'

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

export function Dialog({ request, onClose }: DialogProps) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!request) return
    if (request.kind === 'prompt') {
      setValue(request.initial)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    } else {
      requestAnimationFrame(() => confirmRef.current?.focus())
    }
  }, [request])

  useEffect(() => {
    if (!request) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (request.kind === 'confirm') request.resolve(false)
        else request.resolve(null)
        onClose()
      } else if (event.key === 'Enter' && request.kind !== 'conflict') {
        if (event.target instanceof HTMLButtonElement) return
        event.preventDefault()
        if (request.kind === 'confirm') request.resolve(true)
        else request.resolve(value.trim() ? value.trim() : null)
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request, value, onClose])

  if (!request) return null

  const cancel = () => {
    if (request.kind === 'confirm') request.resolve(false)
    else request.resolve(null)
    onClose()
  }

  return (
    <>
      <div className="scrim show" onMouseDown={cancel} />
      <div className="dlg show" role="dialog" aria-modal="true" aria-labelledby="dlg-title">
        {request.kind === 'confirm' && (
          <>
            <h3 id="dlg-title">{request.title}</h3>
            <p>{request.body}</p>
            <div className="inline-acts">
              <button type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                ref={confirmRef}
                type="button"
                className={`btn ${request.danger ? 'dangerf' : 'pri'}`}
                onClick={() => {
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
              onChange={(event) => setValue(event.target.value)}
            />
            <div className="inline-acts">
              <button type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                type="button"
                className="btn pri"
                onClick={() => {
                  request.resolve(value.trim() ? value.trim() : null)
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
            <div className="inline-acts" style={{ flexWrap: 'wrap', gap: 6 }}>
              <button type="button" className="btn ghost" onClick={cancel}>
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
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

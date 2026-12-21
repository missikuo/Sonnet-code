import { useEffect, useRef, useState, type RefObject } from 'react'
import { durationMs } from '../styles/tokens'

export type SettleDragPhase = 'idle' | 'armed' | 'over'

type DragDirection = 'settle' | 'restore'

interface PendingPress {
  row: HTMLElement
  taskId: string
  direction: DragDirection
  pointerId: number
  startX: number
  startY: number
  timer: number
}

interface ActiveDrag {
  row: HTMLElement
  taskId: string
  direction: DragDirection
  pointerId: number
  ghost: HTMLElement
  offsetX: number
  offsetY: number
  lastX: number
  lastY: number
  originRect: DOMRect
}

function prefersReducedMotion(): boolean {
  if (typeof document === 'undefined') return false
  return (
    document.documentElement.classList.contains('nomotion') ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  )
}

function releaseCapture(el: HTMLElement, pointerId: number) {
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId)
    }
  } catch {
    // Synthetic or already-released pointer events may throw.
  }
}

function inDropZone(
  zone: HTMLElement | null,
  x: number,
  y: number,
  direction: DragDirection,
): boolean {
  if (!zone) return false
  const r = zone.getBoundingClientRect()
  if (r.width === 0 || r.height === 0) return false
  const topMargin = direction === 'settle' ? 16 : 8
  const bottomMargin = direction === 'settle' ? 8 : 12
  return (
    x >= r.left - 8 &&
    x <= r.right + 8 &&
    y >= r.top - topMargin &&
    y <= r.bottom + bottomMargin
  )
}

interface UseSettleDragOptions {
  zoneRef: RefObject<HTMLElement | null>
  listRef?: RefObject<HTMLElement | null>
  onSettle: (taskId: string) => Promise<boolean>
  onRestore?: (taskId: string) => Promise<boolean>
}

export function useSettleDrag({
  zoneRef,
  listRef,
  onSettle,
  onRestore,
}: UseSettleDragOptions) {
  const [phase, setPhase] = useState<SettleDragPhase>('idle')
  const [restorePhase, setRestorePhase] = useState<SettleDragPhase>('idle')
  const [took, setTook] = useState(false)
  const [bumpSeq, setBumpSeq] = useState(0)

  const onSettleRef = useRef(onSettle)
  onSettleRef.current = onSettle
  const onRestoreRef = useRef(onRestore)
  onRestoreRef.current = onRestore

  const pendRef = useRef<PendingPress | null>(null)
  const dragRef = useRef<ActiveDrag | null>(null)
  const tookTimerRef = useRef<number | undefined>(undefined)
  const suppressClickUntilRef = useRef(0)

  useEffect(() => {
    const getTargetZone = (direction: DragDirection) =>
      direction === 'settle' ? zoneRef.current : (listRef?.current ?? null)

    const setDirectionPhase = (direction: DragDirection, next: SettleDragPhase) => {
      if (direction === 'settle') {
        setPhase(next)
      } else {
        setRestorePhase(next)
      }
    }

    const clearPending = () => {
      const pend = pendRef.current
      if (!pend) return
      window.clearTimeout(pend.timer)
      pend.row.classList.remove('pressing')
      pendRef.current = null
    }

    const cleanupDragChrome = (drag: ActiveDrag) => {
      releaseCapture(drag.row, drag.pointerId)
      drag.row.style.touchAction = ''
      document.body.style.touchAction = ''
      document.body.classList.remove('sdragging')
      setPhase('idle')
      setRestorePhase('idle')
    }

    const restoreRow = (row: HTMLElement) => {
      row.classList.remove('pressing', 'dragging')
      row.style.overflow = ''
      row.style.height = ''
      row.style.opacity = ''
      row.style.touchAction = ''
    }

    const snapBack = (drag: ActiveDrag) => {
      cleanupDragChrome(drag)
      const ghostRect = drag.ghost.getBoundingClientRect()
      const targetRect = drag.row.isConnected
        ? drag.row.getBoundingClientRect()
        : drag.originRect
      if (prefersReducedMotion() || typeof drag.ghost.animate !== 'function') {
        drag.ghost.remove()
        restoreRow(drag.row)
        return
      }
      const anim = drag.ghost.animate(
        [
          { transform: 'scale(1.03) rotate(-1.2deg)' },
          {
            transform: `translate(${targetRect.left - ghostRect.left}px, ${targetRect.top - ghostRect.top}px)`,
          },
        ],
        {
          duration: durationMs.dragSnapBack,
          easing: 'cubic-bezier(0.3, 0.9, 0.3, 1)',
          fill: 'forwards',
        },
      )
      let finished = false
      let timer = 0
      const finish = () => {
        if (finished) return
        finished = true
        window.clearTimeout(timer)
        drag.ghost.remove()
        restoreRow(drag.row)
      }
      anim.onfinish = finish
      anim.oncancel = finish
      timer = window.setTimeout(
        () => {
          anim.cancel()
          finish()
        },
        durationMs.dragSnapBack + durationMs.dragAnimFallback,
      )
    }

    const cancelActive = () => {
      if (pendRef.current) {
        clearPending()
        return true
      }
      const drag = dragRef.current
      if (!drag) return false
      dragRef.current = null
      suppressClickUntilRef.current = Date.now() + durationMs.dragClickSuppress
      snapBack(drag)
      return true
    }

    const triggerTook = () => {
      setBumpSeq((n) => n + 1)
      setTook(true)
      if (tookTimerRef.current !== undefined) {
        window.clearTimeout(tookTimerRef.current)
      }
      tookTimerRef.current = window.setTimeout(() => {
        tookTimerRef.current = undefined
        setTook(false)
      }, durationMs.settleTook)
    }

    const commitDrop = (drag: ActiveDrag) => {
      cleanupDragChrome(drag)
      suppressClickUntilRef.current = Date.now() + durationMs.dragClickSuppress
      const zone = getTargetZone(drag.direction)
      const head =
        drag.direction === 'settle'
          ? (zone?.querySelector<HTMLElement>('.sz-head') ?? zone)
          : (zone?.querySelector<HTMLElement>('.sgrp-head') ?? zone)

      const runCommit = async () => {
        if (drag.direction === 'settle') {
          const ok = await onSettleRef.current(drag.taskId)
          if (ok) {
            triggerTook()
          } else {
            restoreRow(drag.row)
          }
          return
        }
        const ok = (await onRestoreRef.current?.(drag.taskId)) ?? false
        if (!ok) {
          restoreRow(drag.row)
        }
      }

      if (
        prefersReducedMotion() ||
        !head ||
        typeof drag.ghost.animate !== 'function' ||
        typeof drag.row.animate !== 'function'
      ) {
        drag.ghost.remove()
        restoreRow(drag.row)
        void runCommit()
        return
      }

      const targetRect = head.getBoundingClientRect()
      const ghostRect = drag.ghost.getBoundingClientRect()
      const tx = targetRect.left + 40 - ghostRect.left - ghostRect.width * 0.2
      const ty = targetRect.top + targetRect.height / 2 - ghostRect.top - ghostRect.height / 2
      const fly = drag.ghost.animate(
        [
          { transform: 'scale(1.03) rotate(-1.2deg)', opacity: 1 },
          { transform: `translate(${tx}px, ${ty}px) scale(0.35)`, opacity: 0 },
        ],
        {
          duration: durationMs.dragFly,
          easing: 'cubic-bezier(0.5, 0, 0.25, 1)',
          fill: 'forwards',
        },
      )
      let ghostRemoved = false
      let flyTimer = 0
      const removeGhost = () => {
        if (ghostRemoved) return
        ghostRemoved = true
        window.clearTimeout(flyTimer)
        drag.ghost.remove()
      }
      fly.onfinish = removeGhost
      fly.oncancel = removeGhost
      flyTimer = window.setTimeout(
        () => {
          fly.cancel()
          removeGhost()
        },
        durationMs.dragFly + durationMs.dragAnimFallback,
      )

      drag.row.style.overflow = 'hidden'
      const startHeight = drag.row.offsetHeight
      const collapse = drag.row.animate(
        [
          { height: `${startHeight}px`, opacity: 0.35 },
          { height: '0px', opacity: 0 },
        ],
        {
          duration: durationMs.dragCollapse,
          delay: durationMs.dragCollapseDelay,
          easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
          fill: 'forwards',
        },
      )
      let done = false
      let collapseTimer = 0
      const finalize = () => {
        if (done) return
        done = true
        window.clearTimeout(collapseTimer)
        void runCommit().finally(() => {
          collapse.cancel()
          restoreRow(drag.row)
        })
      }
      collapse.onfinish = finalize
      collapse.oncancel = finalize
      collapseTimer = window.setTimeout(
        finalize,
        durationMs.dragCollapseDelay +
          durationMs.dragCollapse +
          durationMs.dragAnimFallback,
      )
    }

    const startDrag = (pend: PendingPress) => {
      if (pendRef.current !== pend) return
      pendRef.current = null
      if (!pend.row.isConnected) return
      const rect = pend.row.getBoundingClientRect()
      const ghost = pend.row.cloneNode(true) as HTMLElement
      ghost.classList.remove('act', 'pressing')
      ghost.classList.add('sghost')
      ghost.removeAttribute('data-settle-drag')
      ghost.removeAttribute('data-settle-drag-back')
      ghost.removeAttribute('tabindex')
      ghost.setAttribute('aria-hidden', 'true')
      ghost.style.width = `${rect.width}px`
      ghost.style.left = `${rect.left}px`
      ghost.style.top = `${rect.top}px`
      document.body.appendChild(ghost)

      try {
        pend.row.setPointerCapture(pend.pointerId)
      } catch {
        // Ignore capture failure on synthetic pointers.
      }
      pend.row.style.touchAction = 'none'
      document.body.style.touchAction = 'none'
      pend.row.classList.remove('pressing')
      pend.row.classList.add('dragging')
      document.body.classList.add('sdragging')

      const targetZone = getTargetZone(pend.direction)
      const over = inDropZone(targetZone, pend.startX, pend.startY, pend.direction)
      ghost.classList.toggle('near', over)
      setDirectionPhase(pend.direction, over ? 'over' : 'armed')

      dragRef.current = {
        row: pend.row,
        taskId: pend.taskId,
        direction: pend.direction,
        pointerId: pend.pointerId,
        ghost,
        offsetX: pend.startX - rect.left,
        offsetY: pend.startY - rect.top,
        lastX: pend.startX,
        lastY: pend.startY,
        originRect: rect,
      }

      if (!prefersReducedMotion()) {
        requestAnimationFrame(() => {
          if (dragRef.current?.ghost === ghost) {
            ghost.classList.add('lift')
          }
        })
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(8)
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary) return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, .chev')) return

      const settleRow = target?.closest<HTMLElement>(
        '#slist .sess[data-settle-drag="true"]',
      )
      const restoreRowEl =
        !settleRow && onRestoreRef.current
          ? target?.closest<HTMLElement>(
              '#szone.open .sess[data-settle-drag-back="true"]',
            )
          : null

      const row = settleRow ?? restoreRowEl
      if (!row) return
      const direction: DragDirection = settleRow ? 'settle' : 'restore'
      const taskId = row.dataset.taskId
      if (!taskId) return
      const targetZone = getTargetZone(direction)
      if (!targetZone || targetZone.getBoundingClientRect().height === 0) return

      clearPending()
      row.classList.add('pressing')
      const pend: PendingPress = {
        row,
        taskId,
        direction,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        timer: window.setTimeout(() => startDrag(pend), durationMs.longPress),
      }
      pendRef.current = pend
    }

    const onPointerMove = (event: PointerEvent) => {
      const pend = pendRef.current
      if (pend && event.pointerId === pend.pointerId) {
        if (Math.hypot(event.clientX - pend.startX, event.clientY - pend.startY) > 6) {
          clearPending()
        }
        return
      }
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      event.preventDefault()
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      drag.ghost.style.left = `${event.clientX - drag.offsetX}px`
      drag.ghost.style.top = `${event.clientY - drag.offsetY}px`
      const over = inDropZone(
        getTargetZone(drag.direction),
        event.clientX,
        event.clientY,
        drag.direction,
      )
      drag.ghost.classList.toggle('near', over)
      setDirectionPhase(drag.direction, over ? 'over' : 'armed')
    }

    const onPointerUp = (event: PointerEvent) => {
      const pend = pendRef.current
      if (pend && event.pointerId === pend.pointerId) {
        clearPending()
        return
      }
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      dragRef.current = null
      const over = inDropZone(
        getTargetZone(drag.direction),
        event.clientX,
        event.clientY,
        drag.direction,
      )
      if (over) {
        commitDrop(drag)
      } else {
        suppressClickUntilRef.current = Date.now() + durationMs.dragClickSuppress
        snapBack(drag)
      }
    }

    const onPointerCancel = (event: PointerEvent) => {
      const pend = pendRef.current
      if (pend && event.pointerId === pend.pointerId) {
        clearPending()
        return
      }
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      dragRef.current = null
      suppressClickUntilRef.current = Date.now() + durationMs.dragClickSuppress
      snapBack(drag)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!pendRef.current && !dragRef.current) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      cancelActive()
    }

    const onClickCapture = (event: MouseEvent) => {
      if (Date.now() < suppressClickUntilRef.current) {
        event.stopPropagation()
        event.preventDefault()
      }
    }

    const onContextMenu = (event: MouseEvent) => {
      if (dragRef.current) {
        event.preventDefault()
      }
    }

    const onWindowBlur = () => {
      cancelActive()
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('pointermove', onPointerMove, { passive: false })
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointercancel', onPointerCancel)
    document.addEventListener('click', onClickCapture, true)
    document.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onWindowBlur)

    return () => {
      clearPending()
      if (dragRef.current) {
        const drag = dragRef.current
        dragRef.current = null
        cleanupDragChrome(drag)
        drag.ghost.remove()
        restoreRow(drag.row)
      }
      if (tookTimerRef.current !== undefined) {
        window.clearTimeout(tookTimerRef.current)
        tookTimerRef.current = undefined
      }
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerCancel)
      document.removeEventListener('click', onClickCapture, true)
      document.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [listRef, zoneRef])

  return { phase, restorePhase, took, bumpSeq }
}

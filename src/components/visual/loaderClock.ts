import { useSyncExternalStore } from 'react'
import { durationMs } from '../../styles/tokens'

let originMs = typeof performance === 'undefined' ? 0 : performance.now()
let hiddenAtMs: number | null = null
let hiddenTotalMs = 0
let observersAttached = false
let prevReduceMotion = false
const visibilityListeners = new Set<() => void>()

function currentReduceMotion(): boolean {
  if (typeof document === 'undefined') return false
  const classReduced = document.documentElement.classList.contains('nomotion')
  const mediaReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return classReduced || mediaReduced
}

function resetLoopClock() {
  if (typeof document === 'undefined') return
  const now = typeof performance === 'undefined' ? 0 : performance.now()
  originMs = now
  hiddenTotalMs = 0
  hiddenAtMs = document.hidden ? now : null
  const resetPhase = String(durationMs.loaderLoop)
  for (const el of document.querySelectorAll<HTMLElement>('.gl.ks:not(.once)')) {
    el.style.setProperty('--loader-phase-ms', resetPhase)
  }
}

function handleMotionChange() {
  const next = currentReduceMotion()
  if (prevReduceMotion && !next) {
    resetLoopClock()
  }
  prevReduceMotion = next
}

function syncVisibility() {
  if (typeof document === 'undefined') return
  const hidden = document.hidden
  document.body?.classList.toggle('doc-hidden', hidden)
  const now = typeof performance === 'undefined' ? 0 : performance.now()
  if (hidden) {
    if (hiddenAtMs === null) hiddenAtMs = now
  } else if (hiddenAtMs !== null) {
    hiddenTotalMs += now - hiddenAtMs
    hiddenAtMs = null
  }
  for (const listener of visibilityListeners) {
    listener()
  }
}

export function ensureLoaderObservers() {
  if (typeof document === 'undefined') return
  document.body?.classList.toggle('doc-hidden', document.hidden)
  if (document.hidden && hiddenAtMs === null && typeof performance !== 'undefined') {
    hiddenAtMs = performance.now()
  }
  if (observersAttached) return
  observersAttached = true
  prevReduceMotion = currentReduceMotion()
  document.addEventListener('visibilitychange', syncVisibility)

  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(handleMotionChange)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    query.addEventListener('change', handleMotionChange)
  }
}

function liveAnimationPhaseMs(periodMs: number, selfEl?: HTMLElement | null): number | null {
  if (typeof document === 'undefined' || typeof document.getAnimations !== 'function') {
    return null
  }
  for (const animation of document.getAnimations()) {
    if (animation.playState === 'idle' || animation.playState === 'finished') continue
    if (!('animationName' in animation) || animation.animationName !== 'ksW') continue
    const effect = animation.effect
    if (!(effect instanceof KeyframeEffect)) continue
    if (selfEl && effect.target instanceof Node && selfEl.contains(effect.target)) continue
    const timing = effect.getComputedTiming()
    if (timing.duration !== periodMs) continue
    const localTime = animation.currentTime
    if (typeof localTime !== 'number' || !Number.isFinite(localTime)) continue
    const delay = typeof timing.delay === 'number' ? timing.delay : 0
    const elapsed = localTime - delay
    if (!Number.isFinite(elapsed)) continue
    return ((elapsed % periodMs) + periodMs) % periodMs
  }
  return null
}

/**
 * Computes a phase offset in [periodMs, 2 * periodMs) so every looping Loader
 * starts in steady state locked to a single shared clock, including instances
 * mounted later or after returning from a background tab.
 */
export function getLoaderPhaseMs(
  periodMs: number = durationMs.loaderLoop,
  selfEl?: HTMLElement | null,
): number {
  ensureLoaderObservers()
  const synced = liveAnimationPhaseMs(periodMs, selfEl)
  if (synced !== null) {
    return periodMs + synced
  }
  const now = typeof performance === 'undefined' ? 0 : performance.now()
  const effectiveNow = hiddenAtMs !== null ? hiddenAtMs : now
  const elapsed = Math.max(0, effectiveNow - originMs - hiddenTotalMs)
  return periodMs + (elapsed % periodMs)
}

function subscribeDocumentVisible(onChange: () => void) {
  ensureLoaderObservers()
  visibilityListeners.add(onChange)
  return () => {
    visibilityListeners.delete(onChange)
  }
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    subscribeDocumentVisible,
    () => (typeof document === 'undefined' ? true : !document.hidden),
    () => true,
  )
}

import { useSyncExternalStore } from 'react'

/**
 * Poetic Glyphs 的共享时钟：所有逐帧字形都按同一个原点计算相位，
 * 同一状态（同一周期）的字形无论何时挂载都同帧切换；后台标签页期间暂停计时。
 */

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
  for (const el of document.querySelectorAll<HTMLElement>('.gl.sg[data-glyph-period]')) {
    el.style.setProperty('--sg-phase', el.dataset.glyphPeriod ?? '0')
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
    if (!('animationName' in animation) || !String(animation.animationName).startsWith('sgF')) continue
    const effect = animation.effect
    if (!(effect instanceof KeyframeEffect)) continue
    const target = effect.target
    // 只看第 0 帧：它的 delay 就是 -相位，读出来不用再换算帧序
    if (!(target instanceof Element) || !target.classList.contains('sgf0')) continue
    if (selfEl && selfEl.contains(target)) continue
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
 * Computes a phase offset in [periodMs, 2 * periodMs) so every looping glyph
 * with the same period starts locked to a single shared clock, including
 * instances mounted later or after returning from a background tab.
 */
let phaseCache: { periodMs: number; atMs: number; value: number } | null = null

export function getLoaderPhaseMs(periodMs: number, selfEl?: HTMLElement | null): number {
  ensureLoaderObservers()
  const now = typeof performance === 'undefined' ? 0 : performance.now()
  if (phaseCache && phaseCache.periodMs === periodMs && now - phaseCache.atMs < 16) {
    return phaseCache.value
  }
  const synced = liveAnimationPhaseMs(periodMs, selfEl)
  const value = synced !== null
    ? periodMs + synced
    : periodMs + (Math.max(0, (hiddenAtMs !== null ? hiddenAtMs : now) - originMs - hiddenTotalMs) % periodMs)
  phaseCache = { periodMs, atMs: now, value }
  return value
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

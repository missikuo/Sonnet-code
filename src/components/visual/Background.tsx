import { useEffect, useRef } from 'react'

export type TextureLevel = 'off' | 'faint' | 'standard'

export interface BackgroundProps {
  level?: TextureLevel
  reducedMotion?: boolean
}

export function Background({ level = 'standard', reducedMotion = false }: BackgroundProps) {
  const ref = useRef<HTMLVideoElement>(null)
  const enabled = level !== 'off'

  useEffect(() => {
    const video = ref.current
    if (!video || !enabled) return

    let disposed = false
    let playTimer: number | undefined
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')

    const clearTimer = () => {
      if (playTimer !== undefined) {
        window.clearTimeout(playTimer)
        playTimer = undefined
      }
    }

    const pause = () => {
      clearTimer()
      video.pause()
    }

    const schedulePlay = () => {
      clearTimer()
      if (
        disposed ||
        reducedMotion ||
        preference.matches ||
        document.hidden ||
        !document.hasFocus()
      ) {
        video.pause()
        return
      }
      // Defer video fetch/playback slightly so initial shell paint stays responsive
      playTimer = window.setTimeout(() => {
        playTimer = undefined
        if (
          disposed ||
          reducedMotion ||
          preference.matches ||
          document.hidden ||
          !document.hasFocus()
        ) {
          return
        }
        video.play().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return
          console.warn('星浪视频播放失败', error)
        })
      }, 250)
    }

    window.addEventListener('blur', pause)
    window.addEventListener('focus', schedulePlay)
    document.addEventListener('visibilitychange', schedulePlay)
    preference.addEventListener('change', schedulePlay)
    schedulePlay()
    return () => {
      disposed = true
      clearTimer()
      window.removeEventListener('blur', pause)
      window.removeEventListener('focus', schedulePlay)
      document.removeEventListener('visibilitychange', schedulePlay)
      preference.removeEventListener('change', schedulePlay)
      video.pause()
    }
  }, [enabled, reducedMotion])

  return (
    <div aria-hidden="true" className="background" data-reduced-motion={reducedMotion}>
      {enabled && (
        <>
          <video
            ref={ref}
            id="bgv"
            data-level={level}
            muted
            loop
            playsInline
            preload="none"
            poster="/assets/wave.jpg"
            src={reducedMotion ? undefined : '/assets/wave.mp4'}
          />
          <div className="veil" />
        </>
      )}
    </div>
  )
}

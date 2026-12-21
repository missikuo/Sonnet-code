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
    if (!video) return

    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const pause = () => video.pause()
    const sync = () => {
      if (reducedMotion || preference.matches || document.hidden || !document.hasFocus()) {
        pause()
        return
      }
      video.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        console.warn('星浪视频播放失败', error)
      })
    }

    window.addEventListener('blur', pause)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    preference.addEventListener('change', sync)
    sync()
    return () => {
      window.removeEventListener('blur', pause)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
      preference.removeEventListener('change', sync)
      pause()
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
            src="/assets/wave.mp4"
          />
          <div className="veil" />
        </>
      )}
    </div>
  )
}

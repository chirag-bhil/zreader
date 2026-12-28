import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, Play, Pause, X } from 'lucide-react'

interface Props {
  speed: number
  paused: boolean
  onAdjust: (dir: 1 | -1) => void
  onTogglePause: () => void
  onStop: () => void
}

const INITIAL_SHOW_MS = 2500
const HIDE_DELAY_MS = 2000

export function AutoScrollPill({ speed, paused, onAdjust, onTogglePause, onStop }: Props) {
  const [visible, setVisible] = useState(true)
  const hideTimer = useRef<number | null>(null)
  const hovered = useRef(false)

  const clearHide = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current)
      hideTimer.current = null
    }
  }

  const startHide = (delay: number = HIDE_DELAY_MS) => {
    clearHide()
    hideTimer.current = window.setTimeout(() => {
      if (!hovered.current && !paused) setVisible(false)
    }, delay)
  }

  useEffect(() => {
    if (paused) {
      clearHide()
      setVisible(true)
    } else {
      startHide(INITIAL_SHOW_MS)
    }
    return clearHide
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused])

  useEffect(() => {
    let lastMove = 0
    const onMove = () => {
      const now = Date.now()
      if (now - lastMove < 100) return
      lastMove = now
      setVisible(true)
      startHide()
    }
    window.addEventListener('mousemove', onMove, { passive: true })
    // touch devices never emit mousemove — reveal on tap so the pause/stop
    // controls stay reachable after the pill auto-hides
    window.addEventListener('pointerdown', onMove, { passive: true })
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onMove)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!visible) return null

  return (
    <div
      className={`auto-scroll-pill${paused ? ' paused' : ''}`}
      onMouseEnter={() => {
        hovered.current = true
        clearHide()
        setVisible(true)
      }}
      onMouseLeave={() => {
        hovered.current = false
        startHide()
      }}
    >
      <button
        className="pill-btn"
        onClick={() => onAdjust(-1)}
        disabled={speed <= 25}
        title="Slower"
        aria-label="Slower"
      ><Minus size={15} /></button>
      <span className="pill-speed">{speed}%</span>
      <button className="pill-btn" onClick={() => onAdjust(1)} disabled={speed >= 500} title="Faster" aria-label="Faster"><Plus size={15} /></button>
      <div className="pill-sep" />
      <button className="pill-btn" onClick={onTogglePause} title={paused ? 'Resume' : 'Pause'} aria-label={paused ? 'Resume' : 'Pause'}>
        {paused ? <Play size={15} /> : <Pause size={15} />}
      </button>
      <div className="pill-sep" />
      <button className="pill-btn" onClick={onStop} title="Stop auto-scroll" aria-label="Stop auto-scroll"><X size={16} /></button>
    </div>
  )
}

// mood-matched ambient visual effects rendered on a canvas overlay inside the
// book's visible area (pointer-events: none). Each mood gets its own crafted
// particle system: dust motes, fog, rain, bokeh, petals, ash, embers...

import type { Mood } from './mood'

export type ParticleKind = 'mote' | 'fog' | 'rain' | 'bokeh' | 'petal' | 'ash' | 'ember'

export interface FxConfig {
  kind: ParticleKind
  count: number
  speed: [number, number]      // base speed range (px/s, signed by direction)
  size: [number, number]       // px
  alpha: [number, number]
  colors: string[]             // rgba strings
  direction: 'up' | 'down' | 'drift'
  sway: number                 // horizontal sway amplitude
  glow?: boolean               // additive blending
}

export const FX_CONFIGS: Record<Mood, FxConfig | null> = {
  // everything deliberately small and faint — the effects live ON the text,
  // never big background washes
  calm: {
    kind: 'mote', count: 16, speed: [4, 10], size: [1.2, 2.6],
    alpha: [0.08, 0.2], colors: ['255, 244, 214', '255, 255, 255', '214, 236, 255'],
    direction: 'up', sway: 14, glow: true,
  },
  tense: {
    kind: 'mote', count: 12, speed: [6, 14], size: [1.6, 3],
    alpha: [0.12, 0.26], colors: ['110, 120, 140', '90, 100, 120'],
    direction: 'drift', sway: 0,
  },
  sad: {
    kind: 'rain', count: 26, speed: [140, 240], size: [0.6, 1.1],
    alpha: [0.08, 0.2], colors: ['190, 205, 225', '170, 185, 210'],
    direction: 'down', sway: 0,
  },
  joyful: {
    kind: 'bokeh', count: 14, speed: [10, 22], size: [1.6, 4],
    alpha: [0.1, 0.26], colors: ['255, 226, 130', '255, 255, 190', '255, 200, 120'],
    direction: 'up', sway: 20, glow: true,
  },
  romantic: {
    kind: 'petal', count: 10, speed: [12, 24], size: [2.2, 4],
    alpha: [0.14, 0.3], colors: ['255, 182, 193', '255, 205, 220', '255, 160, 180'],
    direction: 'down', sway: 24,
  },
  dark: {
    kind: 'ash', count: 16, speed: [7, 16], size: [0.8, 1.8],
    alpha: [0.1, 0.24], colors: ['120, 120, 130', '90, 90, 100', '140, 140, 150'],
    direction: 'down', sway: 8,
  },
  energetic: {
    kind: 'ember', count: 20, speed: [36, 80], size: [0.8, 1.8],
    alpha: [0.2, 0.45], colors: ['255, 150, 60', '255, 200, 90', '255, 110, 40'],
    direction: 'up', sway: 16, glow: true,
  },
  neutral: null,
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  alpha: number
  phase: number
  color: string
  length: number // for rain streaks
}

// a mood-driven particle field on a canvas; cheap (rAF, capped counts)
export class AtmosphereFX {
  private particles: Particle[] = []
  private raf = 0
  private last = 0
  private running = false
  private cfg: FxConfig
  private spawnAcc = 0
  private frameAcc = 0
  // the DPR the canvas was sized with — spawn/tick must divide by the same
  // value or the field drifts out of the visible area on high-DPI screens
  private dpr = 1
  private reducedMotion = false

  constructor(
    private canvas: HTMLCanvasElement,
    _mood: Mood,
    private intensity: number,
  ) {
    this.cfg = FX_CONFIGS[_mood] ?? FX_CONFIGS.calm!
    this.resize()
    // the canvas lives inside a section iframe (fixed, z-index -1: above the
    // page background, below the text) — watch that window for resizes
    canvas.ownerDocument?.defaultView?.addEventListener('resize', this.resize)
    // users who ask the OS for less motion get a static page — the field
    // simply never starts
    try {
      this.reducedMotion = !!canvas.ownerDocument?.defaultView
        ?.matchMedia('(prefers-reduced-motion: reduce)').matches
    } catch { /* very old engines */ }
    // only animate while the canvas is actually on screen — foliate keeps
    // preloaded/previous sections alive, and their fields must not burn CPU
    if (typeof IntersectionObserver !== 'undefined') {
      this.io = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) this.start()
          else this.stop()
        }
      }, { rootMargin: '100px' })
      this.io.observe(canvas)
    }
  }

  private io: IntersectionObserver | null = null
  // the 2d context is stable for the canvas lifetime — fetching it per frame
  // (getContext is cheap but not free) added up at 30fps across every field
  private ctx: CanvasRenderingContext2D | null = null

  resize = () => {
    const win = this.canvas.ownerDocument?.defaultView
    if (!win) return
    // soft glows don't need retina res — cap DPR to keep fills cheap
    const dpr = Math.min(1.25, win.devicePixelRatio || 1)
    const w = win.innerWidth
    const h = win.innerHeight
    if (!w || !h) return
    // fixed-layout books can have giant page viewports; a canvas bigger than
    // the browser's limit throws on setTransform — blank it out instead
    if (w > 4096 || h > 4096) {
      this.canvas.width = 0
      this.canvas.height = 0
      this.canvas.style.width = '0px'
      this.canvas.style.height = '0px'
      return
    }
    this.canvas.width = Math.round(w * dpr)
    this.canvas.height = Math.round(h * dpr)
    this.canvas.style.width = `${w}px`
    this.canvas.style.height = `${h}px`
    this.dpr = dpr
    if (!this.ctx) this.ctx = this.canvas.getContext('2d')
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  start() {
    if (this.running || this.reducedMotion) return
    this.running = true
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.tick)
  }

  setIntensity(v: number) {
    this.intensity = Math.max(0.2, Math.min(1, v))
  }

  stop() {
    this.running = false
    cancelAnimationFrame(this.raf)
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  private spawn() {
    const { count, speed, size, alpha, colors, direction, sway } = this.cfg
    const w = this.canvas.width / this.dpr
    const h = this.canvas.height / this.dpr
    const fromTop = direction === 'down'
    const p: Particle = {
      x: Math.random() * w,
      y: fromTop ? -20 : h + 20,
      vx: (Math.random() - 0.5) * sway * 0.6,
      vy: (speed[0] + Math.random() * (speed[1] - speed[0])) * (direction === 'up' ? -1 : 1),
      size: size[0] + Math.random() * (size[1] - size[0]),
      alpha: alpha[0] + Math.random() * (alpha[1] - alpha[0]),
      phase: Math.random() * Math.PI * 2,
      color: colors[Math.floor(Math.random() * colors.length)]!,
      length: this.cfg.kind === 'rain' ? size[0] + Math.random() * 10 : 1,
    }
    if (direction === 'drift') {
      p.y = Math.random() * h
      p.vx = speed[0] + Math.random() * (speed[1] - speed[0])
      p.vy = 0
    }
    this.particles.push(p)
    if (this.particles.length > count * 2) this.particles.splice(0, this.particles.length - count * 2)
  }

  private tick = (now: number) => {
    if (!this.running) return
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    // pause the whole field when the tab is hidden — zero background cost
    if (this.canvas.ownerDocument.hidden) {
      this.raf = requestAnimationFrame(this.tick)
      return
    }
    // 30fps is plenty for slow drifting particles — halves the fill cost
    this.frameAcc += dt
    if (this.frameAcc < 1 / 30) {
      this.raf = requestAnimationFrame(this.tick)
      return
    }
    this.frameAcc = 0
    const ctx = this.ctx ?? this.canvas.getContext('2d')
    this.ctx = ctx
    if (ctx) {
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
      const w = this.canvas.width / this.dpr
      const h = this.canvas.height / this.dpr
      if (this.cfg.glow) ctx.globalCompositeOperation = 'lighter'
      const { count, sway, kind, direction } = this.cfg
      for (const p of this.particles) {
        p.phase += dt * 2
        const swayX = kind === 'rain' ? 0 : Math.sin(p.phase) * sway * 0.4 * dt * 6
        p.x += (p.vx + swayX) * dt
        p.y += p.vy * dt
        if (kind === 'fog') {
          p.x += p.vx * dt * 1.4
        }
        const fade = kind === 'rain' || kind === 'ash' || kind === 'petal'
          ? Math.min(1, Math.max(0.3, (h - p.y) / h))
          : 1
        ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha * fade * this.intensity))
        ctx.fillStyle = `rgb(${p.color})`
        if (kind === 'rain') {
          ctx.fillRect(p.x, p.y, p.length * 0.5, p.length)
        } else if (kind === 'fog') {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size)
          g.addColorStop(0, `rgba(${p.color}, ${p.alpha * 0.8})`)
          g.addColorStop(1, `rgba(${p.color}, 0)`)
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
          ctx.fill()
        } else if (kind === 'petal') {
          ctx.save()
          ctx.translate(p.x, p.y)
          ctx.rotate(Math.sin(p.phase) * 0.8)
          ctx.beginPath()
          ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        } else {
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
          ctx.fill()
        }
        if (p.y < -30 || p.y > h + 30 || p.x < -p.size * 2 || p.x > w + p.size * 2) {
          if (direction === 'drift') {
            p.x = -p.size * 2
            p.y = Math.random() * h
          } else {
            p.y = kind === 'rain' || kind === 'ash' || kind === 'petal' ? -20 : h + 20
            p.x = Math.random() * w
          }
        }
      }
      // keep the field populated up to the mood's count
      this.spawnAcc += dt * count * 0.8
      while (this.spawnAcc >= 1) {
        this.spawnAcc -= 1
        if (this.particles.length < count) this.spawn()
      }
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }
    this.raf = requestAnimationFrame(this.tick)
  }

  destroy() {
    this.stop()
    this.io?.disconnect()
    this.io = null
    this.canvas.ownerDocument?.defaultView?.removeEventListener('resize', this.resize)
  }
}

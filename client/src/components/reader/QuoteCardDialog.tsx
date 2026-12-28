import { useEffect, useRef, useState } from 'react'
import { X, Download } from 'lucide-react'

interface Props {
  text: string
  bookTitle: string
  bookAuthor: string
  onClose: () => void
}

const PRESETS = [
  { id: 'cream', bg1: '#f6efe2', bg2: '#e4d3b3', fg: '#46392c', accent: '#9a7b3f' },
  { id: 'ink', bg1: '#211d18', bg2: '#332c24', fg: '#eae1d0', accent: '#c9a14d' },
  { id: 'ocean', bg1: '#1d2c44', bg2: '#101a2d', fg: '#e7eef7', accent: '#7fb3d5' },
  { id: 'forest', bg1: '#20362a', bg2: '#13231a', fg: '#e4ecd9', accent: '#a3c585' },
]

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const test = line ? `${line} ${word}` : word
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line)
      line = word
    } else {
      line = test
    }
  }
  if (line) lines.push(line)
  return lines
}

function renderCard(canvas: HTMLCanvasElement, text: string, bookTitle: string, bookAuthor: string, preset: typeof PRESETS[number]) {
  const W = 900
  const H = 1200
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = W * dpr
  canvas.height = H * dpr
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)

  const grad = ctx.createLinearGradient(0, 0, W, H)
  grad.addColorStop(0, preset.bg1)
  grad.addColorStop(1, preset.bg2)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, H)

  const margin = 90
  const maxWidth = W - margin * 2
  ctx.font = '600 40px Georgia, "Times New Roman", serif'
  const lines = wrapText(ctx, text, maxWidth)
  const lineHeight = 64
  const visible = lines.slice(0, 9)
  const height = visible.length * lineHeight
  const top = (H - height) / 2 - 40

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  visible.forEach((line, i) => {
    ctx.fillStyle = preset.fg
    ctx.font = '600 40px Georgia, "Times New Roman", serif'
    ctx.fillText(line, margin, top + i * lineHeight + 40)
  })
  if (lines.length > visible.length) {
    ctx.fillStyle = preset.accent
    ctx.font = '600 40px Georgia, serif'
    ctx.fillText('…', margin, top + visible.length * lineHeight + 36)
  }

  // attribution
  const attrY = top + visible.length * lineHeight + 110
  ctx.fillStyle = preset.accent
  ctx.fillRect(margin, attrY - 30, 60, 3)
  ctx.font = 'italic 26px Georgia, serif'
  ctx.fillText(`— ${bookTitle}`, margin, attrY)
  if (bookAuthor) {
    ctx.font = '400 22px Inter, system-ui, sans-serif'
    ctx.fillStyle = preset.fg + '88'
    ctx.fillText(bookAuthor, margin, attrY + 34)
  }

  // brand mark
  ctx.font = '500 18px Inter, system-ui, sans-serif'
  ctx.fillStyle = preset.fg + '55'
  ctx.textAlign = 'right'
  ctx.fillText('zreader', W - margin, H - 44)
  ctx.textAlign = 'left'
}

export function QuoteCardDialog({ text, bookTitle, bookAuthor, onClose }: Props) {
  const [draft, setDraft] = useState(text)
  const [presetId, setPresetId] = useState(PRESETS[0]!.id)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const preset = PRESETS.find(p => p.id === presetId) ?? PRESETS[0]!

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    renderCard(canvas, draft.trim() || text, bookTitle, bookAuthor, preset)
  }, [draft, preset, text, bookTitle, bookAuthor])

  const download = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.toBlob(blob => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'quote.png'
      document.body.appendChild(a)
      a.click()
      // revoke only after the browser had a chance to start the download —
      // an immediate revoke can abort it (Firefox)
      window.setTimeout(() => {
        URL.revokeObjectURL(url)
        a.remove()
      }, 1500)
    }, 'image/png')
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Quote card" onMouseDown={e => e.stopPropagation()}>
        <header className="modal-header">
          <h2>Quote card</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="modal-body quote-body">
          <textarea
            className="quote-input"
            rows={4}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            placeholder="The passage you want to share…"
          />
          <div className="quote-presets">
            {PRESETS.map(p => (
              <button key={p.id}
                className={`quote-preset${p.id === presetId ? ' active' : ''}`}
                style={{ background: `linear-gradient(135deg, ${p.bg1}, ${p.bg2})` }}
                title={p.id}
                onClick={() => setPresetId(p.id)}
              />
            ))}
          </div>
          <canvas ref={canvasRef} className="quote-canvas" />
        </div>
        <footer className="modal-footer">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={download} disabled={!draft.trim()}>
            <Download size={14} /> Download PNG
          </button>
        </footer>
      </div>
    </div>
  )
}

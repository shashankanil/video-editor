// Turns a design into a page and moves it to a point in time. The preview, the design page and the
// export all use this, so they match.
import { MEDIA } from './base.js'

const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function value(field, values) {
  const given = values?.[field.key] ?? field.default
  if (field.kind === 'image') return given ? `${MEDIA}/file/${encodeURIComponent(given)}` : 'data:,'
  // Colours go into CSS, so nothing but a colour may pass.
  if (field.kind === 'color') return /^[#\w(),.%\s/-]{1,60}$/.test(given) ? given : field.default
  return escape(given)
}

// Stands in for a picture nobody has chosen yet. Only thumbnails show it.
const SAMPLE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 100"><rect x="3" y="3" width="174" height="94" rx="14" fill="none" stroke="#fff" stroke-width="5"/><text x="90" y="64" fill="#fff" font-family="-apple-system" font-weight="700" font-size="40" text-anchor="middle">Logo</text></svg>')}`

export function page(design, values, duration) {
  const fields = Object.fromEntries(design.fields.map((f) => [f.key, value(f, values)]))
  const body = design.html.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key) => fields[key] ?? '')
  return `<!doctype html><meta charset="utf-8"><style>
    :root { --duration: ${duration}s }
    html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent }
    *, ::before, ::after { box-sizing: border-box }
    img[src="data:,"] { visibility: hidden }
  </style>${body}`
}

// A design may come from an agent. The frame has no `allow-scripts`, so nothing in it can run.
export class DesignFrame {
  constructor(width, height) {
    this.element = document.createElement('iframe')
    this.element.setAttribute('sandbox', 'allow-same-origin')
    this.element.tabIndex = -1
    this.element.setAttribute('aria-hidden', 'true')
    this.size(width, height)
    this.moves = []
    this.time = 0
  }
  size(width, height) {
    Object.assign(this.element.style, { width: `${width}px`, height: `${height}px` })
  }
  /** Load a design. Resolves when it can be drawn. */
  show(design, values, duration) {
    let html = page(design, values, duration)
    if (this.sample) html = html.replace(/src="data:,"(?!\])/g, () => `src="${SAMPLE}"`)
    if (html === this.html) return this.loaded
    this.html = html
    this.moves = []
    this.loaded = new Promise((done) => {
      this.element.onload = async () => {
        const doc = this.element.contentDocument
        this.moves = doc.getAnimations()
        this.seek(this.time)
        await Promise.all([doc.fonts.ready, ...[...doc.images].map((i) => i.decode().catch(() => {}))])
        done()
      }
    })
    this.element.srcdoc = html
    return this.loaded
  }
  seek(time) {
    this.time = time
    for (const move of this.moves) {
      move.pause()
      move.currentTime = time * 1000
    }
  }
  /** Equal for two times when the design looks the same at both. */
  look() {
    return JSON.stringify(this.moves.map((m) => {
      const t = m.effect.getComputedTiming()
      return [t.progress, t.currentIteration]
    }))
  }
}

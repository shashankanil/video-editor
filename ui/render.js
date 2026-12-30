import { DesignFrame } from './design.js'

const frame = new DesignFrame(1920, 1080)
document.body.append(frame.element)

window.draw = async ({ number, design, placed, time, width, height }) => {
  const answer = (more) => window.__TAURI__.core.invoke('drawn', { number, ...more })
  try {
    frame.size(width, height)
    await frame.show(design, placed.values, placed.duration)
    frame.seek(time)
    // Reading a size makes the browser lay the page out now.
    frame.element.contentDocument.body.getBoundingClientRect()
    await answer({ look: frame.look() })
  } catch (error) {
    await answer({ error: String(error) })
  }
}

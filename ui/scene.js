// Holds a running scene. The code comes from an agent, so it runs in a frame that belongs to no
// site: it can't reach this page, the app or the internet. We only pass messages.
import { MEDIA } from './base.js'

export class SceneFrame {
  constructor() {
    this.element = document.createElement('iframe')
    this.element.setAttribute('sandbox', 'allow-scripts')
    this.element.tabIndex = -1
    this.element.setAttribute('aria-hidden', 'true')
    this.waiting = new Map()
    this.count = 0
    this.listen = ({ source, data }) => {
      if (source !== this.element.contentWindow) return
      if (data.ready) return this.open()
      const wait = this.waiting.get(data.number)
      this.waiting.delete(data.number)
      if (data.error) wait?.no(new Error(data.error)); else wait?.yes(data.value)
    }
    addEventListener('message', this.listen)
    this.opened = new Promise((done) => { this.open = done })
    this.element.src = `${MEDIA}/ui/scene.html`
  }
  async #ask(what, more) {
    await this.opened
    return new Promise((yes, no) => {
      this.waiting.set(++this.count, { yes, no })
      this.element.contentWindow.postMessage({ number: this.count, what, ...more }, '*')
    })
  }
  /** job: { scene, files, width, height } */
  start(job) { return this.#ask('start', { job }) }
  /** Draw a moment. */
  seek(time) { return this.#ask('seek', { time }) }
  /** Draw a moment and get it as a JPEG in base64. */
  picture(time) { return this.#ask('picture', { time }) }
  remove() { removeEventListener('message', this.listen); this.element.remove() }
}

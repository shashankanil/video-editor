// Plays a list of stretches of files as one film. Two video elements take turns, so the next
// stretch is already loaded when a cut comes.
export class Player extends EventTarget {
  /** `address` gives the address of a file from its id. */
  constructor(videos, address) {
    super()
    this.address = address
    this.videos = videos
    this.on = 0
    this.index = 0
    this.time = 0
    this.playing = false
    this.parts = []
    this.quiet = false
    // How long a loaded video takes to start moving, learned as it plays.
    this.lead = 0.25
    this.rolling = null
    for (const video of videos) {
      video.preload = 'auto'
      // Frames stop while the window is covered, but the film must still cut on time.
      video.addEventListener('timeupdate', () => this.#tick())
      video.addEventListener('error', () => video === this.now && video.getAttribute('src') && this.dispatchEvent(new Event('trouble')))
    }
    const tick = () => { this.#tick(); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }
  get now() { return this.videos[this.on] }
  get next() { return this.videos[1 - this.on] }
  get length() { return this.parts.reduce((sum, p) => sum + p.end - p.start, 0) }

  /** parts: [{ asset, start, end, fill, focus }], with times in seconds of each file. */
  load(parts, time = this.time) {
    this.parts = parts
    if (!parts.length) {
      this.pause()
      for (const video of this.videos) { video.removeAttribute('src'); video.load(); video.classList.remove('on') }
      this.time = 0
      return
    }
    this.seek(Math.min(time, this.length))
  }
  #find(time) {
    let from = 0
    for (const [index, part] of this.parts.entries()) {
      const length = part.end - part.start
      if (time < from + length || index === this.parts.length - 1) return { index, from, at: Math.min(part.start + time - from, part.end) }
      from += length
    }
  }
  #put(video, part, at) {
    const src = this.address(part.asset)
    video.style.objectFit = part.fill ? 'cover' : 'contain'
    video.style.objectPosition = part.fill ? `${part.focus * 100}% ${part.focus * 100}%` : ''
    if (video.getAttribute('src') !== src) video.src = src
    if (Math.abs(video.currentTime - at) > 0.004) video.currentTime = at
  }
  seek(time) {
    if (!this.parts.length) return
    this.time = Math.max(0, Math.min(time, this.length))
    const { index, at } = this.#find(this.time)
    this.index = index
    const src = this.address(this.parts[index].asset)
    if (this.now.getAttribute('src') !== src && this.next.getAttribute('src') === src) this.#swap()
    this.#put(this.now, this.parts[index], at)
    this.now.classList.add('on')
    if (this.playing) this.#start()
    this.#ready()
  }
  #ready() {
    this.rolling = null
    this.next.pause()
    const part = this.parts[this.index + 1]
    if (part) this.#put(this.next, part, part.start)
  }
  /** Start the next stretch, unseen and silent, so that it is moving when the cut comes. */
  #roll(part) {
    if (!this.rolling) {
      this.rolling = { at: performance.now(), known: false }
      this.next.muted = true
      this.next.play().catch(() => {})
    } else if (!this.rolling.known && this.next.currentTime > part.start + 0.001) {
      this.rolling.known = true
      const took = (performance.now() - this.rolling.at) / 1000 - (this.next.currentTime - part.start)
      this.lead = Math.min(0.6, Math.max(0.02, this.lead * 0.5 + took * 0.5))
    }
  }
  #swap() {
    this.now.pause()
    this.now.classList.remove('on')
    this.on = 1 - this.on
    this.now.classList.add('on')
    this.now.muted = this.quiet
  }
  #start() { this.now.play().catch(() => {}) }
  play() {
    if (!this.parts.length) return
    if (this.time >= this.length - 0.03) this.seek(0)
    this.playing = true
    this.#start()
    this.dispatchEvent(new Event('state'))
  }
  pause() {
    this.playing = false
    for (const video of this.videos) video.pause()
    if (this.rolling) this.#ready()
    this.dispatchEvent(new Event('state'))
  }
  set muted(value) { this.quiet = value; this.now.muted = value }
  get muted() { return this.quiet }

  #tick() {
    if (this.playing && this.parts.length && !this.now.seeking) {
      const part = this.parts[this.index]
      const from = this.parts.slice(0, this.index).reduce((sum, p) => sum + p.end - p.start, 0)
      const at = this.now.currentTime
      if (at >= part.end - 0.008 || this.now.ended) {
        if (this.index + 1 < this.parts.length) {
          this.index++
          this.time = from + part.end - part.start
          const rolling = this.rolling
          this.#swap()
          if (!rolling) this.#put(this.now, this.parts[this.index], this.parts[this.index].start)
          this.#start()
          this.#ready()
        } else {
          this.time = this.length
          this.pause()
        }
      } else {
        this.time = Math.max(from, from + at - part.start)
        const after = this.parts[this.index + 1]
        if (after && at >= part.end - this.lead) this.#roll(after)
      }
    }
    this.dispatchEvent(new Event('time'))
  }
}

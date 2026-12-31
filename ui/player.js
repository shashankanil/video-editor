// Plays a film from its own files. Each clip or layer in view has a slot with a video or picture in it.
// Clips that come next are loaded, and moving, before their cut.
import { filmLength, indexAt, lengthOf, shown, startsOf } from './plan.js'

const SOON = 2.5 // Load this long before it is needed.
const EARLY = 0.5 // Start moving this long before it is seen.

export class Player extends EventTarget {
  /** `screen` holds the pictures. `address` gives a file's address from its id, and `asset` the file itself. */
  constructor(screen, address, asset) {
    super()
    Object.assign(this, { screen, address, asset, film: null, time: 0, playing: false, quiet: false, length: 0, slots: new Map(), spare: [], last: performance.now() })
    // The film's mixed sound, when playing the clips one after another isn't enough.
    this.mix = new Audio()
    this.mix.preload = 'auto'
    this.mixed = null
    this.heard = { at: 0, when: 0 } // Where the mix was when it last moved.
    // Frames stop while the window is covered, but the film must still cut on time.
    this.mix.addEventListener('timeupdate', () => this.#tick())
    const tick = () => { this.#tick(); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }
  get empty() { return !this.film?.clips.length }
  /** The video or picture of the clip under the playhead. */
  get now() { const at = this.film && indexAt(this.film, this.time); return at && this.slots.get(this.film.clips[at.index].id)?.media }
  get muted() { return this.quiet }
  set muted(value) { this.quiet = value; this.mix.muted = value }

  load(film, time = this.time) {
    this.film = film
    this.length = filmLength(film)
    this.starts = startsOf(film)
    if (this.empty) { this.pause(); this.time = 0; this.#draw(); return }
    this.seek(Math.min(time, this.length))
  }
  /** Play this in place of the clips' own sound. `null` goes back to theirs. */
  sound(url) {
    if (url === this.mixed) return
    this.mixed = url
    this.mix.pause()
    for (const slot of [...this.slots.values(), ...this.spare]) this.#ownSound(slot.video)
    if (!url) { this.mix.removeAttribute('src'); this.mix.load(); return }
    this.mix.src = url
    this.mix.currentTime = this.time
  }
  /**
   * Clips have no sound of their own while the mix plays. Muting isn't enough: macOS would still start a muted
   * sound again after every jump and change of speed, and with some sound devices that holds the picture for seconds.
   */
  #ownSound(video) { for (const track of video.audioTracks ?? []) if (track.enabled !== !this.mixed) track.enabled = !this.mixed }
  /** The mix waits until the picture moves, because video takes longer to start than sound. */
  #startMix(video) {
    if (!this.mixed || !this.mix.paused || this.mix.ended || this.mix.seeking || this.mix.readyState < 3) return
    const moving = !video || !video.seeking && video.currentTime > this.from + 0.01
    if (!moving && performance.now() - this.began < 700) return
    if (Math.abs(this.mix.currentTime - this.time) > 0.03) { this.mix.currentTime = this.time; return }
    this.heard = { at: this.mix.currentTime, when: performance.now() }
    this.mix.play().catch(() => {})
  }
  /** Whether the mix really moves. If the sound device holds it up, the picture goes on and the mix catches up. */
  #listen(now) {
    if (!this.mixed || this.mix.paused || this.mix.seeking || this.mix.ended) return
    const at = this.mix.currentTime, stuck = now - this.heard.when > 600
    if (at === this.heard.at) return
    this.heard = { at, when: now }
    if (stuck && Math.abs(at - this.time) > 0.2) this.mix.currentTime = this.time
  }
  #begin() { this.began = this.last = performance.now(); this.from = Infinity; this.mix.pause() }

  seek(time) {
    if (this.empty) return
    this.time = Math.max(0, Math.min(time, this.length))
    this.#begin()
    if (this.mixed) this.mix.currentTime = this.time
    this.#draw(true)
    this.from = this.now?.currentTime ?? 0
  }
  play() {
    if (this.empty) return
    if (this.time >= this.length - 0.03) this.seek(0)
    this.playing = true
    this.#begin()
    this.#draw()
    this.from = this.now?.currentTime ?? 0
    this.dispatchEvent(new Event('state'))
  }
  pause() {
    const was = this.playing
    this.playing = false
    this.mix.pause()
    for (const slot of this.slots.values()) slot.video.pause()
    if (was) this.#draw(true)
    this.dispatchEvent(new Event('state'))
  }

  #tick() {
    const now = performance.now(), passed = Math.min(1, (now - this.last) / 1000)
    this.last = now
    if (this.playing && !this.empty) {
      this.#listen(now)
      const { index, from } = indexAt(this.film, this.time), clip = this.film.clips[index], end = from + lengthOf(clip), slot = this.slots.get(clip.id)
      if (this.#mixing) this.time = this.mix.ended ? this.length : Math.max(this.time - 0.2, this.mix.currentTime)
      else if (slot?.kind === 'video') {
        // The clip that is heard keeps the time, so sound never jumps.
        const v = slot.video
        if (v.ended || v.currentTime >= clip.end - 0.008) this.time = end
        else if (!v.seeking && v.readyState > 1) this.time = Math.max(from, from + (v.currentTime - clip.start) / (clip.speed ?? 1))
      } else this.time = Math.min(end, this.time + passed)
      if (this.time < this.length) this.#startMix(slot?.kind === 'video' ? slot.video : null)
      if (this.time >= this.length - 0.001) { this.time = this.length; this.pause() }
      else this.#draw()
    }
    this.dispatchEvent(new Event('time'))
  }
  get #mixing() { return this.mixed && !this.mix.paused && !this.mix.seeking && this.mix.readyState > 2 && performance.now() - this.heard.when < 600 || this.mixed && this.mix.ended }

  #slot(key, id) {
    let slot = this.slots.get(key)
    const src = this.address(id), kind = this.asset(id)?.kind === 'image' ? 'image' : 'video'
    if (slot && slot.src !== src) { this.#free(key, slot); slot = null }
    if (!slot) {
      const known = this.spare.findIndex((s) => s.src === src)
      slot = known >= 0 ? this.spare.splice(known, 1)[0] : this.spare.length > 2 ? this.spare.shift() : this.#make()
      this.slots.set(key, slot)
      Object.assign(slot, { kind, media: kind === 'image' ? slot.image : slot.video, early: false })
      slot.video.hidden = kind !== 'video'; slot.image.hidden = kind !== 'image'
      if (slot.src !== src) {
        slot.src = src
        if (kind === 'image') { slot.video.removeAttribute('src'); slot.video.load(); slot.image.src = src } else slot.video.src = src
      }
    }
    return slot
  }
  #make() {
    const box = document.createElement('div'), video = document.createElement('video'), image = document.createElement('img'), tint = document.createElement('i')
    box.className = 'slot'
    Object.assign(video, { playsInline: true, preload: 'auto', muted: true, preservesPitch: true })
    image.alt = ''
    video.addEventListener('timeupdate', () => this.#tick())
    video.audioTracks?.addEventListener('addtrack', () => this.#ownSound(video))
    const slot = { box, video, image, tint, src: null }
    video.addEventListener('error', () => video.getAttribute('src') && this.now === video && this.dispatchEvent(new Event('trouble')))
    box.append(video, image, tint)
    this.screen.append(box)
    return slot
  }
  #free(key, slot) {
    this.slots.delete(key)
    slot.video.pause()
    slot.video.muted = true
    slot.box.style.visibility = 'hidden'
    this.spare.push(slot)
  }

  /** Put every picture where it belongs. `exact` also moves them to the right frame. */
  #draw(exact = false) {
    const film = this.film, items = this.empty ? [] : shown(film, this.asset, this.time)
    const wanted = new Set(items.map((s) => s.of)), soon = []
    if (!this.empty) {
      const { index } = indexAt(film, this.time), next = film.clips[index + 1]
      if (next && this.starts[index + 1] - this.time < SOON) soon.push({ of: next.id, asset: next.asset, from: this.starts[index + 1], start: next.start, speed: next.speed ?? 1 })
      for (const l of film.layers ?? []) if (l.at > this.time && l.at - this.time < SOON) soon.push({ of: l.id, asset: l.asset, from: l.at, start: l.start, speed: 1 })
      for (const s of soon) wanted.add(s.of)
    }
    for (const [key, slot] of [...this.slots]) if (!wanted.has(key)) this.#free(key, slot)

    const heard = !this.empty && film.clips[indexAt(film, this.time).index]
    for (const [order, s] of items.entries()) {
      const slot = this.#slot(s.of, s.asset), { box, video, media, tint } = slot, [x, y, w, h] = s.within, part = (v, of) => `${(v / of) * 100}%`
      slot.early = false
      Object.assign(box.style, { visibility: 'visible', zIndex: order, opacity: s.opacity, left: part(x, film.width), top: part(y, film.height), width: part(w, film.width), height: part(h, film.height), background: s.backed ? '#000' : 'none' })
      Object.assign(media.style, { left: part(s.place[0] - x, w), top: part(s.place[1] - y, h), width: part(s.place[2], w), height: part(s.place[3], h) })
      const c = s.color
      media.style.filter = c ? `brightness(${c.brightness}) contrast(${c.contrast}) saturate(${c.saturation})` : ''
      const m = c?.warmth ?? 0
      tint.hidden = !m
      if (m) tint.style.background = m > 0 ? `rgb(255 ${255 * (1 - 0.08 * m)} ${255 * (1 - 0.32 * m)})` : `rgb(${255 * (1 + 0.32 * m)} ${255 * (1 + 0.08 * m)} 255)`
      if (slot.kind !== 'video') continue
      const clip = film.clips.find((c) => c.id === s.of), speed = clip?.speed ?? 1, leads = clip === heard && !this.#mixing
      video.muted = this.quiet || !leads || !!this.mixed || clip.volume === 0
      video.volume = Math.min(1, clip?.volume ?? 1)
      this.#follow(video, s.at, speed, exact, leads)
    }
    for (const s of soon) {
      const slot = this.#slot(s.of, s.asset), { video, box } = slot
      box.style.visibility = 'hidden'
      if (slot.kind !== 'video') continue
      video.muted = true
      // Come in from before the cut where the file has something before it, and start a little early where it hasn't.
      const back = Math.min(EARLY, s.start / s.speed), left = s.from - this.time, at = s.start - back * s.speed
      if (this.playing && left <= (back || 0.12)) { slot.early = true; this.#follow(video, Math.max(at, s.start - left * s.speed), s.speed, false, !back) }
      else if (!slot.early) { if (!video.paused) video.pause(); if (Math.abs(video.currentTime - at) > 0.004) video.currentTime = at }
    }
  }
  /** Keep a video at a time. One that leads is left to run, because the others follow it. */
  #follow(video, at, speed, exact, leads) {
    const off = video.currentTime - at
    if (!this.playing) { if (!video.paused) video.pause(); if (Math.abs(off) > 0.004) video.currentTime = at; return }
    // A jump the user asked for replaces one that is still going on.
    if (exact ? Math.abs(off) > 0.02 : !leads && Math.abs(off) > 0.5 && !video.seeking) video.currentTime = at
    // Catch up within a second, in one go: changing the rate over and over makes it stutter.
    const rate = video.playbackRate, busy = Math.abs(rate - speed) > 0.01
    if (leads || busy && (Math.abs(off) < 0.02 || off > 0 === rate > speed)) { if (busy) video.playbackRate = speed }
    else if (!busy && Math.abs(off) > 0.06 && !video.seeking) video.playbackRate = speed * (off > 0 ? 0.75 : 1.3)
    if (video.paused && !video.ended) video.play().catch(() => {})
  }
}

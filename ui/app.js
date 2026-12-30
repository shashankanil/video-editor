import { Player } from './player.js'
import { DesignFrame } from './design.js'
import { SceneFrame } from './scene.js'

const { invoke } = window.__TAURI__.core
const { listen } = window.__TAURI__.event
const $ = (id) => document.getElementById(id)

/** Make an element: h('button.main', { onclick }, 'Text', child). */
function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.')
  const node = document.createElement(name)
  if (classes.length) node.className = classes.join(' ')
  for (const [key, value] of Object.entries(props)) {
    if (key in node && key !== 'style') node[key] = value
    else if (key === 'style') Object.assign(node.style, value)
    else node.setAttribute(key, value)
  }
  node.append(...children.filter((c) => c != null))
  return node
}
const ICONS = {
  play: '<path class="solid" d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8A.8.8 0 0 0 8 5.2z"/>',
  pause: '<rect class="solid" x="6.5" y="5" width="4" height="14" rx="1.2"/><rect class="solid" x="13.5" y="5" width="4" height="14" rx="1.2"/>',
  prev: '<path d="M18 6v12l-9-6zM6 6v12"/>', next: '<path d="M6 6v12l9-6zM18 6v12"/>',
  split: '<path d="M12 3v18M8 7H4v10h4M16 7h4v10h-4"/>', delete: '<path d="M4 7h16M10 7V4h4v3M6.5 7l1 13h9l1-13"/>',
  sound: '<path d="M4 9.5v5h3.5L12 19V5L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>', silent: '<path d="M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', undo: '<path d="M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3"/>', redo: '<path d="m16 5 4 4-4 4M20 9H10a5.5 5.5 0 0 0 0 11h3"/>',
  more: '<circle class="solid" cx="6" cy="12" r="1.6"/><circle class="solid" cx="12" cy="12" r="1.6"/><circle class="solid" cx="18" cy="12" r="1.6"/>',
  cube: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>',
  audio: '<path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
}
const icon = (name) => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`; return t.content.firstChild }
const setIcon = (id, name) => $(id).replaceChildren(icon(name))

const clock = (t, fine) => {
  t = Math.max(0, fine ? Math.floor(t * 10 + 1e-6) / 10 : Math.round(t))
  const s = (t % 60).toFixed(fine ? 1 : 0).padStart(fine ? 4 : 2, '0')
  return t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${s}` : `${Math.floor(t / 60)}:${s}`
}
// The version changes when a scene is rendered again, so nothing shows the old video.
const source = (id) => `media://localhost/file/${id}?v=${asset(id)?.version ?? 0}`
const still = (id, t = 0) => `media://localhost/frame/${id}/${Math.round(t * 1000)}?v=${asset(id)?.version ?? 0}`

let view = null
let watching = null // An asset on its own, or null for the film.
let marks = [0, 0] // The stretch of that asset to add.
let chosen = null // A clip's or placed design's id.
let filmTime = 0

const player = new Player([...document.querySelectorAll('#screen video')], (id) => source(id))
const film = () => view.data.films.find((f) => f.id === view.data.film)
const asset = (id) => view.data.assets.find((a) => a.id === id)
const design = (id) => view.data.designs.find((d) => d.id === id)
const starts = () => { let t = 0; return film().clips.map((c) => { const at = t; t += c.end - c.start; return at }) }

/** Do something by the same name agents use. Shows the reason if it can't be done. */
async function act(name, args = {}) {
  try { return await invoke('run', { name, args }) } catch (error) { toast(String(error), { bad: true }); return null }
}

// ---- Small shared pieces

let toastTimer
function toast(text, { bad = false, agent = false, button, act: press } = {}) {
  const box = $('toast')
  box.className = bad ? 'bad' : agent ? 'agent-did' : ''
  box.replaceChildren(h('span', {}, text), ...(button ? [h('button', { onclick: () => { box.hidden = true; press() } }, button)] : []))
  box.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { box.hidden = true }, bad ? 8000 : 5000)
}

let menuFrom
function menu(from, items) {
  const box = $('menu')
  if (!box.hidden && menuFrom === from) { box.hidden = true; return }
  menuFrom = from
  box.replaceChildren(...items.map((item) => item === '-' ? h('hr') : item instanceof Node ? item
    : h('button', { role: 'menuitem', onclick: () => { box.hidden = true; item.act() } }, h('span', {}, item.name), item.on ? '✓' : null)))
  box.hidden = false
  const at = from.getBoundingClientRect(), size = box.getBoundingClientRect()
  box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - size.width - 8))}px`
  box.style.top = `${at.bottom + size.height + 14 > innerHeight ? at.top - size.height - 6 : at.bottom + 6}px`
  box.querySelector('button, input')?.focus()
}
addEventListener('pointerdown', (e) => { if (!$('menu').contains(e.target) && !menuFrom?.contains(e.target)) $('menu').hidden = true })

async function copy(text, button) {
  await navigator.clipboard.writeText(text)
  const old = button.textContent
  button.textContent = 'Copied'
  setTimeout(() => { button.textContent = old }, 1500)
}
const copyButton = (text, label = 'Copy') => { const b = h('button', { onclick: () => copy(text, b) }, label); return b }

async function addFiles() {
  const paths = await window.__TAURI__.dialog.open({ multiple: true, filters: [{ name: 'Video, sound, images and 3D models', extensions: ['mp4', 'mov', 'm4v', 'mp3', 'm4a', 'wav', 'aif', 'aiff', 'aac', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'glb'] }] })
  if (paths?.length) { const found = await act('import_assets', { paths }); if (found) opened(found, document.body.dataset.page === 'watch') }
}
function opened({ added, failed }, show) {
  if (failed.length) toast(failed.join('\n'), { bad: true })
  const first = added.find((a) => a.kind === 'video' || a.kind === 'audio')
  if (show && first) watch(first.id)
  else if (added.length) go('assets')
}

function go(page) {
  document.body.dataset.page = page
  for (const b of document.querySelectorAll('nav button')) b.toggleAttribute('aria-current', b.dataset.go === page)
  if (page !== 'watch') player.pause()
  if (page !== 'scenes') closeStage()
  draw()
}

// ---- Watch

function watch(id, time = 0, play = true) {
  if (!watching) filmTime = player.time
  watching = id
  chosen = null
  if (id) marks = [0, asset(id).duration]
  go('watch')
  player.load(parts(), id ? time : filmTime)
  if (play) player.play()
}
const parts = () => watching ? [{ asset: watching, start: 0, end: asset(watching).duration }] : film().clips

function layout() {
  const stage = $('stage').getBoundingClientRect()
  const source = watching && asset(watching)
  const [w, h2] = source ? [source.width || 16, source.height || 9] : [film().width, film().height]
  const scale = Math.min(stage.width / w, stage.height / h2)
  Object.assign($('screen').style, { width: `${w * scale}px`, height: `${h2 * scale}px` })
  $('over').style.transform = `scale(${scale})`
}

const frames = new Map()
function drawOver() {
  const f = film(), t = player.time
  const live = watching ? [] : f.overlays.filter((o) => t >= o.at - 0.5 && t < o.at + o.duration)
  for (const [id, frame] of frames) if (!live.some((o) => o.id === id)) { frame.element.remove(); frames.delete(id) }
  for (const o of live) {
    let frame = frames.get(o.id)
    if (!frame) { frame = new DesignFrame(f.width, f.height); frames.set(o.id, frame); $('over').append(frame.element) }
    frame.size(f.width, f.height)
    frame.show(design(o.design), o.values, o.duration)
    frame.element.style.zIndex = f.overlays.indexOf(o)
    // Loaded a little early, so it is ready on time.
    frame.element.style.visibility = t >= o.at ? 'visible' : 'hidden'
    if (t >= o.at) frame.seek(t - o.at)
  }
}

function drawWatch() {
  const f = film(), empty = !watching && !f.clips.length
  $('nothing').hidden = !empty
  $('controls').hidden = $('strip').hidden = $('aura').hidden = empty
  if (empty) {
    const some = view.data.assets.some((a) => a.kind === 'video')
    $('nothing').replaceChildren(
      h('h2', {}, some ? 'This film is empty' : 'Drop a video here'),
      h('p', {}, some ? 'Open a video from Assets and add the part you want, or ask your agent for a first cut.' : 'Watch it, cut it by hand, or connect an agent and ask for a first cut.'),
      h('div.do', {}, h('button.main', { onclick: some ? () => go('assets') : addFiles }, some ? 'Open assets' : 'Open a video'), h('button', { onclick: () => go('agents') }, 'Connect an agent')))
  }
  $('back').hidden = !watching || !f.clips.length && !watching
  $('add').hidden = !watching || asset(watching).kind !== 'video'
  $('film-tools').hidden = !!watching
  $('to-prev').hidden = $('to-next').hidden = !!watching
  layout()
  drawStrip()
  drawInspector()
}

const width = () => $('track').clientWidth
const total = () => player.length || 1

function pictures(id, start, end, wide) {
  const a = asset(id)
  if (!a || a.kind !== 'video') return []
  const each = Math.max(24, 58 * (a.width / a.height || 1.78)), count = Math.min(60, Math.ceil(wide / each))
  // Whole seconds, so trimming a clip reuses the stills it already has.
  return Array.from({ length: count }, (_, i) => h('img', { src: still(id, Math.floor(start + (end - start) * Math.min(1, (i * each) / wide))), alt: '', draggable: false, style: { width: `${each}px` } }))
}

function drawStrip() {
  const w = width(), f = film(), clips = $('clips'), lane = $('lane')
  if (!w) return
  if (watching) {
    lane.replaceChildren()
    const a = asset(watching), x = (t) => (t / a.duration) * w
    const box = h('div.clip', { style: { left: 0, width: `${w}px` } }, ...pictures(a.id, 0, a.duration, w))
    clips.replaceChildren(box)
    if (a.kind !== 'video') return
    clips.append(h('div.outside', { style: { left: 0, width: `${x(marks[0])}px` } }), h('div.outside', { style: { left: `${x(marks[1])}px`, right: 0 } }))
    marks.forEach((t, i) => clips.append(h('div.mark', { title: i ? 'End (O)' : 'Start (I)', style: { left: `${x(t)}px` }, onpointerdown: (e) => drag(e, (at) => { mark(i, at); player.seek(marks[i]) }) })))
    return
  }
  const per = w / total(), from = starts()
  clips.replaceChildren(...f.clips.map((c, i) => {
    const wide = (c.end - c.start) * per
    return h(c.id === chosen ? 'div.clip.on' : 'div.clip', { 'data-id': c.id, style: { left: `${from[i] * per}px`, width: `${wide}px` }, onpointerdown: (e) => grabClip(e, c, i) },
      ...pictures(c.asset, c.start, c.end, wide),
      h('div.edge.l', { onpointerdown: (e) => trim(e, c, i, 0) }), h('div.edge.r', { onpointerdown: (e) => trim(e, c, i, 1) }))
  }))
  lane.replaceChildren(...f.overlays.map((o) => h(o.id === chosen ? 'div.placed.on' : 'div.placed', { style: { left: `${o.at * per}px`, width: `${Math.max(6, o.duration * per - 2)}px` }, onpointerdown: (e) => moveDesign(e, o, per) },
    design(o.design).fields.filter((f) => f.kind === 'text').map((f) => o.values[f.key]).find(Boolean) ?? design(o.design).name)))
}

const timeAt = (x) => ((x - $('track').getBoundingClientRect().left) / width()) * total()
/** Follow the pointer until it is let go. */
function drag(e, move, end) {
  e.preventDefault(); e.stopPropagation()
  const from = e.clientX
  let moved = false
  const go = (p) => { moved ||= Math.abs(p.clientX - from) > 3; move(timeAt(p.clientX), p.clientX - from, moved) }
  const stop = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', stop); end?.(moved) }
  addEventListener('pointermove', go); addEventListener('pointerup', stop)
}
function choose(id) { chosen = id; drawStrip(); drawInspector() }
function mark(i, t) {
  const a = asset(watching)
  marks[i] = i ? Math.min(a.duration, Math.max(t, marks[0] + 0.1)) : Math.max(0, Math.min(t, marks[1] - 0.1))
  drawStrip()
}

$('track').addEventListener('pointerdown', (e) => { player.seek(timeAt(e.clientX)); if (!watching) choose(null); drag(e, (t) => player.seek(t)) })

function grabClip(e, clip, index) {
  if (e.button) return
  e.stopPropagation()
  player.seek(timeAt(e.clientX))
  choose(clip.id)
  const from = starts(), per = width() / total(), mid = from[index] + (clip.end - clip.start) / 2
  let to = index
  drag(e, (_, dx, moved) => {
    if (!moved) return
    const box = document.querySelector(`.clip[data-id="${clip.id}"]`)
    box.classList.add('moving'); box.style.translate = `${dx}px`
    const at = mid + dx / per
    to = film().clips.filter((c, i) => i !== index && from[i] + (c.end - c.start) / 2 < at).length
  }, (moved) => { if (moved && to !== index) act('move_clip', { clip: clip.id, index: to }); else drawStrip() })
}

function trim(e, clip, index, side) {
  player.pause()
  const a = asset(clip.asset), per = total() / width(), film0 = starts()[index]
  let next = [clip.start, clip.end]
  drag(e, (_, dx) => {
    next = [clip.start, clip.end]
    next[side] = side ? Math.min(a.duration, Math.max(clip.start + 0.1, clip.end + dx * per)) : Math.max(0, Math.min(clip.end - 0.1, clip.start + dx * per))
    const box = document.querySelector(`.clip[data-id="${clip.id}"]`)
    box.style.width = `${(next[1] - next[0]) / per}px`
    if (!side) box.style.left = `${(film0 + next[0] - clip.start) / per}px`
    box.classList.add('moving')
    // Show the frame being trimmed to.
    player.now.currentTime = next[side]
  }, (moved) => moved ? act('trim_clip', { clip: clip.id, start: next[0], end: next[1] }) : drawStrip())
}

function moveDesign(e, placed, per) {
  e.stopPropagation()
  choose(placed.id)
  const right = e.offsetX > e.target.clientWidth - 8
  let change = {}
  drag(e, (_, dx, moved) => {
    if (!moved) return
    const box = document.querySelector('.placed.on')
    if (right) { change = { duration: Math.max(0.3, placed.duration + dx / per) }; box.style.width = `${change.duration * per}px` }
    else { change = { at: Math.max(0, placed.at + dx / per) }; box.style.left = `${change.at * per}px` }
  }, (moved) => moved ? act('update_design', { placed: placed.id, ...change }) : player.seek(placed.at + Math.min(1, placed.duration / 2)))
}

function fieldInputs(d, values, change) {
  return d.fields.map((f) => {
    const now = values[f.key] ?? f.default
    let input
    if (f.kind === 'image') {
      input = h('select', {}, h('option', { value: '' }, 'Choose an image'), ...view.data.assets.filter((a) => a.kind === 'image').map((a) => h('option', { value: a.id }, a.name)))
      input.value = now
    } else if (f.kind === 'number') {
      const [min, max] = [f.min ?? 0, f.max ?? 1], says = h('output', {}, now)
      input = h('input', { type: 'range', min, max, step: 10 ** Math.floor(Math.log10((max - min) / 50)), value: now })
      input.oninput = () => { says.textContent = +(+input.value).toFixed(2) }
      input.onchange = () => change(f.key, String(+(+input.value).toFixed(3)))
      return h('label', {}, h('span', {}, f.label, says), input)
    } else input = h('input', { type: f.kind === 'color' ? 'color' : 'text', value: now })
    input.onchange = () => change(f.key, input.value)
    return h('label', {}, f.label, input)
  })
}

/** A clip whose shape differs from the film's can be moved inside the frame. */
function drawFraming(box, c) {
  const a = asset(c.asset), f = film()
  box.hidden = !a || Math.abs(a.width / a.height - f.width / f.height) < 0.02
  if (box.hidden || box.contains(document.activeElement) && box.dataset.of === c.id) return
  box.dataset.of = c.id
  const across = a.width / a.height > f.width / f.height
  const slide = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: c.focus, disabled: !c.fill })
  slide.oninput = () => { player.now.style.objectPosition = `${slide.value * 100}% ${slide.value * 100}%` }
  slide.onchange = () => { slide.blur(); act('frame_clip', { clip: c.id, focus: +slide.value }) }
  const choice = (name, fill) => h('button', { 'aria-pressed': c.fill === fill, onclick: (e) => { e.currentTarget.blur(); act('frame_clip', { clip: c.id, fill }) } }, name)
  box.replaceChildren(h('header', {}, 'Framing', h('button.icon', { 'aria-label': 'Close', onclick: () => choose(null) }, icon('close'))),
    h('div.chips', {}, choice('Fill frame', true), choice('Show all', false)),
    h('label', {}, across ? 'Left to right' : 'Top to bottom', slide))
}

function drawInspector() {
  const box = $('inspector'), o = !watching && film().overlays.find((x) => x.id === chosen)
  const clip = !watching && film().clips.find((c) => c.id === chosen)
  if (clip) return drawFraming(box, clip)
  box.hidden = !o
  if (!o) return
  if (box.contains(document.activeElement) && box.dataset.of === o.id) return // Don't disturb typing.
  box.dataset.of = o.id
  const d = design(o.design), number = (key, label) => { const i = h('input', { type: 'number', step: 0.1, min: 0, value: o[key].toFixed(1) }); i.onchange = () => act('update_design', { placed: o.id, [key]: +i.value }); return h('label', {}, label, i) }
  box.replaceChildren(h('header', {}, d.name, h('button.icon', { 'aria-label': 'Close', onclick: () => choose(null) }, icon('close'))),
    ...fieldInputs(d, o.values, (key, value) => act('update_design', { placed: o.id, values: { [key]: value } })),
    h('div.row', {}, number('at', 'Starts at'), number('duration', 'Seconds')),
    h('button', { onclick: removeChosen }, 'Remove from film'))
}

function removeChosen() {
  const f = film()
  if (f.clips.some((c) => c.id === chosen)) act('remove_clip', { clip: chosen })
  else if (f.overlays.some((o) => o.id === chosen)) act('remove_design', { placed: chosen })
}
function jump(way) {
  const cuts = [...starts(), total()]
  const to = way > 0 ? cuts.find((t) => t > player.time + 0.05) : cuts.findLast((t) => t < player.time - 0.3)
  player.seek(to ?? (way > 0 ? total() : 0))
}
async function addStretch() {
  if (await act('add_clip', { asset: watching, start: marks[0], end: marks[1] }) !== null) toast('Added to the end of the film', { button: 'Back to film', act: () => watch(null, 0, false) })
}

// ---- Assets

let kind = '', query = ''
function drawAssets() {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  $('kinds').replaceChildren(...[['', 'All'], ['video', 'Video'], ['audio', 'Sound'], ['image', 'Images'], ['model', '3D models']].map(([k, name]) => h('button', { 'aria-pressed': kind === k, onclick: () => { kind = k; drawAssets() } }, name)))
  const found = view.data.assets.filter((a) => (!kind || a.kind === kind) && words.every((w) => `${a.name} ${a.note} ${a.tags.join(' ')}`.toLowerCase().includes(w)))
  $('asset-grid').replaceChildren(...found.map((a) => {
    const gone = view.missing.includes(a.id)
    const picture = a.kind === 'video' ? h('img', { src: still(a.id, Math.min(a.duration / 3, 20)), alt: '', loading: 'lazy' }) : a.kind === 'image' ? h('img.whole', { src: source(a.id), alt: '', loading: 'lazy' }) : icon(a.kind === 'model' ? 'cube' : 'audio')
    const more = h('button.icon.more', { 'aria-label': `More for ${a.name}` }, icon('more'))
    more.onclick = () => menu(more, [
      ...(a.kind === 'video' && !gone ? [{ name: 'Add all of it to the film', act: () => act('add_clip', { asset: a.id }) }] : []),
      { name: 'Edit note', act: () => note(a) }, { name: 'Show in Finder', act: () => invoke('reveal', { what: a.id }).catch((e) => toast(e, { bad: true })) }, '-',
      { name: 'Remove from library', act: () => act('remove_asset', { asset: a.id }) }])
    return h(gone ? 'div.card.gone' : 'div.card', {},
      h('button.open', { disabled: gone || a.kind === 'image' || a.kind === 'model', onclick: () => watch(a.id), style: { opacity: 1 } }, h('div.thumb', {}, picture, a.duration ? h('span.length', {}, clock(a.duration)) : null), h('b', { title: a.name }, a.name), h('small', {}, gone ? 'The file has moved or been deleted' : a.note || a.tags.join(', '))), more)
  }))
  if (!found.length) $('asset-grid').append(h('div.empty', {}, h('p', {}, view.data.assets.length ? 'Nothing matches.' : 'Add videos, music and images. They stay where they are on your Mac.'), view.data.assets.length ? null : h('button.main', { onclick: addFiles }, 'Add files')))
}
function note(a) {
  const input = h('textarea', { value: a.note, placeholder: 'What does this show? Agents can search for it.' })
  const anchor = [...document.querySelectorAll('#asset-grid b')].find((b) => b.title === a.name) ?? $('find')
  menu(anchor, [input, { name: 'Save note', act: () => act('update_asset', { asset: a.id, note: input.value.trim() }) }])
  input.focus()
}

// ---- Designs

let openDesign = null, tryValues = {}
const loops = new Set()
/** A small live copy of a design, stopped where it is easiest to read. */
function live(d, box, values = {}, always = false) {
  const f = film(), frame = new DesignFrame(f.width, f.height)
  const fit = () => { const r = box.getBoundingClientRect(), s = Math.min(r.width / f.width, r.height / f.height); Object.assign(frame.element.style, { transform: `scale(${s})`, left: `${(r.width - f.width * s) / 2}px` }) }
  frame.time = d.duration * 0.6
  frame.sample = true
  box.append(frame.element)
  frame.show(d, values, d.duration)
  requestAnimationFrame(fit)
  const loop = { frame, fit, d, running: always, start: performance.now(), box }
  if (!always) { box.parentElement?.addEventListener('pointerenter', () => { loop.running = true; loop.start = performance.now() }); box.parentElement?.addEventListener('pointerleave', () => { loop.running = false; frame.seek(d.duration * 0.6) }) }
  loops.add(loop)
}
function drawDesigns() {
  loops.clear()
  const d = openDesign && design(openDesign)
  $('design-grid').hidden = !!d
  $('design-detail').hidden = !d
  if (d) return drawDesign(d)
  const cards = view.data.designs.map((x) => {
    const thumb = h('div.thumb.film')
    const card = h('div.card', {}, h('button.open', { onclick: () => { openDesign = x.id; tryValues = {}; drawDesigns() } }, thumb, h('b', {}, x.name), h('small', {}, x.description)))
    return [card, () => live(x, thumb)]
  })
  const ask = 'Read the designs guide in Workprint, then make a new design: '
  $('design-grid').replaceChildren(...cards.map((c) => c[0]), h('div.card', {}, h('div.thumb', {}, copyButton(ask, 'Copy prompt')), h('b', {}, 'Need another?'), h('small', {}, 'Paste this to your agent and describe the design you want.')))
  for (const [, start] of cards) start()
}
function drawDesign(d) {
  const thumb = h('div.thumb.film', { style: { aspectRatio: film().width / film().height, maxHeight: '70vh', margin: '0 auto', width: '100%' } })
  const reload = () => { loops.clear(); thumb.replaceChildren(); live(d, thumb, tryValues, true) }
  const at = watching ? filmTime : player.time
  $('design-detail').replaceChildren(h('div', {}, thumb), h('div.form', {},
    h('header', {}, h('h2', {}, d.name), h('button', { onclick: () => { openDesign = null; drawDesigns() } }, 'All designs')),
    h('p', {}, d.description),
    ...fieldInputs(d, tryValues, (key, value) => { tryValues = { ...tryValues, [key]: value }; reload() }),
    h('button.main', { disabled: !film().clips.length, onclick: async () => {
      if (await act('add_design', { design: d.id, at: Math.min(at, Math.max(0, filmLength() - 0.5)), values: tryValues }) === null) return
      const placed = film().overlays.at(-1)
      watch(null, 0, false)
      if (placed) { player.seek(placed.at); choose(placed.id); player.play() }
    } }, film().clips.length ? `Add to film at ${clock(at, true)}` : 'Add a clip to the film first'),
    d.built_in ? null : h('button', { onclick: async () => { if (await act('delete_design', { design: d.id }) !== null) { openDesign = null; drawDesigns() } } }, 'Delete design')))
  reload()
}
const filmLength = () => film().clips.reduce((sum, c) => sum + c.end - c.start, 0)

// ---- Scenes

const ENGINES = { three: 'three.js', shader: 'Shader', blender: 'Blender', cuda: 'CUDA' }
const scene = (id) => view.data.scenes.find((s) => s.id === id)
let openScene = null, stage3d = null, starters = [], engines = null
/** Whether an engine can be used, and where. */
function place(engine) {
  const ready = (about) => about?.engines?.some((e) => e.engine === engine && e.ready)
  if (ready(engines)) return 'here'
  return view.machines.find((m) => ready(m.about))?.name ?? null
}
const badge = (engine) => h(`span.engine.${engine}`, {}, ENGINES[engine])

async function drawScenes() {
  if (!engines) [engines, { starters }] = await Promise.all([invoke('engines'), invoke('run', { name: 'list_scenes', args: {} })])
  if (document.body.dataset.page !== 'scenes') return
  const s = openScene && scene(openScene)
  $('scene-grid').hidden = !!s
  $('scene-detail').hidden = !s
  if (s) return drawScene(s)
  closeStage()
  openScene = null
  const picture = (s) => s.asset && asset(s.asset) ? h('img', { src: still(s.asset, s.duration / 2), alt: '' }) : h('img', { src: `media://localhost/poster/${s.id}?${s.stale}`, alt: '', onerror: (e) => e.target.remove() })
  const mine = view.data.scenes.map((s) => {
    const now = view.rendering[s.id]
    return h('div.card', {}, h('button.open', { onclick: () => { openScene = s.id; drawScenes() } },
      h('div.thumb', {}, picture(s), badge(s.engine), h('span.length', {}, clock(s.duration)), now?.state === 'running' ? h('div.busy', {}, h('i', { 'data-scene': s.id, style: { width: `${now.progress * 100}%` } })) : null),
      h('b', {}, s.name), h('small', {}, now?.state === 'running' ? now.step : now?.state === 'failed' ? 'Rendering failed' : !s.asset ? 'Not rendered yet' : s.stale ? 'Changed since it was rendered' : 'In your library')))
  })
  const begin = starters.map((x) => {
    const where = place(x.engine)
    return h('div.card', {}, h('button.open', { onclick: async () => {
      const made = await act('start_scene', { starter: x.id })
      if (made) { openScene = made.id; drawScenes() }
    } }, h('div.thumb', {}, h('img', { src: `media://localhost/ui/starters/${x.id}.jpg`, alt: '' }), badge(x.engine)), h('b', {}, x.name), h('small', {}, x.description), where && where !== 'here' ? h('small.where', {}, `Renders on ${where}`) : where ? null : h('small.where', {}, x.engine === 'cuda' ? 'Needs a linked computer with an NVIDIA card' : 'Needs Blender, here or on a linked computer')))
  })
  $('scene-grid').replaceChildren(
    ...(mine.length ? [h('h2', {}, 'Your scenes'), h('div.grid', {}, ...mine)] : []),
    h('div.head', {}, h('div', {}, h('h2', {}, mine.length ? 'Start another' : 'Start a scene'), h('p', {}, 'Pick one, change its words and colours, and render it to a clip. Or ask your agent for something of its own.')), copyButton('Read the scenes guide in Workprint, then make a scene: ', 'Copy prompt')),
    h('div.grid', {}, ...begin))
}

function closeStage() { stage3d?.stop(); stage3d = null }
/** Plays a web scene in the window. It is drawn once out of sight first, so one that hangs can't take the window with it. */
function playScene(s, box) {
  const key = JSON.stringify([s.id, s.code, s.files, s.values, s.duration])
  // Moving a frame in the page reloads it, so a view that is still right stays where it is.
  if (stage3d?.key === key && box.contains(stage3d.element)) return
  closeStage()
  let gone = false
  const mine = stage3d = { key, element: h('div.live', {}, h('p.wait', {}, 'Drawing')), stop: () => { gone = true; mine.frame?.remove() } }
  box.replaceChildren(mine.element)
  const fail = (error) => { if (!gone) mine.element.replaceChildren(h('pre.wrong', {}, String(error))) }
  invoke('run', { name: 'preview_scene', args: { scene: s.id, times: [s.duration / 2] } }).then(async () => {
    if (gone) return
    if (s.engine !== 'three' && s.engine !== 'shader') return mine.element.replaceChildren(h('img', { src: `media://localhost/poster/${s.id}?${Date.now()}`, alt: '' }))
    mine.frame = new SceneFrame()
    mine.element.append(mine.frame.element)
    await mine.frame.start({ scene: s, files: Object.fromEntries(Object.entries(s.files).map(([k, id]) => [k, asset(id)])), width: 1280, height: 720 })
    mine.element.querySelector('.wait')?.remove()
    const from = performance.now()
    while (!gone) {
      if (document.body.dataset.page !== 'scenes') { await new Promise((r) => setTimeout(r, 200)); continue }
      await mine.frame.seek(((performance.now() - from) / 1000) % s.duration)
      await new Promise(requestAnimationFrame)
    }
  }).catch(fail)
}

function drawScene(s) {
  const now = view.rendering[s.id], running = now?.state === 'running', video = s.asset && asset(s.asset), where = place(s.engine), box = $('scene-detail')
  // Don't disturb somebody who is typing or dragging.
  if (box.dataset.of === s.id && box.contains(document.activeElement) && document.activeElement.matches('input, select')) return
  const kept = box.dataset.of === s.id && box.querySelector('.thumb.big')
  box.dataset.of = s.id
  const change = (more) => act('update_scene', { scene: s.id, ...more })
  const name = h('input', { value: s.name, 'aria-label': 'Name' }); name.onchange = () => change({ name: name.value })
  const length = h('input', { type: 'number', min: 0.5, step: 0.5, value: s.duration }); length.onchange = () => change({ duration: +length.value })
  const files = Object.entries(s.files).map(([key, id]) => {
    const pick = h('select', {}, ...view.data.assets.filter((a) => a.kind === (asset(id)?.kind === 'model' ? 'model' : a.kind) && a.kind !== 'audio' && a.id !== s.asset).map((a) => h('option', { value: a.id }, a.name)))
    pick.value = id
    pick.onchange = () => { pick.blur(); change({ files: { [key]: pick.value } }) }
    return h('label', {}, key[0].toUpperCase() + key.slice(1), pick)
  })
  const screen = kept || h('div.thumb.big'), code = h('pre', {}, s.code)
  const add = async () => { if (await act('add_clip', { asset: s.asset }) !== null) toast('Added to the end of the film', { button: 'Watch', act: () => watch(null, 0, false) }) }
  if (kept) { box.querySelector('details pre').replaceWith(code); box.lastElementChild.remove() }
  else box.replaceChildren(h('div', {}, screen, h('details', {}, h('summary', {}, 'Code'), code)))
  box.append(h('div.form', {},
    h('header', {}, badge(s.engine), h('button', { onclick: () => { openScene = null; drawScenes() } }, 'All scenes')),
    name, ...files,
    ...fieldInputs(s, s.values, (key, value) => { document.activeElement?.blur(); change({ values: { [key]: value } }) }),
    h('label', {}, 'Seconds', length),
    running ? h('div.progress', {}, h('i', { 'data-scene': s.id, style: { width: `${now.progress * 100}%` } }), h('span', { 'data-step': s.id }, now.step)) : null,
    now?.state === 'failed' ? h('pre.wrong', {}, now.reason) : null,
    running ? h('button', { onclick: () => act('cancel_scene', { scene: s.id }) }, 'Stop')
      : h(video && !s.stale ? 'button' : 'button.main', { disabled: !where, onclick: () => act('render_scene', { scene: s.id }) }, video ? 'Render again' : 'Render'),
    where && where !== 'here' ? h('p', {}, `Renders on ${where}.`) : where ? null : h('p', {}, `${ENGINES[s.engine]} isn't available. `, h('button.link', { onclick: () => go('agents') }, 'Link a computer')),
    video ? h(s.stale ? 'button' : 'button.main', { onclick: add }, 'Add to film') : null,
    h('button.quiet', { onclick: async () => { if (await act('delete_scene', { scene: s.id }) !== null) { openScene = null; drawScenes() } } }, 'Delete scene')))
  if (where) playScene(s, screen)
  else screen.replaceChildren(h('p.wait', {}, `Can't be drawn without ${ENGINES[s.engine]}`))
}

// ---- Agents

let known = null, skill = null, linking = null
const setups = {}
async function syncAgents(change = {}) {
  try { known = await invoke('agents', change) } catch (error) { toast(String(error), { bad: true }); return }
  const fresh = known.filter((a) => a.new).map((a) => a.name)
  if (fresh.length && !change.id) toast(`Added Workprint to ${fresh.length > 3 ? `${fresh.slice(0, 2).join(', ')} and ${fresh.length - 2} more agents` : fresh.join(' and ')}`, { button: 'See agents', act: () => go('agents') })
  if (document.body.dataset.page === 'agents') drawAgents()
}

function machineCard(m) {
  const row = (e) => {
    const key = `${m.id}/${e.engine}`, now = setups[key]
    return h('div.need', {}, h(e.ready ? 'i.lamp.on' : 'i.lamp'), h('span', {}, ENGINES[e.engine]),
      now ? h('small', {}, `${now.step ?? 'Starting'} ${Math.round((now.progress ?? 0) * 100)}%`)
        : e.ready ? h('small', {}, 'Ready') : e.can_set_up ? h('button', { onclick: async () => {
          setups[key] = {}; drawAgents()
          try { await invoke('set_up', { id: m.id, engine: e.engine }) } catch (error) { toast(String(error), { bad: true }) }
          delete setups[key]; drawAgents()
        } }, `Set up (${e.download_mb} MB)`) : h('small', {}, e.reason))
  }
  return h('div.box', {}, h('div.top', {}, h('div', {}, h('b', {}, m.name), h('small', {}, m.about?.card ?? 'No NVIDIA card')), h('button.quiet', { onclick: () => invoke('unlink', { id: m.id }) }, 'Unlink')), ...(m.about?.engines ?? []).map(row))
}

async function drawAgents() {
  const skills = await invoke('skills').catch(() => [])
  if (document.body.dataset.page !== 'agents' || $('agents').contains(document.activeElement) && document.activeElement.matches('input')) return
  const open = skills.find((s) => s.name === skill)
  const online = (name) => view.agents.some((a) => a.toLowerCase().startsWith(name.toLowerCase()))
  const rows = (known ?? []).map((a) => {
    const set = h('input', { type: 'checkbox', role: 'switch', checked: a.on, 'aria-label': `Use Workprint in ${a.name}` })
    set.onchange = () => { set.blur(); syncAgents({ id: a.id, on: set.checked }) }
    return h('div.box.top', {}, h('div', {}, h('b', {}, a.name), h(a.trouble ? 'small.wrong' : 'small', {}, a.trouble ?? (!a.on ? 'Off' : online(a.name) ? 'Connected' : 'Ready. New sessions have Workprint'))), a.on && online(a.name) ? h('i.lamp.on') : null, set)
  })
  const target = h('input', { placeholder: 'me@computer', 'aria-label': 'SSH address', disabled: !!linking })
  const add = async () => {
    const ssh = target.value.trim()
    if (!ssh) return target.focus()
    linking = ssh; target.blur(); drawAgents()
    try { await invoke('link', { ssh }) } catch (error) { toast(String(error), { bad: true }) }
    linking = null; drawAgents()
  }
  target.onkeydown = (e) => { if (e.key === 'Enter') add() }
  const others = view.agents.filter((a) => !(known ?? []).some((k) => a.toLowerCase().startsWith(k.name.toLowerCase())))
  $('agents').replaceChildren(
    h('div', {},
      h('section', {}, h('h2', {}, 'Your agents'), h('p', {}, 'Workprint adds itself to the agents on this Mac. They work in their own app and edit the film here while you watch. You can undo anything they do.'),
        h('div.list', {}, ...rows, ...others.map((a) => h('div.box.top', {}, h('div', {}, h('b', {}, a), h('small', {}, 'Connected')), h('i.lamp.on')))),
        known && !known.length ? h('p', {}, 'No agents found on this Mac.') : null),
      h('section', {}, h('h2', {}, 'Try asking'), ...['Make a 30 second film from the clips in my Movies folder.', 'Put my footage on a floating 3D screen with a neon title.', 'Cut everything where nothing happens, then export it.'].map((t) => h('div.ask', {}, h('p', {}, t), copyButton(t))))),
    h('div', {}, ...(open
      ? [h('section', {}, h('div', {}, h('button', { onclick: () => { skill = null; drawAgents() } }, 'Back')), h('pre', {}, open.text))]
      : [h('section', {}, h('h2', {}, 'Other computers'), h('p', {}, 'Link a Linux computer to render Blender and CUDA scenes on it. It needs Workprint installed, and your SSH key.'),
          ...view.machines.map(machineCard),
          h('div.ask', {}, target, h('button', { disabled: !!linking, onclick: add }, linking ? 'Linking' : 'Link'))),
        h('section', {}, h('h2', {}, 'Skills'), h('p', {}, 'Guides your agents read before they start. Ask one to save a new skill when it learns how you like things done.'),
          h('div', {}, ...skills.map((s) => h('button.skill', { onclick: () => { skill = s.name; drawAgents() } }, h('b', {}, s.name), h('span', {}, s.description)))))])))
}

// ---- Everything

function draw() {
  if (!view) return
  const page = document.body.dataset.page
  $('film-name').textContent = watching && page === 'watch' ? asset(watching).name : film().name
  $('undo').disabled = !view.can_undo
  $('redo').disabled = !view.can_redo
  $('agent-dot').hidden = !view.agents.length
  drawExport(view.export)
  if (page === 'watch') drawWatch()
  if (page === 'assets') drawAssets()
  if (page === 'designs') drawDesigns()
  if (page === 'scenes') drawScenes()
  if (page === 'agents') drawAgents()
}

function drawExport(now) {
  const b = $('export'), running = now.state === 'running'
  b.disabled = !film().clips.length
  b.textContent = running ? 'Cancel export' : 'Export'
  b.classList.toggle('busy', running)
  b.title = running ? now.step : ''
  b.style.setProperty('--done', running ? now.progress : 0)
}

function update(next) {
  const was = view?.export.state
  const before = view && JSON.stringify([view.data.film, watching ? null : film().clips])
  view = next
  if (watching && !asset(watching)) { watching = null; player.load(parts(), filmTime) }
  else if (!watching && JSON.stringify([view.data.film, film().clips]) !== before) player.load(parts(), player.time)
  // Leave a form alone while it is being filled in.
  if (document.body.dataset.page !== 'designs' || !openDesign || !design(openDesign)) draw()
  if (was === 'running' && view.export.state === 'done') toast('Exported', { button: 'Show in Finder', act: () => invoke('reveal', { what: 'export' }) })
  if (was === 'running' && view.export.state === 'failed') toast(`Export failed: ${view.export.reason}`, { bad: true })
}

for (const [id, name] of [['to-prev', 'prev'], ['to-next', 'next'], ['play', 'play'], ['split', 'split'], ['delete', 'delete'], ['mute', 'sound'], ['full', 'full'], ['undo', 'undo'], ['redo', 'redo']]) setIcon(id, name)
const toggle = () => player.playing ? player.pause() : player.play()
const mute = () => { player.muted = !player.muted; setIcon('mute', player.muted ? 'silent' : 'sound') }
const split = () => act('split', { time: player.time })
async function full(on = !document.body.classList.contains('full')) { document.body.classList.toggle('full', on); await window.__TAURI__.window.getCurrentWindow().setFullscreen(on); layout() }
$('play').onclick = toggle
$('stage').onclick = () => player.parts.length && toggle()
$('stage').ondblclick = () => player.parts.length && full()
$('nothing').onclick = (e) => e.stopPropagation()
$('to-prev').onclick = () => jump(-1)
$('to-next').onclick = () => jump(1)
$('split').onclick = split
$('delete').onclick = removeChosen
$('mute').onclick = mute
$('full').onclick = () => full()
$('back').onclick = () => watch(null, 0, false)
$('add').onclick = addStretch
$('undo').onclick = () => act('undo')
$('redo').onclick = () => act('redo')
$('import').onclick = addFiles
$('find').oninput = (e) => { query = e.target.value; drawAssets() }
$('export').onclick = () => act(view.export.state === 'running' ? 'cancel_export' : 'export')
$('film-name').onclick = () => {
  if (watching && document.body.dataset.page === 'watch') return watch(null, 0, false)
  const name = h('input', { value: film().name, 'aria-label': 'Film name' })
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { $('menu').hidden = true; if (name.value.trim()) act('rename_film', { name: name.value.trim() }) } }
  menu($('film-name'), [name, '-', ...view.data.films.map((f) => ({ name: f.name, on: f.id === view.data.film, act: () => { player.time = 0; act('open_film', { film: f.id }) } })), '-',
    { name: 'New film', act: () => { player.time = 0; act('new_film', { name: 'Untitled' }) } }, ...(view.data.films.length > 1 ? [{ name: 'Delete this film', act: () => act('delete_film', { film: view.data.film }) }] : [])])
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { openDesign = openScene = null; go(b.dataset.go) }

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('menu').hidden) $('menu').hidden = true; else if (document.body.classList.contains('full')) full(false); else if (chosen) choose(null); return }
  if (e.target.matches('input, textarea, select')) return
  if (e.metaKey && e.key.toLowerCase() === 'z') { e.preventDefault(); act(e.shiftKey ? 'redo' : 'undo'); return }
  if (e.metaKey && e.key === 'o') { e.preventDefault(); addFiles(); return }
  if (e.metaKey || e.ctrlKey || document.body.dataset.page !== 'watch' || !player.parts.length || !$('menu').hidden) return
  const step = e.shiftKey ? 1 : 1 / 30
  const keys = {
    ' ': toggle, k: toggle, j: () => player.seek(player.time - 5), l: () => player.seek(player.time + 5), m: mute, f: () => full(),
    arrowleft: () => { player.pause(); player.seek(player.time - step) }, arrowright: () => { player.pause(); player.seek(player.time + step) },
    ...(watching ? { i: () => mark(0, player.time), o: () => mark(1, player.time), enter: addStretch } : { s: split, backspace: removeChosen, delete: removeChosen, arrowup: () => jump(-1), arrowdown: () => jump(1) }),
  }
  const act2 = keys[e.key.toLowerCase()]
  if (act2) { e.preventDefault(); act2() }
})

player.addEventListener('state', () => { setIcon('play', player.playing ? 'pause' : 'play'); $('play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play'); document.body.classList.toggle('playing', player.playing) })
player.addEventListener('trouble', () => toast("macOS can't play this file", { bad: true }))
let shown
player.addEventListener('time', () => {
  for (const loop of loops) if (loop.running && document.body.dataset.page === 'designs') loop.frame.seek(((performance.now() - loop.start) / 1000) % (loop.d.duration + 0.6))
  if (!view || document.body.dataset.page !== 'watch' || !player.parts.length) return
  drawOver()
  $('head').style.left = `${(player.time / total()) * width()}px`
  const text = `${clock(player.time, true)}/${clock(total(), true)}`
  if (text !== shown) { shown = text; const [a, b] = text.split('/'); $('clock').replaceChildren(h('b', {}, a), ` / ${b}`) }
})
// The picture's own light, spilling out around it.
const aura = $('aura').getContext('2d', { alpha: false })
setInterval(() => {
  if (document.hidden || document.body.dataset.page !== 'watch' || document.body.classList.contains('full')) return
  if (player.parts.length && player.now.readyState > 1) { aura.globalAlpha = .35; aura.drawImage(player.now, 0, 0, 32, 18) }
}, 120)
// Tell agents what the user is looking at.
setInterval(() => view && invoke('watching', { now: { showing: document.body.dataset.page === 'watch' ? watching ? { asset: watching, name: asset(watching).name } : 'the film' : document.body.dataset.page, time: +player.time.toFixed(2), playing: player.playing, selected: chosen } }), 1000)

new ResizeObserver(() => { if (view) { if (document.body.dataset.page === 'watch') { layout(); drawStrip() } for (const l of loops) l.fit() } }).observe(document.body)

await listen('changed', (e) => update(e.payload))
await listen('exporting', (e) => { if (view) { view.export = e.payload; drawExport(e.payload) } })
await listen('did', ({ payload: { who, text } }) => { if (who || text.startsWith('Rendered')) toast(who ? `${who}: ${text}` : text, /^(Undid|Redid|Rendered|Added .* library|Saved)/.test(text) ? { agent: true } : { agent: true, button: 'Undo', act: () => act('undo') }) })
await listen('rendering', ({ payload: { scene: id, now } }) => {
  if (!view) return
  const before = view.rendering[id]?.state
  view.rendering[id] = now
  if (now.state !== 'running' || before !== 'running') { if (document.body.dataset.page === 'scenes') drawScenes(); return }
  for (const bar of document.querySelectorAll(`[data-scene="${id}"]`)) bar.style.width = `${now.progress * 100}%`
  for (const step of document.querySelectorAll(`[data-step="${id}"]`)) step.textContent = now.step
})
await listen('setup', ({ payload: { machine, engine, now } }) => { if (now?.state === 'running') { setups[`${machine}/${engine}`] = now; if (document.body.dataset.page === 'agents') drawAgents() } })
await listen('play', ({ payload: p }) => { watch(p.asset ?? null, p.time ?? 0, false); if (p.time != null) player.seek(p.time); if (!p.paused) player.play() })
await listen('opened', (e) => opened(e.payload, !e.payload.dropped || document.body.dataset.page === 'watch'))
await listen('trouble', (e) => toast(e.payload, { bad: true }))
await listen('tauri://drag-enter', () => document.body.classList.add('dropping'))
for (const name of ['tauri://drag-leave', 'tauri://drag-drop']) await listen(name, () => document.body.classList.remove('dropping'))
update(await invoke('view'))
go('watch')
syncAgents()

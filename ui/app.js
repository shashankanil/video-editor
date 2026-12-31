import { Player } from './player.js'
import { filmLength as lengthOfFilm, lengthOf, startsOf } from './plan.js'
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

const player = new Player($('pictures'), (id) => source(id), (id) => asset(id))
const film = () => view.data.films.find((f) => f.id === view.data.film)
const asset = (id) => view.data.assets.find((a) => a.id === id)
const design = (id) => view.data.designs.find((d) => d.id === id)
const starts = () => startsOf(film())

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

/** An agent takes the user to something. */
async function show({ page, item, full: fill }) {
  if (page === 'watch') {
    if (watching) watch(null, undefined, false); else go('watch')
    if (item) {
      const i = film().clips.findIndex((c) => c.id === item), o = i < 0 ? placed(item) : null, at = o ? o.at : starts()[i], long = o ? lasts(o) : lengthOf(film().clips[i])
      // Things fade in, so the start of one often shows nothing.
      if (!player.playing && (player.time < at + .5 || player.time > at + long - .5)) player.seek(at + Math.min(long / 2, 2))
      choose(item)
    }
  } else if (page) {
    openDesign = page === 'designs' ? item : null; openScene = page === 'scenes' ? item : null; skill = page === 'agents' ? item : null; tryValues = {}
    if (page === 'assets') { query = item ? asset(item).name : ''; kind = ''; $('find').value = query }
    go(page)
  }
  if (fill !== null && fill !== undefined && fill !== document.body.classList.contains('full')) { if (fill && !page) go('watch'); full(fill) }
}

// ---- Watch

function watch(id, time, play = true) {
  if (!watching) filmTime = player.time
  watching = id
  chosen = null
  if (id) marks = [0, asset(id).duration]
  go('watch')
  player.load(parts(), time ?? (id ? 0 : filmTime))
  mixSound()
  if (play) player.play()
}
/** What the player plays: the film, or one file as a film of its own. */
function parts() {
  if (!watching) return film()
  const a = asset(watching)
  return { width: a.width || 16, height: a.height || 9, layers: [], clips: [{ id: 'whole', asset: a.id, start: 0, end: a.duration, fill: false }] }
}
/** Films with music, fades or changed speeds are mixed into one sound, the same one that exports get. */
let mixes = 0, mixOf = null
async function mixSound() {
  const mine = ++mixes
  // The last mix of this film stays until the new one is ready, so nothing is loaded again without need.
  if (watching || !film().clips.length || film().id !== mixOf) player.sound(null)
  if (watching || !film().clips.length) return
  const name = await invoke('run', { name: 'mix', args: {} }).catch((e) => { toast(`The sound can't be mixed: ${e}`, { bad: true }) })
  if (mine !== mixes) return
  mixOf = film().id
  player.sound(name ? `media://localhost/mix/${name}` : null)
}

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
  if (a?.kind === 'image') return [h('img', { src: source(id), alt: '', draggable: false, style: { width: '100%', objectFit: 'cover' } })]
  if (!a || a.kind !== 'video') return []
  const each = Math.max(24, 58 * (a.width / a.height || 1.78)), count = Math.min(60, Math.ceil(wide / each))
  // Whole seconds, so trimming a clip reuses the stills it already has.
  return Array.from({ length: count }, (_, i) => h('img', { src: still(id, Math.floor(start + (end - start) * Math.min(1, (i * each) / wide))), alt: '', draggable: false, style: { width: `${each}px` } }))
}

let rowCount = 0
/** Things that play at the same time get a row each, so none hides another. */
function rowsOf(list) {
  const rows = []
  for (const o of [...list].sort((a, b) => a.at - b.at)) {
    const row = rows.find((r) => r.end <= o.at + .01) ?? (rows.push({ items: [] }), rows.at(-1))
    row.items.push(o)
    row.end = o.at + lasts(o)
  }
  return rows.map((r) => r.items)
}

function drawStrip() {
  const w = width(), f = film(), clips = $('clips'), lane = $('lane'), sounds = $('sounds')
  if (!w) return
  if (watching) {
    lane.replaceChildren(); sounds.replaceChildren()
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
    const wide = lengthOf(c) * per, says = [c.speed && c.speed !== 1 ? `${+c.speed.toFixed(2)}×` : '', c.volume === 0 ? 'Silent' : ''].filter(Boolean).join(' ')
    return h(c.id === chosen ? 'div.clip.on' : 'div.clip', { 'data-id': c.id, style: { left: `${from[i] * per}px`, width: `${wide}px` }, onpointerdown: (e) => grabClip(e, c, i) },
      ...pictures(c.asset, c.start, c.end, wide), says && wide > 40 ? h('span.says', {}, says) : null,
      h('div.edge.l', { onpointerdown: (e) => trim(e, c, i, 0) }), h('div.edge.r', { onpointerdown: (e) => trim(e, c, i, 1) }))
  }), ...f.clips.flatMap((c, i) => c.join && i ? [h(`div.join.${c.join.kind}`, { style: { left: `${from[i] * per}px` } })] : []))
  const words = (o) => design(o.design).fields.filter((f) => f.kind === 'text').map((f) => o.values[f.key]).find(Boolean) ?? design(o.design).name
  const row = (kind, list, name) => rowsOf(list).map((list) => h('div.row-of', {}, ...list.map((o) => h(`div.placed.${kind}${o.id === chosen ? '.on' : ''}`, { title: name(o), style: { left: `${o.at * per}px`, width: `${Math.max(3, lasts(o) * per - 2)}px` }, onpointerdown: (e) => movePlaced(e, o, per) }, name(o)))))
  const file = (o) => asset(o.asset)?.name ?? 'Missing file'
  lane.replaceChildren(...row('design', f.overlays.filter((o) => !o.caption), words), ...row('line', f.overlays.filter((o) => o.caption), words), ...row('layer', f.layers ?? [], file))
  sounds.replaceChildren(...row('sound', f.sounds ?? [], (o) => `♪ ${file(o)}`))
  // More rows leave less room for the picture.
  if (rowCount !== (rowCount = lane.childElementCount + sounds.childElementCount)) layout()
}
/** What is placed on the film, and which tool changes it. */
const lasts = (o) => o.duration ?? Math.min(o.end - o.start, total() - o.at)
const changePlaced = (o, change) => o.design ? act('update_design', { placed: o.id, ...change }) : o.duration ? act('update_layer', { layer: o.id, ...change }) : act('update_sound', { sound: o.id, ...change })
const placed = (id) => [...film().overlays, ...film().layers ?? [], ...film().sounds ?? []].find((o) => o.id === id)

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
  const from = starts(), per = width() / total(), mid = from[index] + lengthOf(clip) / 2
  let to = index
  drag(e, (_, dx, moved) => {
    if (!moved) return
    const box = document.querySelector(`.clip[data-id="${clip.id}"]`)
    box.classList.add('moving'); box.style.translate = `${dx}px`
    const at = mid + dx / per
    to = film().clips.filter((c, i) => i !== index && from[i] + lengthOf(c) / 2 < at).length
  }, (moved) => { if (moved && to !== index) act('update_clip', { clip: clip.id, index: to }); else drawStrip() })
}

function trim(e, clip, index, side) {
  player.pause()
  // A picture can last as long as you like.
  const a = asset(clip.asset), most = a.kind === 'image' ? 600 : a.duration, speed = clip.speed ?? 1, per = (total() / width()) * speed, film0 = starts()[index]
  let next = [clip.start, clip.end]
  drag(e, (_, dx) => {
    next = [clip.start, clip.end]
    next[side] = side ? Math.min(most, Math.max(clip.start + 0.1, clip.end + dx * per)) : Math.max(0, Math.min(clip.end - 0.1, clip.start + dx * per))
    const box = document.querySelector(`.clip[data-id="${clip.id}"]`)
    box.style.width = `${(next[1] - next[0]) / per}px`
    if (!side) box.style.left = `${(film0 * speed + next[0] - clip.start) / per}px`
    box.classList.add('moving')
    // Show the frame being trimmed to.
    if (player.now && a.kind === 'video') player.now.currentTime = next[side]
  }, (moved) => moved ? act('update_clip', { clip: clip.id, start: next[0], end: next[1] }) : drawStrip())
}

function movePlaced(e, o, per) {
  e.stopPropagation()
  choose(o.id)
  const right = e.offsetX > e.target.clientWidth - 8
  let change = {}
  drag(e, (_, dx, moved) => {
    if (!moved) return
    const box = document.querySelector('.placed.on')
    if (right) { const long = Math.max(0.3, lasts(o) + dx / per); change = o.duration ? { duration: long } : { end: o.start + long }; box.style.width = `${long * per}px` }
    else { change = { at: Math.max(0, o.at + dx / per) }; box.style.left = `${change.at * per}px` }
  }, (moved) => moved ? changePlaced(o, change) : player.seek(o.at + Math.min(1, lasts(o) / 2)))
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

const slider = (label, now, min, max, change, { step = 0.05, show = (v) => `${Math.round(v * 100)}%`, live } = {}) => {
  const says = h('output', {}, show(now)), input = h('input', { type: 'range', min, max, step })
  input.value = now
  input.oninput = () => { says.textContent = show(+input.value); live?.(+input.value) }
  input.onchange = () => { input.blur(); change(+input.value) }
  return h('label', {}, h('span', {}, label, says), input)
}
const seconds = (label, now, change) => { const i = h('input', { type: 'number', step: 0.1, min: 0, value: (+now).toFixed(1) }); i.onchange = () => change(+i.value); return h('label', {}, label, i) }
const chips = (now, list, change) => h('div.chips', {}, ...list.map(([value, name]) => h('button', { 'aria-pressed': now === value, onclick: (e) => { e.currentTarget.blur(); change(value) } }, name)))
const top = (name) => h('header', {}, name, h('button.icon', { 'aria-label': 'Close', onclick: () => choose(null) }, icon('close')))
const removal = () => h('button', { onclick: removeChosen }, 'Remove from film')

function clipForm(c) {
  const a = asset(c.asset), f = film(), first = f.clips[0].id === c.id, change = (more) => act('update_clip', { clip: c.id, ...more })
  const shaped = a && Math.abs(a.width / a.height - f.width / f.height) > 0.02, zoom = c.zoom ?? 1, color = { brightness: 1, contrast: 1, saturation: 1, warmth: 0, ...c.color }
  const tint = (key, name, min, max) => slider(name, color[key], min, max, (v) => { const next = { ...color, [key]: v }; change({ color: next.brightness === 1 && next.contrast === 1 && next.saturation === 1 && !next.warmth ? null : next }) }, key === 'warmth' ? { show: (v) => v === 0 ? 'As it is' : v > 0 ? `Warm ${Math.round(v * 100)}` : `Cold ${Math.round(-v * 100)}` } : {})
  const colors = h('details', { open: !!c.color }, h('summary', {}, 'Colour'), tint('brightness', 'Brightness', 0.5, 1.5), tint('contrast', 'Contrast', 0.5, 1.5), tint('saturation', 'Saturation', 0, 2), tint('warmth', 'Warmth', -1, 1))
  const [x, y] = c.at ?? [c.focus, c.focus]
  return [top(a?.name ?? 'Clip'),
    shaped ? chips(c.fill, [[true, 'Fill frame'], [false, 'Show all']], (fill) => change({ fill })) : null,
    slider('Zoom', zoom, 1, 4, (v) => change({ zoom: v }), { show: (v) => `${v.toFixed(2)}×` }),
    zoom > 1 || shaped && c.fill || c.to ? slider('Left to right', x, 0, 1, (v) => change({ x: v })) : null,
    zoom > 1 || shaped && c.fill || c.to ? slider('Top to bottom', y, 0, 1, (v) => change({ y: v })) : null,
    chips(!!c.to, [[false, 'Still'], [true, 'Slow push in']], (on) => change({ to: on ? { zoom: Math.min(8, zoom * 1.15), x, y } : null })),
    a?.kind === 'video' ? slider('Speed', c.speed ?? 1, 0.25, 4, (v) => change({ speed: v }), { show: (v) => `${v.toFixed(2)}×` }) : null,
    a?.kind === 'video' ? slider('Volume', c.volume ?? 1, 0, 2, (v) => change({ volume: v })) : null,
    h('h4', {}, first ? 'How it begins' : 'From the clip before'),
    chips(c.join?.kind ?? null, first ? [[null, 'At once'], ['black', 'Fade in']] : [[null, 'Cut'], ['dissolve', 'Dissolve'], ['black', 'Through black']], (kind) => change({ join: kind && { kind, seconds: c.join?.seconds ?? 0.6 } })),
    c.join ? slider('How long', c.join.seconds, 0.1, 3, (v) => change({ join: { ...c.join, seconds: v } }), { step: 0.1, show: (v) => `${v.toFixed(1)} s` }) : null,
    colors, removal()]
}
function soundForm(s) {
  const change = (more) => act('update_sound', { sound: s.id, ...more })
  return [top(asset(s.asset)?.name ?? 'Sound'), slider('Volume', s.volume, 0, 2, (v) => change({ volume: v })),
    slider('While people speak', s.duck, 0, 1, (v) => change({ duck: v }), { show: (v) => v === 1 ? 'No change' : `${Math.round(v * 100)}%` }),
    h('div.row', {}, seconds('Fade in', s.fade_in, (v) => change({ fade_in: v })), seconds('Fade out', s.fade_out, (v) => change({ fade_out: v }))),
    h('div.row', {}, seconds('Starts at', s.at, (v) => change({ at: v })), seconds('From in the file', s.start, (v) => change({ start: v }))), removal()]
}
function layerForm(l) {
  const change = (more) => act('update_layer', { layer: l.id, ...more }), a = asset(l.asset), inset = Math.min(l.width, 0.45)
  const corner = (x, y) => ({ width: inset, x: x ? 1 - inset / 2 - 0.03 : inset / 2 + 0.03, y: y ? 1 - inset / 2 - 0.05 : inset / 2 + 0.05 })
  return [top(a?.name ?? 'Layer'),
    chips(null, [[{ width: 1, height: 1, x: 0.5, y: 0.5 }, 'Cover'], [corner(0, 0), '↖'], [corner(1, 0), '↗'], [corner(0, 1), '↙'], [corner(1, 1), '↘']], change),
    slider('Size', l.width, 0.05, 1, (v) => change({ width: v })), slider('Across', l.x, 0, 1, (v) => change({ x: v })), slider('Down', l.y, 0, 1, (v) => change({ y: v })),
    slider('Opacity', l.opacity, 0, 1, (v) => change({ opacity: v })), a?.kind === 'video' ? slider('Its sound', l.volume, 0, 2, (v) => change({ volume: v })) : null,
    h('div.row', {}, seconds('Starts at', l.at, (v) => change({ at: v })), seconds('Seconds', l.duration, (v) => change({ duration: v })), seconds('Fade', l.fade, (v) => change({ fade: v }))), removal()]
}
function designForm(o) {
  const d = design(o.design), change = (more) => act('update_design', { placed: o.id, ...more })
  return [top(d.name), ...fieldInputs(d, o.values, (key, value) => change({ values: { [key]: value } })), h('div.row', {}, seconds('Starts at', o.at, (v) => change({ at: v })), seconds('Seconds', o.duration, (v) => change({ duration: v }))), removal()]
}
function drawInspector() {
  const box = $('inspector'), clip = !watching && film().clips.find((c) => c.id === chosen), o = !watching && placed(chosen), f = film()
  box.hidden = !clip && !o
  if (box.hidden) return
  // Don't disturb typing or dragging.
  if (box.contains(document.activeElement) && document.activeElement.matches('input, select') && box.dataset.of === chosen) return
  const top = box.dataset.of === chosen ? box.scrollTop : 0, open = box.dataset.of === chosen && box.querySelector('details')?.open
  box.dataset.of = chosen
  box.replaceChildren(...(clip ? clipForm(clip) : f.sounds?.includes(o) ? soundForm(o) : f.layers?.includes(o) ? layerForm(o) : designForm(o)).filter(Boolean))
  if (open) box.querySelector('details').open = true
  box.scrollTop = top
}

function removeChosen() {
  if (film().clips.some((c) => c.id === chosen) || placed(chosen)) act('remove', { ids: [chosen] })
}
function jump(way) {
  const cuts = [...starts(), total()]
  const to = way > 0 ? cuts.find((t) => t > player.time + 0.05) : cuts.findLast((t) => t < player.time - 0.3)
  player.seek(to ?? (way > 0 ? total() : 0))
}
async function addStretch() {
  if (await act('add_clip', { asset: watching, start: marks[0], end: marks[1] }) !== null) toast('Added to the end of the film', { button: 'Back to film', act: () => watch(null, undefined, false) })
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
      ...((a.kind === 'video' || a.kind === 'image') && a.width && !gone ? [{ name: a.kind === 'video' ? 'Add all of it to the film' : 'Add to the film', act: () => act('add_clip', { asset: a.id }) }] : []),
      ...((a.kind === 'video' || a.kind === 'image') && a.width && !gone && film().clips.length ? [{ name: `Show over the film at ${clock(here(), true)}`, act: () => put('add_layer', { asset: a.id, at: here(), width: 0.3, x: 0.82, y: 0.8 }) }] : []),
      ...(a.kind === 'audio' && !gone && film().clips.length ? [{ name: 'Play under the film', act: () => put('add_sound', { asset: a.id, volume: 0.6, fade_out: 2, duck: 0.3 }) }] : []),
      { name: 'Edit note', act: () => note(a) }, { name: 'Show in Finder', act: () => act('reveal', { asset: a.id }) }, { name: gone ? 'Find the file' : 'Use another file', act: () => relink(a) }, '-',
      { name: 'Remove from library', act: () => act('remove_asset', { asset: a.id }) }])
    return h(gone ? 'div.card.gone' : 'div.card', {},
      h('button.open', { disabled: gone || a.kind === 'image' || a.kind === 'model', onclick: () => watch(a.id), style: { opacity: 1 } }, h('div.thumb', {}, picture, a.duration ? h('span.length', {}, clock(a.duration)) : null), h('b', { title: a.name }, a.name), h('small', {}, gone ? 'The file has moved or been deleted' : a.note || a.tags.join(', '))), more)
  }))
  if (!found.length) $('asset-grid').append(h('div.empty', {}, h('p', {}, view.data.assets.length ? 'Nothing matches.' : 'Add videos, music and images. They stay where they are on your Mac.'), view.data.assets.length ? null : h('button.main', { onclick: addFiles }, 'Add files')))
}
/** The playhead's place in the film, whatever is open. */
const here = () => Math.min(watching ? filmTime : player.time, Math.max(0, filmLength() - 0.5))
async function put(name, args) { const at = here(); if (await act(name, args) !== null) { watch(null, undefined, false); player.seek(at) } }
function note(a) {
  const input = h('textarea', { value: a.note, placeholder: 'What does this show? Agents can search for it.' })
  const anchor = [...document.querySelectorAll('#asset-grid b')].find((b) => b.title === a.name) ?? $('find')
  menu(anchor, [input, { name: 'Save note', act: () => act('update_asset', { asset: a.id, note: input.value.trim() }) }])
  input.focus()
}

async function relink(a) {
  const path = await window.__TAURI__.dialog.open({ title: `Choose the file for ${a.name}` })
  if (path) act('relink_asset', { asset: a.id, path })
}

// ---- Designs

let openDesign = null, tryValues = {}
/** Counts the cards while the page opens, so that they light up one after another. */
let arriving = null
/** What a design is shown over: the film's own first picture, if there is one. */
function behind() {
  const first = film().clips[0]
  return first && !view.missing.includes(first.asset) ? h('img.behind', { src: still(first.asset, (first.start + first.end) / 2), alt: '' }) : null
}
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
  if (arriving !== null && !always) Object.assign(loop, { running: true, once: true, start: performance.now() + 150 + 110 * arriving++ })
  if (!always) { box.parentElement?.addEventListener('pointerenter', () => { loop.running = true; loop.once = false; loop.start = performance.now() }); box.parentElement?.addEventListener('pointerleave', () => { loop.running = false; frame.seek(d.duration * 0.6) }) }
  loops.add(loop)
}
function drawDesigns() {
  loops.clear()
  const d = openDesign && design(openDesign)
  $('design-grid').hidden = !!d
  $('design-detail').hidden = !d
  if (d) return drawDesign(d)
  const cards = view.data.designs.map((x) => {
    const thumb = h('div.thumb.film', {}, behind())
    const card = h('div.card', {}, h('button.open', { onclick: () => { openDesign = x.id; tryValues = {}; drawDesigns() } }, thumb, h('b', {}, x.name), h('small', {}, x.description)))
    return [card, () => live(x, thumb)]
  })
  const ask = 'Read the designs guide in Workprint, then make a new design: '
  $('design-grid').replaceChildren(...cards.map((c) => c[0]), h('div.card', {}, h('div.thumb', {}, copyButton(ask, 'Copy prompt')), h('b', {}, 'Need another?'), h('small', {}, 'Paste this to your agent and describe the design you want.')))
  for (const [, start] of cards) start()
}
function drawDesign(d) {
  const thumb = h('div.thumb.film', { style: { aspectRatio: film().width / film().height, maxHeight: '70vh', margin: '0 auto', width: '100%' } })
  const reload = () => { loops.clear(); thumb.replaceChildren(...[behind()].filter(Boolean)); live(d, thumb, tryValues, true) }
  const at = watching ? filmTime : player.time
  $('design-detail').replaceChildren(h('div', {}, thumb), h('div.form', {},
    h('header', {}, h('h2', {}, d.name), h('button', { onclick: () => { openDesign = null; drawDesigns() } }, 'All designs')),
    h('p', {}, d.description),
    ...fieldInputs(d, tryValues, (key, value) => { tryValues = { ...tryValues, [key]: value }; reload() }),
    h('button.main', { disabled: !film().clips.length, onclick: async () => {
      if (await act('add_design', { design: d.id, at: Math.min(at, Math.max(0, filmLength() - 0.5)), values: tryValues }) === null) return
      const placed = film().overlays.at(-1)
      watch(null, undefined, false)
      if (placed) { player.seek(placed.at); choose(placed.id); player.play() }
    } }, film().clips.length ? `Add to film at ${clock(at, true)}` : 'Add a clip to the film first'),
    d.built_in ? null : h('button', { onclick: async () => { if (await act('delete_design', { design: d.id }) !== null) { openDesign = null; drawDesigns() } } }, 'Delete design')))
  reload()
}
const filmLength = () => lengthOfFilm(film())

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
  const add = async () => { if (await act('add_clip', { asset: s.asset }) !== null) toast('Added to the end of the film', { button: 'Watch', act: () => watch(null, undefined, false) }) }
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

let known = null, skill = null, linking = null, network = null
async function setNetwork(change) {
  network = await (change ? act('set_network', change) : act('get_network')) ?? network
  if (document.body.dataset.page === 'agents') drawAgents()
}
/** Letting agents on other computers use this Workprint. */
function networkCard() {
  const n = network
  const way = (key, name, about) => {
    const set = h('input', { type: 'checkbox', role: 'switch', checked: n[key], 'aria-label': name }), found = n.addresses.some((a) => a.way === key)
    set.onchange = () => { set.blur(); setNetwork({ [key]: set.checked }) }
    return h('div.box.top', {}, h('div', {}, h('b', {}, name), h('small', {}, n[key] && !found ? 'On, but this Mac isn\'t connected to it now' : about)), set)
  }
  const on = n.addresses.filter((a) => a.on)
  return h('section', {}, h('h2', {}, 'Agents on other computers'), h('p', {}, 'They edit, render and export here, and send files here themselves. Off, only this Mac can connect.'),
    h('div.list', {}, way('tailscale', 'Over Tailscale', 'Your own computers, encrypted'), way('lan', 'This network', 'Your home or office. Others on it could read what is sent')),
    ...on.map((a) => h('div.box', {}, h('small.address', {}, `${a.url}/mcp`), h('div.do', {},
      copyButton(`workprint join ${a.url} ${n.key}`, 'Copy for a computer with Workprint'),
      copyButton(`claude mcp add --transport http workprint ${a.url}/mcp --header "Authorization: Bearer ${n.key}"`, 'Copy for Claude Code')))),
    on.length ? h('div.ask', {}, h('p', {}, 'What you copy holds a key. Anyone with it can edit here.'), h('button.quiet', { onclick: () => { setNetwork({ new_key: true }); toast('Made a new key. Computers that connected before have to be added again') } }, 'New key')) : null)
}
const setups = {}
async function syncAgents(change) {
  const found = await (change ? act('set_agent', change) : act('list_agents'))
  if (!found) { if (document.body.dataset.page === 'agents') drawAgents(); return }
  known = found.agents
  const fresh = known.filter((a) => a.new).map((a) => a.name)
  if (fresh.length && !change) toast(`Added Workprint to ${fresh.length > 3 ? `${fresh.slice(0, 2).join(', ')} and ${fresh.length - 2} more agents` : fresh.join(' and ')}`, { button: 'See agents', act: () => go('agents') })
  if (document.body.dataset.page === 'agents') drawAgents()
}

function machineCard(m) {
  const row = (e) => {
    const key = `${m.id}/${e.engine}`, now = setups[key]
    return h('div.need', {}, h(e.ready ? 'i.lamp.on' : 'i.lamp'), h('span', {}, ENGINES[e.engine]),
      now ? h('small', {}, `${now.step ?? 'Starting'} ${Math.round((now.progress ?? 0) * 100)}%`)
        : e.ready ? h('small', {}, 'Ready') : e.can_set_up ? h('button', { onclick: async () => {
          setups[key] = {}; drawAgents()
          if (await act('set_up_environment', { on: m.id, engine: e.engine }) === null) { delete setups[key]; drawAgents() }
        } }, `Set up (${e.download_mb} MB)`) : h('small', {}, e.reason))
  }
  return h('div.box', {}, h('div.top', {}, h('div', {}, h('b', {}, m.name), h('small', {}, m.about?.card ?? 'No NVIDIA card')), h('button.quiet', { onclick: () => act('unlink_computer', { computer: m.id }) }, 'Unlink')), ...(m.about?.engines ?? []).map(row))
}

async function drawAgents() {
  const skills = await invoke('skills').catch(() => [])
  if (document.body.dataset.page !== 'agents' || $('agents').contains(document.activeElement) && document.activeElement.matches('input')) return
  const open = skills.find((s) => s.name === skill)
  const online = (name) => view.agents.some((a) => a.toLowerCase().startsWith(name.toLowerCase()))
  const rows = (known ?? []).map((a) => {
    const set = h('input', { type: 'checkbox', role: 'switch', checked: a.on, 'aria-label': `Use Workprint in ${a.name}` })
    set.onchange = () => { set.blur(); syncAgents({ agent: a.id, on: set.checked }) }
    return h('div.box.top', {}, h('div', {}, h('b', {}, a.name), h(a.trouble ? 'small.wrong' : 'small', {}, a.trouble ?? (!a.on ? 'Off' : online(a.name) ? 'Connected' : 'Ready. New sessions have Workprint'))), a.on && online(a.name) ? h('i.lamp.on') : null, set)
  })
  const target = h('input', { placeholder: 'me@computer', 'aria-label': 'SSH address', disabled: !!linking })
  const add = async () => {
    const ssh = target.value.trim()
    if (!ssh) return target.focus()
    linking = ssh; target.blur(); drawAgents()
    await act('link_computer', { ssh })
    linking = null; drawAgents()
  }
  target.onkeydown = (e) => { if (e.key === 'Enter') add() }
  const others = view.agents.filter((a) => !(known ?? []).some((k) => a.toLowerCase().startsWith(k.name.toLowerCase())))
  $('agents').replaceChildren(
    h('div', {},
      h('section', {}, h('h2', {}, 'Your agents'), h('p', {}, 'Workprint adds itself to the agents on this Mac. They work in their own app and edit the film here while you watch. You can undo any edit they make.'),
        h('div.list', {}, ...rows, ...others.map((a) => h('div.box.top', {}, h('div', {}, h('b', {}, a), h('small', {}, 'Connected')), h('i.lamp.on')))),
        known && !known.length ? h('p', {}, 'No agents found on this Mac.') : null),
      h('section', {}, h('h2', {}, 'Try asking'), ...['Make a 30 second film from the clips in my Movies folder.', 'Put my footage on a floating 3D screen with a neon title.', 'Cut everything where nothing happens, then export it.'].map((t) => h('div.ask', {}, h('p', {}, t), copyButton(t))))),
    h('div', {}, ...(open
      ? [h('section', {}, h('div', {}, h('button', { onclick: () => { skill = null; drawAgents() } }, 'Back'), open.own ? h('button.quiet', { onclick: async () => { if (await act('delete_skill', { skill: open.name }) !== null) { skill = null; drawAgents() } } }, 'Delete skill') : null), h('pre', {}, open.text))]
      : [network ? networkCard() : null, h('section', {}, h('h2', {}, 'Render elsewhere'), h('p', {}, 'Link a Linux computer to render Blender and CUDA scenes on it. It needs Workprint installed, and your SSH key.'),
          ...view.machines.map(machineCard),
          h('div.ask', {}, target, h('button', { disabled: !!linking, onclick: add }, linking ? 'Linking' : 'Link'))),
        h('section', {}, h('h2', {}, 'Skills'), h('p', {}, 'Guides your agents read before they start. Ask one to save a new skill when it learns how you like things done.'),
          h('div', {}, ...skills.map((s) => h('button.skill', { onclick: () => { skill = s.name; drawAgents() } }, h('b', {}, s.name), h('span', {}, s.description)))))].filter(Boolean))))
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
  b.classList.toggle('running', running)
  b.title = running ? now.step : ''
  b.style.setProperty('--done', running ? now.progress : 0)
}

function update(next) {
  const was = view?.export.state
  const pictures = (f) => JSON.stringify([f.id, f.clips, f.layers]), sound = (f) => JSON.stringify([f.id, f.clips, f.layers, f.sounds])
  const before = view && [pictures(film()), sound(film())]
  view = next
  if (watching && !asset(watching)) { watching = null; player.load(parts(), filmTime) }
  else if (!watching && pictures(film()) !== before?.[0]) player.load(parts(), player.time)
  if (!watching && sound(film()) !== before?.[1]) mixSound()
  // Leave a form alone while it is being filled in.
  if (document.body.dataset.page !== 'designs' || !openDesign || !design(openDesign)) draw()
  if (was === 'running' && view.export.state === 'done') toast('Exported', { button: 'Show in Finder', act: () => act('reveal') })
  if (was === 'running' && view.export.state === 'failed') toast(`Export failed: ${view.export.reason}`, { bad: true })
}

for (const [id, name] of [['to-prev', 'prev'], ['to-next', 'next'], ['play', 'play'], ['split', 'split'], ['delete', 'delete'], ['mute', 'sound'], ['full', 'full'], ['undo', 'undo'], ['redo', 'redo']]) setIcon(id, name)
const toggle = () => player.playing ? player.pause() : player.play()
const mute = () => { player.muted = !player.muted; setIcon('mute', player.muted ? 'silent' : 'sound') }
const split = () => act('split', { time: player.time })
async function full(on = !document.body.classList.contains('full')) { document.body.classList.toggle('full', on); await window.__TAURI__.window.getCurrentWindow().setFullscreen(on); layout() }
$('play').onclick = toggle
$('stage').onclick = () => !player.empty && toggle()
$('stage').ondblclick = () => !player.empty && full()
$('nothing').onclick = (e) => e.stopPropagation()
$('to-prev').onclick = () => jump(-1)
$('to-next').onclick = () => jump(1)
$('split').onclick = split
$('delete').onclick = removeChosen
$('mute').onclick = mute
$('full').onclick = () => full()
$('back').onclick = () => watch(null, undefined, false)
$('add').onclick = addStretch
$('undo').onclick = () => act('undo')
$('redo').onclick = () => act('redo')
$('import').onclick = addFiles
$('find').oninput = (e) => { query = e.target.value; drawAssets() }
$('export').onclick = () => {
  if (view.export.state === 'running') return act('cancel_export')
  const as = (name, args) => ({ name, act: () => act('export', args) })
  menu($('export'), [as('1080p video', {}), as('For YouTube, at its loudness', { loudness: -14 }), as('4K video', { height: 2160 }), as('Small file, 720p', { height: 720, quality: 'small' }),
    ...(film().overlays.some((o) => o.caption) ? ['-', as('Subtitles in their own file', { subtitles: 'file' })] : [])])
}
$('film-name').onclick = () => {
  if (watching && document.body.dataset.page === 'watch') return watch(null, undefined, false)
  const name = h('input', { value: film().name, 'aria-label': 'Film name' })
  name.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { $('menu').hidden = true; if (name.value.trim()) act('rename_film', { name: name.value.trim() }) } }
  menu($('film-name'), [name, '-', ...view.data.films.map((f) => ({ name: f.name, on: f.id === view.data.film, act: () => { player.time = 0; act('open_film', { film: f.id }) } })), '-',
    { name: 'New film', act: () => { player.time = 0; act('new_film', { name: 'Untitled' }) } }, { name: 'Make a copy of this film', act: () => act('duplicate', { id: view.data.film }) }, ...(view.data.films.length > 1 ? [{ name: 'Delete this film', act: () => act('delete_film', { film: view.data.film }) }] : [])])
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => { if (b.dataset.go === 'agents') setNetwork()
  openDesign = openScene = null; arriving = matchMedia('(prefers-reduced-motion: reduce)').matches ? null : 0; go(b.dataset.go); arriving = null }

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('menu').hidden) $('menu').hidden = true; else if (document.body.classList.contains('full')) full(false); else if (chosen) choose(null); return }
  if (e.target.matches('input, textarea, select')) return
  if (e.metaKey && e.key.toLowerCase() === 'z') { e.preventDefault(); act(e.shiftKey ? 'redo' : 'undo'); return }
  if (e.metaKey && e.key === 'o') { e.preventDefault(); addFiles(); return }
  if (e.metaKey || e.ctrlKey || document.body.dataset.page !== 'watch' || player.empty || !$('menu').hidden) return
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
  if (document.body.dataset.page === 'designs') for (const loop of loops) {
    if (!loop.running) continue
    const time = Math.max(0, performance.now() - loop.start) / 1000, rest = loop.d.duration * 0.6
    if (loop.once && time >= rest) loop.running = false
    loop.frame.seek(loop.once ? Math.min(time, rest) : time % (loop.d.duration + 0.6))
  }
  if (!view || document.body.dataset.page !== 'watch' || player.empty) return
  drawOver()
  $('head').style.left = `${(player.time / total()) * width()}px`
  const text = `${clock(player.time, true)}/${clock(total(), true)}`
  if (text !== shown) { shown = text; const [a, b] = text.split('/'); $('clock').replaceChildren(h('b', {}, a), ` / ${b}`) }
})
// The picture's own light, spilling out around it. It comes from stills, because copying a playing video can make the whole window wait for seconds.
const aura = $('aura').getContext('2d', { alpha: false })
let light = null, lightOf = ''
/** A still of about what is showing now. */
function nearby() {
  if (watching) return asset(watching)?.kind === 'video' ? still(watching, 2 * Math.floor(player.time / 2)) : null
  const from = starts(), i = from.findLastIndex((t) => t <= player.time + .001), c = film().clips[i], a = c && asset(c.asset)
  if (!a) return null
  return a.kind === 'image' ? source(a.id) : still(a.id, 2 * Math.floor((c.start + (player.time - from[i]) * (c.speed ?? 1)) / 2))
}
setInterval(() => {
  if (!view || document.hidden || document.body.dataset.page !== 'watch' || document.body.classList.contains('full')) return
  const next = nearby()
  if (next && next !== lightOf) { lightOf = next; const picture = new Image(); picture.onload = () => { light = picture }; picture.src = next }
  if (light) { aura.globalAlpha = .35; aura.drawImage(light, 0, 0, 32, 18) }
}, 120)
// Tell agents what the user is looking at.
const report = () => view && invoke('watching', { now: { showing: document.body.dataset.page === 'watch' ? watching ? { asset: watching, name: asset(watching).name } : 'the film' : document.body.dataset.page, time: +player.time.toFixed(2), playing: player.playing, muted: player.muted, full_screen: document.body.classList.contains('full'), selected: chosen, open: { designs: openDesign, scenes: openScene, agents: skill }[document.body.dataset.page] ?? undefined } })
setInterval(report, 1000)
await listen('report', report)

new ResizeObserver(() => { if (view) { if (document.body.dataset.page === 'watch') { layout(); drawStrip() } for (const l of loops) l.fit() } }).observe(document.body)

await listen('changed', (e) => update(e.payload))
await listen('exporting', (e) => { if (view) { view.export = e.payload; drawExport(e.payload) } })
await listen('did', ({ payload: { who, text, undo } }) => { if (who || text.startsWith('Rendered')) toast(who ? `${who}: ${text}` : text, !undo ? { agent: true } : { agent: true, button: 'Undo', act: () => act('undo') }) })
await listen('rendering', ({ payload: { scene: id, now } }) => {
  if (!view) return
  const before = view.rendering[id]?.state
  view.rendering[id] = now
  if (now.state !== 'running' || before !== 'running') { if (document.body.dataset.page === 'scenes') drawScenes(); return }
  for (const bar of document.querySelectorAll(`[data-scene="${id}"]`)) bar.style.width = `${now.progress * 100}%`
  for (const step of document.querySelectorAll(`[data-step="${id}"]`)) step.textContent = now.step
})
await listen('setup', ({ payload: { machine, engine, now } }) => { if (now?.state === 'running') setups[`${machine}/${engine}`] = now; else delete setups[`${machine}/${engine}`]; if (document.body.dataset.page === 'agents') drawAgents() })
await listen('agents', ({ payload }) => { known = payload; if (document.body.dataset.page === 'agents') drawAgents() })
await listen('network', ({ payload }) => { network = payload; if (document.body.dataset.page === 'agents') drawAgents() })
await listen('show', ({ payload }) => show(payload))
await listen('play', ({ payload: p }) => {
  if (p.muted !== undefined && p.muted !== player.muted) mute()
  // Only a pause, or only the sound: stay where they are.
  if (p.asset === undefined && p.time === undefined && (p.paused || p.muted !== undefined)) { if (p.paused) player.pause(); else if (p.paused === false) player.play(); return }
  watch(p.asset ?? null, p.time ?? undefined, false); if (!p.paused) player.play()
})
await listen('opened', (e) => opened(e.payload, !e.payload.dropped || document.body.dataset.page === 'watch'))
await listen('trouble', (e) => toast(e.payload, { bad: true }))
await listen('tauri://drag-enter', () => document.body.classList.add('dropping'))
for (const name of ['tauri://drag-leave', 'tauri://drag-drop']) await listen(name, () => document.body.classList.remove('dropping'))
update(await invoke('view'))
go('watch')
syncAgents()
setNetwork()

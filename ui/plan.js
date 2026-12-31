// What a film shows at a moment: the same sums as src-tauri/src/media/plan.rs, which exports use.
// A test there runs this file and compares the two.

export const lengthOf = (c) => (c.end - c.start) / (c.speed ?? 1)
export const filmLength = (film) => film.clips.reduce((sum, c) => sum + lengthOf(c), 0)
export const startsOf = (film) => { let t = 0; return film.clips.map((c) => { const at = t; t += lengthOf(c); return at }) }
const hold = (v) => Math.min(1, Math.max(0, v))

function fit(w, h, [left, top, bw, bh], fill, zoom, x, y) {
  const scale = (fill ? Math.max(bw / w, bh / h) : Math.min(bw / w, bh / h)) * zoom
  w *= scale; h *= scale
  const spot = (room, share) => room * (room < 0 ? share : 0.5)
  return [left + spot(bw - w, x), top + spot(bh - h, y), w, h]
}
export function joinOf(film, i) {
  const c = film.clips[i]
  if (!c?.join) return null
  let most = lengthOf(c)
  if (c.join.kind === 'black' && i > 0) most = 2 * Math.min(most, lengthOf(film.clips[i - 1]))
  return { kind: c.join.kind, seconds: Math.min(c.join.seconds, most) }
}
function view(c, share) {
  const [x, y] = c.at ?? [c.focus ?? 0.5, c.focus ?? 0.5], zoom = c.zoom ?? 1
  if (!c.to) return [zoom, x, y]
  const p = hold(share) ** 2 * (3 - 2 * hold(share))
  return [zoom + (c.to.zoom - zoom) * p, x + (c.to.x - x) * p, y + (c.to.y - y) * p]
}
function opacity(film, i, into) {
  const c = film.clips[i], join = joinOf(film, i), next = joinOf(film, i + 1), left = lengthOf(c) - into
  let all = 1
  if (join?.kind === 'dissolve') all = Math.min(all, into / join.seconds)
  if (join?.kind === 'black') all = Math.min(all, into / (i ? join.seconds / 2 : join.seconds))
  if (next?.kind === 'black') all = Math.min(all, left / (next.seconds / 2))
  if (c.fade_out) all = Math.min(all, left / Math.min(c.fade_out, lengthOf(c)))
  return hold(all)
}
export function indexAt(film, time) {
  let from = 0
  for (const [i, c] of film.clips.entries()) {
    if (time < from + lengthOf(c) || i === film.clips.length - 1) return { index: i, from }
    from += lengthOf(c)
  }
  return null
}

/** Everything to draw at a film time, from the bottom up. `asset` finds a file by its id. */
export function shown(film, asset, time, width = film.width, height = film.height) {
  const at = indexAt(film, time), out = [], frame = [0, 0, width, height]
  if (!at) return out
  const { index, from } = at, into = Math.max(0, time - from)
  const clip = (i, into, opacity) => {
    const c = film.clips[i], a = asset(c.asset)
    if (!a) return
    const [zoom, x, y] = view(c, into / lengthOf(c))
    out.push({ of: c.id, asset: c.asset, at: a.kind === 'image' ? 0 : Math.min(c.start + into * (c.speed ?? 1), a.duration), place: fit(Math.max(1, a.width), Math.max(1, a.height), frame, c.fill ?? true, zoom, x, y), within: frame, opacity, backed: true, color: c.color ?? null })
  }
  const join = joinOf(film, index)
  if (join?.kind === 'dissolve' && index > 0 && into < join.seconds) clip(index - 1, lengthOf(film.clips[index - 1]) + into, 1)
  clip(index, into, opacity(film, index, into))
  for (const l of film.layers ?? []) {
    const a = asset(l.asset), into = time - l.at
    if (!a || into < 0 || into >= l.duration) continue
    const within = [(l.x - l.width / 2) * width, (l.y - l.height / 2) * height, l.width * width, l.height * height]
    out.push({ of: l.id, asset: l.asset, at: a.kind === 'image' ? 0 : Math.min(l.start + into, a.duration), place: fit(Math.max(1, a.width), Math.max(1, a.height), within, true, 1, 0.5, 0.5), within, opacity: (l.fade > 0 ? hold(Math.min(into / l.fade, (l.duration - into) / l.fade)) : 1) * l.opacity, backed: false, color: null })
  }
  return out
}

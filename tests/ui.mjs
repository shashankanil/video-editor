// Presses the real buttons in a debug build: node tests/ui.mjs <home>. The app must be running with WORKPRINT_HOME=<home>.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from './mcp.mjs'

const home = process.argv[2]
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
export async function page(code) {
  rmSync(`${home}/result.json`, { force: true })
  writeFileSync(`${home}/eval.part`, code)
  renameSync(`${home}/eval.part`, `${home}/eval.js`)
  for (let i = 0; i < 200; i++) {
    await wait(50)
    if (existsSync(`${home}/result.json`)) {
      const text = readFileSync(`${home}/result.json`, 'utf8')
      if (!text) continue
      const { value, error } = JSON.parse(text)
      if (error) throw new Error(error)
      return value
    }
  }
  throw new Error('the window did not answer')
}
const agent = await connect(home, 'claude-code')
const film = async () => (await agent.tool('get_state')).film
const key = (k, more = '') => page(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true ${more} })); await new Promise((r) => setTimeout(r, 400))`)
const drag = (selector, dx) => page(`const e = document.querySelector(${JSON.stringify(selector)}), r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
  const fire = (t, type, x) => t.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0 }))
  fire(e, 'pointerdown', x); fire(window, 'pointermove', x + ${dx} / 2); fire(window, 'pointermove', x + ${dx}); fire(window, 'pointerup', x + ${dx}); await new Promise((r) => setTimeout(r, 400))`)
const test = async (name, work) => { await work(); console.log('ok  ', name) }

await test('the film plays through a cut without stopping', async () => {
  const { clips } = await film()
  await agent.tool('play', { time: clips[0].film_time[1] - 2.2 })
  await wait(1500) // macOS holds a video for a moment after a jump there, which is not part of the cut.
  // Sample every frame, and find the longest time the playhead stood still.
  const seen = await page(`const v = () => document.querySelector('#clock b').textContent, out = []
    const start = performance.now()
    while (performance.now() - start < 3000) { out.push([performance.now() - start, v(), [...document.querySelectorAll('#pictures .slot')].findIndex((x) => x.style.visibility !== 'hidden' && x.style.opacity !== '0')]); await new Promise((r) => setTimeout(r, 16)) }
    return out`)
  const time = (t) => +t.split(':')[1]
  assert(time(seen.at(-1)[1]) - time(seen[0][1]) > 2.4, `only went from ${seen[0][1]} to ${seen.at(-1)[1]}`)
  assert.notEqual(seen[0][2], seen.at(-1)[2], 'the second player took over')
  let still = 0, since = seen[0]
  for (const s of seen) { if (s[1] !== since[1]) since = s; still = Math.max(still, s[0] - since[0]) }
  console.log(`      longest hold ${Math.round(still)} ms (the clock itself changes every 100 ms)`)
  assert(still < 300)
})
await test('Space pauses and plays', async () => {
  const label = () => page(`return document.getElementById('play').getAttribute('aria-label')`)
  const before = await label(); await key(' '); assert.notEqual(await label(), before)
  if (await label() === 'Pause') await key(' ')
})
await test('S splits at the playhead, and undo and redo work', async () => {
  const before = (await film()).clips.length
  await agent.tool('play', { time: 2, paused: true }); await wait(300)
  await key('s'); assert.equal((await film()).clips.length, before + 1)
  await key('z', ', metaKey: true'); assert.equal((await film()).clips.length, before)
  await key('z', ', metaKey: true, shiftKey: true'); assert.equal((await film()).clips.length, before + 1)
  await key('z', ', metaKey: true')
})
await test('dragging an edge trims, and dragging a clip moves it', async () => {
  const before = await film()
  await page(`const c = document.querySelectorAll('.clip')[1], r = c.getBoundingClientRect(); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 20, clientY: r.top + 9, bubbles: true, cancelable: true, button: 0 })); dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + 20 }))`)
  await drag('.clip.on .edge.r', -40)
  const trimmed = await film()
  assert(trimmed.length < before.length - 0.3, `${before.length} -> ${trimmed.length}`)
  await drag('.clip.on', 5000)
  assert.equal((await film()).clips.at(-1).id, before.clips[1].id)
  await key('Backspace'); assert.equal((await film()).clips.length, before.clips.length - 1)
  for (let i = 0; i < 3; i++) await agent.tool('undo')
  assert.deepEqual((await film()).clips, before.clips)
})
await test('a source can be marked and added', async () => {
  const before = await film()
  const [first] = await agent.tool('list_assets', { kind: 'video' })
  await agent.tool('play', { asset: first.id, time: 1, paused: true }); await wait(500)
  await key('i')
  await agent.tool('play', { asset: first.id, time: 3, paused: true }); await wait(500)
  await page(`document.getElementById('add').click(); await new Promise((r) => setTimeout(r, 400))`)
  const after = await film()
  assert.equal(after.clips.length, before.clips.length + 1)
  await agent.tool('undo')
  await page(`document.getElementById('back').click()`)
})
await test('designs over the film show the right text at the right time', async () => {
  const { designs } = await film()
  for (const d of designs) {
    await agent.tool('play', { time: d.at + d.duration / 2, paused: true }); await wait(500)
    const text = await page(`return [...document.querySelectorAll('#over iframe')].filter((f) => f.style.visibility === 'visible').map((f) => f.contentDocument.body.textContent).join(' ')`)
    for (const value of Object.values(d.values).filter((v) => !v.startsWith('#'))) assert(text.includes(value), `${value} not in ${text}`)
  }
})
await test('scripts and outside pictures in a design do nothing', async () => {
  const html = `<script>parent.hacked = 1</script><img src="https://example.com/x.png" onerror="parent.hacked = 2"><p>{{text}}</p>`
  await agent.tool('save_design', { name: 'Hostile', html, fields: [{ key: 'text', label: 'Text', kind: 'text', default: '<img src=x onerror="parent.hacked = 3">' }] })
  const made = (await agent.tool('list_designs')).at(-1)
  const { designs } = await agent.tool('add_design', { design: made.id, at: 0 }).then((r) => r.film)
  await agent.tool('play', { time: 1, paused: true }); await wait(700)
  assert.equal(await page(`return window.hacked ?? null`), null)
  assert.equal((await agent.tool('look', { times: [1] })).length, 1)
  await agent.tool('remove', { ids: [designs.at(-1).id] })
  await agent.tool('delete_design', { design: made.id })
})
await test('a clip gets a slow push in from its settings, changes speed, and gets a sound under it', async () => {
  const before = await film()
  await page(`const c = document.querySelector('.clip'), r = c.getBoundingClientRect(), at = { clientX: r.left + 30, clientY: r.top + 9, bubbles: true, cancelable: true, button: 0 }; c.dispatchEvent(new PointerEvent('pointerdown', at)); dispatchEvent(new PointerEvent('pointerup', at)); await new Promise((r) => setTimeout(r, 300))`)
  await page(`[...document.querySelectorAll('button, [role=radio], label')].find((b) => b.textContent.trim() === 'Slow push in').click(); await new Promise((r) => setTimeout(r, 400))`)
  assert((await film()).clips[0].to.zoom > 1)
  await agent.tool('update_clip', { clip: before.clips[0].id, speed: 2, join: { kind: 'black', seconds: 0.5 } })
  const [music] = await agent.tool('list_assets', { kind: 'audio' })
  await agent.tool('add_sound', { asset: music.id, volume: 0.4, duck: 0.3 }); await wait(500)
  const after = await film()
  assert(Math.abs(after.length - before.length + before.clips[0].film_time[1] / 2) < 0.02)
  await agent.tool('play', { time: 0 }); await wait(2500)
  const seen = await page(`return [document.querySelector('#sounds').children.length, document.querySelector('#clock b').textContent]`)
  assert(seen[0] > 0 && +seen[1].split(':')[1] > 1.4, seen.join())
  // A muted sound track still holds up the picture on some sound devices, so it must be off while the mix plays, and only then.
  const own = `return [...document.querySelectorAll('.slot video')].flatMap((v) => [...v.audioTracks].map((t) => t.enabled))`
  const mixed = await page(own)
  assert(!mixed.includes(true), `mixed: ${mixed}`)
  await agent.tool('undo', { steps: 3 }); assert.deepEqual((await film()).clips, before.clips)
  await wait(500)
  const alone = await page(own)
  assert(!alone.includes(false), `alone: ${alone}`)
  console.log(`      ${mixed.length} sound tracks off with the mix, ${alone.length} on without`)
})
await test('sounds that overlap get a row each, and an agent can point at one', async () => {
  const [music] = await agent.tool('list_assets', { kind: 'audio' })
  const ids = []
  for (const at of [0, 1]) ids.push((await agent.tool('add_sound', { asset: music.id, at })).id)
  await wait(400)
  const tops = await page(`return [...document.querySelectorAll('#sounds .placed')].map((e) => e.getBoundingClientRect().top)`)
  assert.equal(new Set(tops).size, tops.length)
  await agent.tool('show', { item: ids[1] }); await wait(1300)
  assert.equal((await agent.tool('get_state')).watching.selected, ids[1])
  assert.equal(await page(`return document.querySelectorAll('#sounds .placed.on').length`), 1)
  await agent.tool('undo', { steps: 2 }); await key('Escape')
})
const go = (name) => page(`document.querySelector('[data-go=${name}]').click(); await new Promise((r) => setTimeout(r, 900))`)
/** Waits in the window until some code gives an answer. */
const until = (code, seconds = 9) => page(`for (let i = 0; i < ${seconds * 10}; i++) { const x = (() => { ${code} })(); if (x) return x; await new Promise((r) => setTimeout(r, 100)) } return null`)
const change = (label, value) => page(`const l = [...document.querySelectorAll('#scene-detail label')].find((l) => l.textContent.startsWith(${JSON.stringify(label)})), i = l.querySelector('input, select')
  i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 600))`)
const press = (text) => page(`[...document.querySelectorAll('#scene-detail button')].find((b) => b.textContent === ${JSON.stringify(text)}).click(); await new Promise((r) => setTimeout(r, 600))`)

await test('a starter opens, its knobs turn, and it renders into the film', async () => {
  const before = await film()
  const had = new Set((await agent.tool('list_scenes')).scenes.map((s) => s.id))
  await go('scenes')
  await page(`[...document.querySelectorAll('#scene-grid .card')].find((c) => c.querySelector('img')?.src.includes('/starters/liquid')).querySelector('button').click()`)
  assert(await until(`return document.querySelector('#scene-detail .live iframe') && !document.querySelector('#scene-detail .wait') && 'drawn'`), 'the scene plays in the window')
  const mine = async () => (await agent.tool('list_scenes')).scenes.find((s) => !had.has(s.id))
  const { id } = await mine()
  // Redrawing the page around it must not disturb the picture.
  await agent.tool('rename_film', { name: 'Redraw' }); await agent.tool('undo'); await wait(500)
  assert.equal(await page(`return document.querySelector('#scene-detail .wrong')?.textContent ?? null`), null)
  await change('Speed', '1.5'); await change('Seconds', '1')
  const turned = await mine()
  assert.deepEqual([turned.values.speed, turned.duration], ['1.5', 1])
  await press('Render')
  const done = await agent.tool('scene_status', { scene: id })
  assert.equal(done.state, 'done')
  assert(await until(`return [...document.querySelectorAll('#scene-detail button')].some((b) => b.textContent === 'Add to film')`))
  await press('Add to film')
  assert.equal((await film()).clips.at(-1).asset, done.asset)
  await agent.tool('undo')
  assert.deepEqual((await film()).clips, before.clips)
  await press('Delete scene')
  assert.equal(await mine(), undefined)
  await agent.tool('remove_asset', { asset: done.asset })
})
await test('an agent can be switched off and on again', async () => {
  await go('agents')
  const box = `[...document.querySelectorAll('#agents [role=switch]')].find((b) => b.getAttribute('aria-label').endsWith('Codex'))`
  const flip = () => page(`${box}.click(); await new Promise((r) => setTimeout(r, 900)); return ${box}.checked`)
  const listed = () => /\[mcp_servers\.workprint\]/.test(readFileSync(`${home}/user/.codex/config.toml`, 'utf8'))
  assert(listed()); assert.equal(await flip(), false); assert(!listed())
  assert.equal(await flip(), true); assert(listed())
})
for (const [name, check] of [['assets', '.card img'], ['designs', '#design-grid iframe'], ['scenes', '#scene-grid .card img'], ['agents', '.skill']]) {
  await test(`the ${name} page fills in`, async () => {
    await go(name)
    assert(await page(`return document.querySelectorAll('${check}').length`) > 0)
    if (process.argv[3]) { const { execSync } = await import('node:child_process'); execSync(`screencapture -x -o -l ${process.argv[3]} ${home}/${name}.png`) }
  })
}
await go('watch')
process.exit(0)

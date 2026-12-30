// Draws and renders a scene in each engine that is ready: node tests/scenes.mjs <home> [folder for pictures] [engines]
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { connect } from './mcp.mjs'

const [home, out = `${home}/pictures`, only] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const agent = await connect(home, 'claude-code')
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const video = (await agent.tool('list_assets', { kind: 'video' })).find((a) => !a.note.startsWith('Rendered'))
const example = async (guide, language, n = 0) => [...(await agent.tool('get_skill', { skill: guide })).matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)```', 'g'))][n][1]
// The examples in the guides are what agents copy, so those are what is tested.
const scenes = {
  three: { code: await example('scenes', 'js'), files: { beach: video.id } },
  shader: { code: await example('scenes', 'glsl') },
  blender: { code: (await example('blender', 'python')), files: { beach: video.id } },
  cuda: { code: await example('cuda', 'python') },
  'cuda-kernel': { engine: 'cuda', code: await example('cuda', 'python', 1) },
  'cuda-footage': { engine: 'cuda', code: 'clip = wp.footage("beach")\ndef frame(t, w, h):\n    return 255 - clip(t)', files: { beach: video.id } },
}
const { here } = await agent.tool('list_environments')
const ready = here.engines.filter((e) => e.ready).map((e) => e.engine)
for (const [name, { engine = name, ...rest }] of Object.entries(scenes)) {
  if (only ? !only.split(',').includes(name) : !ready.includes(engine)) { console.log('skip', name); continue }
  const { id } = await agent.tool('save_scene', { name, engine, duration: 2, ...rest })
  let start = Date.now()
  const pictures = await agent.tool('preview_scene', { scene: id })
  pictures.forEach((p, i) => writeFileSync(`${out}/${name}-${i}.jpg`, p))
  assert(pictures.length === 3 && !pictures[0].equals(pictures[2]), 'the picture changes over time')
  const preview = Date.now() - start
  start = Date.now()
  await agent.tool('render_scene', { scene: id })
  let now
  do { await wait(300); now = await agent.tool('scene_status', { scene: id }) } while (now.state === 'running')
  assert.equal(now.state, 'done', now.reason)
  const made = (await agent.tool('list_assets')).find((a) => a.id === now.asset)
  assert.deepEqual([made.width, made.height, Math.round(made.duration * 10)], [1920, 1080, 20])
  console.log(`ok   ${name}: preview ${(preview / 1000).toFixed(1)} s, 2 s of video in ${((Date.now() - start) / 1000).toFixed(1)} s`)
}
// A mistake has to come back as something an agent can act on.
const broken = { three: ['export default () => {\n  nothing.here()\n}', /nothing.*line 2/s], shader: ['void mainImage(out vec4 c, in vec2 p) {\n  c = vec4(oops);\n}', /oops/], blender: ['import wp\nwp.plane("missing")', /line 2[\s\S]*no file named/], cuda: ['def frame(t, w, h):\n    return nope', /line 2[\s\S]*nope/] }
for (const [engine, [code, want]] of Object.entries(broken)) {
  if (!ready.includes(engine) || (only && !only.split(',').includes(engine))) continue
  const { id } = await agent.tool('save_scene', { name: 'broken', engine, code, duration: 1 })
  await assert.rejects(agent.tool('preview_scene', { scene: id }), want)
  await agent.tool('delete_scene', { scene: id })
  console.log(`ok   ${engine} explains a mistake`)
}
// A scene can't get at the app, the network or a page's own storage.
if (!only || only.includes('three')) {
  const probe = `export default async ({ label, scene }) => {
    const found = []
    const test = async (name, work) => { try { if (await work()) found.push(name) } catch {} }
    await test('network', async () => (await fetch('https://example.com')).status)
    await test('image', () => new Promise((y, n) => { const i = new Image(); i.onload = () => y(1); i.onerror = n; i.src = 'https://example.com/x.png' }))
    await test('local', async () => (await fetch('http://127.0.0.1:47800/health', { mode: 'no-cors' })) && 1)
    await test('parent', () => parent.document.title || 1)
    await test('tauri', () => window.__TAURI_INTERNALS__ || window.__TAURI__)
    await test('storage', () => { localStorage.x = 1; return 1 })
    await test('ipc', async () => { const h = window.webkit?.messageHandlers?.ipc; if (!h) return 0; h.postMessage(JSON.stringify({ cmd: 'run', callback: 1, error: 2, payload: { name: 'rename_film', args: { name: 'HACKED' } }, options: {} })); await new Promise((r) => setTimeout(r, 300)); return 0 })
    throw new Error('found: ' + found.join())
  }`
  const { id } = await agent.tool('save_scene', { name: 'probe', engine: 'three', code: probe, duration: 1 })
  await assert.rejects(agent.tool('preview_scene', { scene: id }), /found: ( \(line \d+\))?$/)
  assert.notEqual((await agent.tool('get_state')).film.name, 'HACKED')
  await agent.tool('delete_scene', { scene: id })
  console.log('ok   a scene reaches nothing outside itself')
  const { id: stuck } = await agent.tool('save_scene', { name: 'stuck', engine: 'three', code: 'export default () => () => { for (;;) {} }', duration: 1 })
  await assert.rejects(agent.tool('preview_scene', { scene: stuck }), /no answer/)
  await agent.tool('delete_scene', { scene: stuck })
  console.log('ok   an endless loop is stopped')
}
process.exit(0)

// Draws every starter that can be drawn here, and saves its picture: node tests/starters.mjs <home> <folder> [ids]
import { mkdirSync, writeFileSync } from 'node:fs'
import { connect } from './mcp.mjs'

const [home, out, only] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const agent = await connect(home, 'claude-code')
const { here } = await agent.tool('list_environments')
const { starters } = await agent.tool('list_scenes')
let bad = 0
for (const s of starters) {
  if (only ? !only.split(',').includes(s.id) : !here.engines.find((e) => e.engine === s.engine).ready) continue
  const { id } = await agent.tool('start_scene', { starter: s.id })
  const start = Date.now()
  try {
    const pictures = await agent.tool('preview_scene', { scene: id, times: [0.2, 0.5, 0.95].map((n) => n * s.duration) })
    pictures.forEach((p, i) => writeFileSync(`${out}/${s.id}-${i}.jpg`, p))
    console.log('ok  ', s.id, `${((Date.now() - start) / 1000).toFixed(1)} s`)
  } catch (error) { bad++; console.log('FAIL', s.id, error.message.slice(0, 900)) }
  await agent.tool('delete_scene', { scene: id })
}
process.exit(bad ? 1 : 0)

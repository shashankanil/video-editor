// A small MCP client for trying a running Workprint: node tests/mcp.mjs <home> <tool> '<json>'
import { readFileSync, writeFileSync } from 'node:fs'

export async function connect(home, name = 'test-agent') {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${readFileSync(`${home}/token`, 'utf8')}` }
  let id = 0
  const send = async (method, params, note) => {
    const response = await fetch('http://127.0.0.1:47800/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(note ? {} : { id: ++id }) }) })
    const session = response.headers.get('mcp-session-id')
    if (session) headers['mcp-session-id'] = session
    const text = await response.text()
    if (!response.ok) throw new Error(`${response.status} ${text}`)
    if (note) return
    const data = text.startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data: {')).at(-1).slice(6)
    const { result, error } = JSON.parse(data)
    if (error) throw new Error(error.message)
    return result
  }
  const info = await send('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name, version: '1' } })
  headers['mcp-protocol-version'] = info.protocolVersion
  await send('notifications/initialized', {}, true)
  const tool = async (name, args = {}) => {
    const { content, isError } = await send('tools/call', { name, arguments: args })
    if (isError) throw new Error(content[0].text)
    if (content.some((c) => c.type === 'image')) return content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.data, 'base64'))
    try { return JSON.parse(content[0].text) } catch { return content[0].text }
  }
  return { info, send, tool }
}

if (process.argv[1].endsWith('mcp.mjs')) {
  const [home, name, args = '{}'] = process.argv.slice(2)
  const result = await (await connect(home)).tool(name, JSON.parse(args))
  if (Array.isArray(result) && Buffer.isBuffer(result[0])) result.forEach((b, i) => writeFileSync(`${home}/look-${i}.jpg`, b))
  else console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 1))
}

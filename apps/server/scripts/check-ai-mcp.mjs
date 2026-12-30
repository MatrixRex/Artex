// A stand-in MCP server for check:ai: over stdio, or (imported) answering one JSON-RPC message at a time.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tool = (name, description, properties) => ({ name, description, inputSchema: { type: 'object', properties } })
export const TOOLS = [
  tool('draw_image', 'Draws a picture from a prompt', { prompt: { type: 'string' } }),
  tool('chat', 'Answers a chat prompt', { prompt: { type: 'string' }, images: { type: 'array' } }),
  tool('make_3d', 'Makes a 3d mesh (glb)', { prompt: { type: 'string' }, output_dir: { type: 'string' } }),
  tool('make_3d_outside', 'Writes its file where it should not', { prompt: { type: 'string' }, output_dir: { type: 'string' } }),
  tool('lookup', 'Looks something up', { prompt: { type: 'string' } }),
]

const text = (t) => ({ content: [{ type: 'text', text: t }] })

/** @returns the reply, or null when there is none (a notification, or a call that hangs). */
export function handle(m, log, picture) {
  if (m.id === undefined) return null
  const reply = (result) => ({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') return reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  if (m.method === 'tools/list') return reply({ tools: TOOLS })
  if (m.method !== 'tools/call') return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
  const { name, arguments: args } = m.params
  log({ call: name, args })
  if (String(args.prompt).includes('HANG')) return null
  if (name === 'draw_image') return reply({ content: [{ type: 'image', data: picture(), mimeType: 'image/png' }] })
  if (name === 'chat') return reply(text('{"ok": true, "colour": "red"}'))
  if (name === 'lookup') return reply(text(`found: ${args.prompt}`))
  const dir = name === 'make_3d' ? args.output_dir : path.dirname(args.output_dir)
  fs.writeFileSync(path.join(dir, 'model.glb'), Buffer.from('glTF fake model'))
  return reply(text(name === 'make_3d' ? 'model.glb' : '../model.glb'))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [logFile, pictureFile] = process.argv.slice(2)
  const log = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\n')
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  log({ started: [process.pid, child.pid], token: process.env.FAKE_TOKEN, ambient: process.env.FAKE_AMBIENT_API_KEY ?? null, flag: process.argv[4] ?? null })
  let buffer = ''
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    for (let at; (at = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(at + 1)) {
      const out = handle(JSON.parse(buffer.slice(0, at)), log, () => fs.readFileSync(pictureFile).toString('base64'))
      if (out) process.stdout.write(JSON.stringify(out) + '\n')
    }
  })
  process.stdin.on('end', () => process.exit(0))
}

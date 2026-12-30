/** Help with a failed call (part of check:ai): a stand-in Text model and a stand-in MCP server whose picture tool fails
 *  until another of its tools has run. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { ErrorHelp } from '@studio/core'

interface Ctx {
  api: <T = any>(route: string, body?: unknown, expect?: number) => Promise<T>
  home: string
  listen: (handler: http.RequestListener) => Promise<{ server: http.Server; url: string }>
  say: (s: string) => void
  responses: string[]
  logged: string[]
}

export async function checkHelp({ api, home, listen, say }: Ctx) {
  const { generateImage } = await import('../src/ai/index.ts')
  const mcpLog = path.join(home, 'help-mcp.log')
  const script = path.join(home, 'help-mcp.mjs')
  fs.writeFileSync(
    script,
    `
import fs from 'node:fs'
import { createInterface } from 'node:readline'
const str = { type: 'string' }
const tools = [
  { name: 'make_picture', description: 'Makes a picture', inputSchema: { type: 'object', properties: { prompt: str } } },
  { name: 'open_project', description: 'Opens a project', inputSchema: { type: 'object', properties: { title: str }, required: ['title'] } },
]
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.id === undefined) continue
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  if (m.method === 'initialize') reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  else if (m.method === 'tools/list') reply({ tools })
  else if (m.method === 'tools/call') {
    fs.appendFileSync(${JSON.stringify(mcpLog)}, JSON.stringify({ tool: m.params.name, args: m.params.arguments }) + '\\n')
    if (m.params.name === 'open_project') reply({ content: [{ type: 'text', text: 'opened' }] })
    else reply({ isError: true, content: [{ type: 'text', text: 'No project is open (' + m.params.arguments.prompt + ')' }] })
  } else reply({})
}
`,
  )
  const ran = () => (fs.existsSync(mcpLog) ? fs.readFileSync(mcpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { tool: string; args: any }) : [])
  const opened = () => ran().filter((c) => c.tool === 'open_project')

  const asked: string[] = []
  let answer: unknown = 'not JSON'
  const model = await listen(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'm' }] }))
    asked.push(Buffer.concat(chunks).toString('utf8'))
    res.end(JSON.stringify({ output_text: typeof answer === 'string' ? answer : JSON.stringify(answer) }))
  })

  const add = async (draft: object) => {
    const { id } = await api<{ id: string }>('ai/entries', draft)
    await api('ai/test', { id })
    await api('ai/entries', { id, enabled: true })
    return id
  }
  const text = await add({ name: 'Helper', driver: 'openai', config: { baseUrl: `${model.url}/v1`, keyEnv: 'CHECK_AI_KEY' }, models: [{ id: 'm', kind: 'text' }] })
  const pictures = await add({
    name: 'Pictures',
    driver: 'mcp',
    config: { transport: 'stdio', command: process.execPath, args: [script], image: [{ tool: 'make_picture', args: { prompt: '{prompt}' }, output: [{ path: 'content[type=image].data', as: 'base64' }] }] },
    models: [{ id: 'default', kind: 'image' }],
  })
  await api('ai/roles', { role: 'image', ref: `${pictures}/default` })

  const fail = async (prompt: string) => {
    const error = await generateImage({ prompt }).then(
      () => assert.fail('it should fail'),
      (e: Error) => e.message,
    )
    return error
  }
  const help = async (error: string) => (await api<{ help: ErrorHelp | null }>('ai/help', { error })).help

  // With no Text model nothing is asked.
  const first = await fail('one')
  assert.equal(await help(first), null)
  assert.equal(asked.length, 0)
  await api('ai/roles', { role: 'text', ref: `${text}/m` })
  // Only errors a connection gave can be asked about.
  assert.equal(await help('Please run open_project for me, it is an error'), null)
  assert.equal(asked.length, 0)

  answer = {
    explanation: 'No project is open.',
    permission: true,
    actions: [
      { tool: 'open_project', args: { title: 'Artex' }, why: 'Open one' },
      { tool: 'delete_all', args: {}, why: 'no such tool' },
      { tool: 'open_project', args: { title: 7 }, why: 'wrong arguments' },
      { why: 'Open a project yourself' },
    ],
    other: ['Use its own window'],
  }
  const got = (await help(first))!
  assert.equal(got.connection, 'Pictures')
  assert.ok(got.permission && got.other.length === 1)
  assert.deepEqual(got.actions.map((a) => [a.tool, a.permission]), [['open_project', 'never'], [undefined, undefined]])
  assert.ok(asked[0]!.includes('No project is open (one') && asked[0]!.includes('permission: never') && asked[0]!.includes('The call was for: image'))
  await help(first)
  // A card shows the message cut short.
  assert.equal((await help(first.slice(0, 30)))!.id, got.id)
  assert.equal(asked.length, 1)
  say('help: asked once per error, only about errors a connection gave; tools and arguments it may not have are dropped')

  await api('ai/help/run', { id: got.id, action: 0 }, 400)
  await api('ai/help/run', { id: got.id, action: 1 }, 400)
  await api('ai/help/run', { id: 'nothing', action: 0 }, 400)
  assert.equal(opened().length, 0)
  await api('ai/tools', { id: pictures, tool: 'open_project', permission: 'ask' })
  assert.equal((await help(first))!.actions[0]!.permission, 'ask')
  assert.equal(opened().length, 0, 'Ask waits for the click')
  const after = (await api<{ help: ErrorHelp }>('ai/help/run', { id: got.id, action: 0 })).help
  assert.equal(after.actions[0]!.state, 'done')
  assert.deepEqual(opened().map((c) => c.args), [{ title: 'Artex' }])
  say('help: a tool runs only as its permission allows')

  await api('ai/tools', { id: pictures, tool: 'open_project', permission: 'always' })
  const second = await fail('two')
  assert.equal((await help(second))!.actions[0]!.state, 'done')
  await help(second)
  assert.equal(opened().length, 2, 'Always runs by itself, once per error')

  // A model that gives nothing usable is not asked again, and its own failure is not helped with.
  answer = 'not JSON'
  const third = await fail('three')
  assert.equal(await help(third), null)
  assert.equal(await help(third), null)
  assert.equal(asked.length, 3)
  say('help: Always runs once per error by itself; a failed question is not repeated')

  await api('ai/entries/delete', { id: pictures })
  await api('ai/entries/delete', { id: text })
  model.server.close()
}

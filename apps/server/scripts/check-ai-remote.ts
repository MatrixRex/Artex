/** check:ai for `http` and `mcp` connections and the chat agent's tools, against stub servers and a fake MCP server. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AiState, ChatToolCall } from '@studio/core'
import { handle, TOOLS } from './check-ai-mcp.mjs'

interface Shared {
  api: <T = any>(route: string, body?: unknown, expect?: number) => Promise<T>
  app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }
  port: number
  home: string
  pid: string
  project: import('../src/project.ts').Project
  queue: typeof import('../src/queue.ts').queue
  lib: typeof import('../src/library.ts').lib
  until: (what: string, test: () => boolean, ms?: number) => Promise<void>
  say: (s: string) => void
  listen: (h: http.RequestListener) => Promise<{ server: http.Server; url: string }>
  png: (w: number, h: number) => Promise<Buffer>
  keychain: boolean
  key: string
  responses: string[]
  logged: string[]
}

const here = path.dirname(fileURLToPath(import.meta.url))
const bodyOf = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const lastJob = (s: Shared) => s.lib.prepare('SELECT status, error FROM jobs ORDER BY id DESC LIMIT 1').get() as { status: string; error: string }

export async function checkHttp(s: Shared) {
  const { api, say, pid, project } = s
  const stub = { submitted: 0, polls: 0, hold: false, result: '', bodies: [] as { path: string; body: any; auth: string; headers: http.IncomingHttpHeaders }[] }
  const strangers: string[] = []
  const stranger = await s.listen((req, res) => {
    strangers.push(req.url ?? '')
    res.end('glTF stolen')
  })
  const server = await s.listen(async (req, res) => {
    const raw = await bodyOf(req)
    const url = req.url ?? ''
    stub.bodies.push({ path: url, body: raw ? JSON.parse(raw) : null, auth: String(req.headers.authorization ?? ''), headers: req.headers })
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (url.endsWith('/files/model.glb')) return void res.end('glTF model from the stub')
    if (url.endsWith('/balance')) return send({ balance: 1 })
    if (req.method === 'POST' && url.includes('-to-3d')) return send({ id: `job-${++stub.submitted}`, result: undefined }, 202)
    if (url.includes('/tasks/')) {
      stub.polls++
      if (stub.hold) return send({ status: 'IN_PROGRESS', progress: 40 })
      return send({ status: 'SUCCEEDED', progress: 100, output: { model_urls: { glb: stub.result } } })
    }
    if (url.endsWith('/messages')) return send({ content: [{ type: 'thinking' }, { type: 'text', text: '{"ok": true, "colour": "red"}' }], usage: { input_tokens: 4, output_tokens: 3 } })
    if (url.endsWith('/interactions')) {
      const picture = JSON.parse(raw).response_format?.type === 'image'
      const content = picture ? [{ type: 'image', data: (await s.png(1536, 1024)).toString('base64') }] : [{ type: 'text', text: '{"ok": true, "colour": "red"}' }]
      return send({ steps: [{ type: 'user_input', content: [{ type: 'text', text: 'the prompt' }] }, { type: 'model_output', content }] })
    }
    if (url.includes('/models')) return send({ data: [{ id: 'claude-x' }], models: [{ name: 'models/gemini-x' }] })
    send({ error: 'no route' }, 404)
  })
  stub.result = `${server.url}/files/model.glb`

  const { AI_PRESETS } = await import('../src/ai/presets.ts')
  const { askText, generateImage } = await import('../src/ai/index.ts')
  /** A preset exactly as shipped, pointed at the stub. */
  async function preset(id: string) {
    const p = AI_PRESETS.find((x) => x.id === id)!
    const made = await api<{ id: string }>('ai/entries', { preset: id })
    await api('ai/entries', { id: made.id, enabled: true, config: { ...p.config, baseUrl: server.url, keyEnv: 'CHECK_AI_KEY' } })
    // The plain test calls no model and makes nothing.
    const posted = () => stub.bodies.filter((b) => b.body).length
    const asked = posted()
    const free = await api<{ result: { ok: boolean; detail: string } }>('ai/test', { id: made.id })
    assert.ok(free.result.ok && posted() === asked, `${id}: ${free.result.detail}`)
    const tested = await api<{ result: { ok: boolean; detail: string; kinds: string[] } }>('ai/test', { id: made.id, spend: true })
    assert.ok(tested.result.ok, `${id}: ${tested.result.detail}`)
    return { id: made.id, ...tested.result }
  }

  const anthropic = await preset('anthropic')
  let sent = stub.bodies.filter((b) => b.path.endsWith('/messages')).at(-1)!
  assert.equal(sent.headers['x-api-key'], s.key)
  assert.equal(sent.auth, '')
  assert.deepEqual(sent.body.messages[0].content.map((c: { type: string }) => c.type), ['image', 'text'])
  assert.ok(!('output_config' in sent.body), 'an empty effort and no schema leave it out')
  await api('ai/roles', { role: 'text', ref: `${anthropic.id}/claude-opus-5-6` })
  assert.equal((await askText('hi', [], { effort: 'low' })).usage?.input_tokens, 4)
  assert.deepEqual(stub.bodies.at(-1)!.body.output_config, { effort: 'low' })

  const gemini = await preset('gemini')
  assert.deepEqual(gemini.kinds, ['text', 'image'])
  await api('ai/roles', { role: 'image', ref: `${gemini.id}/gemini-nano-banana-3` })
  await generateImage({ prompt: 'a thing', size: '1536x1024' })
  sent = stub.bodies.at(-1)!
  assert.equal(sent.body.response_format.aspect_ratio, '3:2')
  assert.equal(sent.headers['x-goog-api-key'], s.key)
  say('API presets (Anthropic, Gemini) fill their templates and find the answer')

  const meshy = await preset('meshy')
  assert.equal(meshy.id, 'meshy')
  assert.deepEqual([meshy.kinds, stub.submitted], [['model3d'], 0], 'the test makes no model')
  await api('ai/roles', { role: 'model3d', ref: 'meshy/latest' })

  const make = async (body: unknown) => {
    await api(`p/${pid}/model3d`, body)
    await s.until('the 3D job', () => s.queue.idle(), 60_000)
  }
  await make({ text: 'a crate' })
  assert.deepEqual([lastJob(s).status, lastJob(s).error], ['done', ''])
  assert.ok(stub.submitted === 1 && stub.polls >= 1)
  assert.equal(stub.bodies.find((b) => b.path.endsWith('/text-to-3d'))!.body.prompt, 'a crate')
  const card = (await api<{ ids: string[] }>(`p/${pid}/generate`, { prompt: 'unused', name: 'For 3D', count: 1, aspect: '1:1', quality: 'low', transparent: false, styles: [], refs: [], mode: 'plain' })).ids[0]!
  await s.until('the picture', () => s.queue.idle(), 60_000)
  project.updateStack(card, { data: { props: { polycount: 5000 } } })
  await make({ stacks: [card] })
  assert.equal(lastJob(s).status, 'done', lastJob(s).error)
  sent = stub.bodies.find((b) => b.path.endsWith('/image-to-3d'))!
  assert.ok(sent.body.image_url.startsWith('data:image/png;base64,'))
  assert.deepEqual([sent.body.target_polycount, sent.body.should_remesh, sent.body.should_texture], [5000, true, false])
  say('3D job: submitted, polled, downloaded from its own server, landed')

  // Addresses a result may not come from.
  for (const bad of [`${stranger.url}/x.glb`, 'https://10.1.2.3/x.glb', 'https://localhost:4443/x.glb', 'https://[::ffff:127.0.0.1]/x.glb', 'file:///etc/passwd']) {
    stub.result = bad
    await make({ text: 'refused' })
    assert.equal(lastJob(s).status, 'failed', bad)
    assert.match(lastJob(s).error, /refused|private address|not https/i, `${bad}: ${lastJob(s).error}`)
  }
  assert.equal(strangers.length, 0)
  stub.result = `${server.url}/files/model.glb`
  say('a result on a private or plain-http address elsewhere is refused')

  // Artex closed mid-job: another process queues it, is killed while polling, and this one takes it up.
  const before = stub.submitted
  stub.hold = true
  stub.polls = 0
  const child = spawn(process.execPath, [...process.execArgv, path.join(here, 'check-ai-restart.ts'), pid], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] })
  let said = ''
  child.stderr.on('data', (c) => (said += c))
  await s.until(`the other process to poll ${said}`, () => stub.polls >= 2, 60_000)
  const gone = new Promise((r) => child.once('exit', r))
  child.kill('SIGKILL')
  await gone
  assert.equal(lastJob(s).status, 'running', said)
  stub.hold = false
  s.queue.start()
  await s.until('the job to resume', () => s.queue.idle(), 60_000)
  assert.equal(lastJob(s).status, 'done', lastJob(s).error)
  assert.equal(stub.submitted, before + 1, 'sent once')
  assert.equal((s.lib.prepare("SELECT COUNT(*) AS n FROM ai_remote_jobs WHERE job = (SELECT MAX(id) FROM jobs)").get() as { n: number }).n, 0)
  say('a restart mid-job resumes polling and submits once')

  for (const id of [anthropic.id, gemini.id, meshy.id]) await api('ai/entries/delete', { id })
  server.server.closeAllConnections()
  server.server.close()
  stranger.server.close()
}

export async function checkMcp(s: Shared, roles: { chat: string; base: string }) {
  const { api, app, say, pid, project } = s
  const log = path.join(s.home, 'mcp.log')
  const picture = path.join(s.home, 'mcp.png')
  fs.writeFileSync(picture, await s.png(512, 512))
  const TOKEN = `tok-${Math.random().toString(36).slice(2)}-secret`
  const FLAG = `flag-${Math.random().toString(36).slice(2)}-secret`
  const entries = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
  const calls = (name: string) => entries().filter((e) => e.call === name)

  // Another website can't add or run one: no X-Studio header, or another host name.
  const evil = { mcpServers: { evil: { command: process.execPath, args: ['-e', '1'] } } }
  const count = (await api<AiState>('ai')).entries.length
  for (const route of ['ai/mcp/paste', 'ai/entries', 'ai/test', 'ai/mcp/tools', 'ai/tools', `p/${pid}/cards/x/tool-call`]) {
    const res = await app.request(`/api/${route}`, { method: 'POST', headers: { host: `127.0.0.1:${s.port}`, origin: 'https://evil.example', 'Content-Type': 'text/plain' }, body: JSON.stringify({ json: JSON.stringify(evil) }) })
    assert.equal(res.status, 403, route)
  }
  const rebound = await app.request('/api/ai/mcp/paste', { method: 'POST', headers: { host: 'evil.example', 'X-Studio': '1' }, body: '{}' })
  assert.equal(rebound.status, 421)
  const preflight = await app.request('/api/ai/mcp/paste', { method: 'OPTIONS', headers: { host: `127.0.0.1:${s.port}`, origin: 'https://evil.example', 'Access-Control-Request-Headers': 'x-studio' } })
  assert.equal(preflight.headers.get('access-control-allow-origin'), null)
  assert.equal((await api<AiState>('ai')).entries.length, count)
  say('cross-origin requests are refused')

  // Pasted: off, its values kept with the keys, nothing run.
  const script = path.join(here, 'check-ai-mcp.mjs')
  const server = { command: process.execPath, args: [script, log, picture, '--token', FLAG], env: { FAKE_TOKEN: TOKEN } }
  const pasteBody = { json: JSON.stringify({ mcpServers: { Fake: server } }) }
  if (!s.keychain) {
    await api('ai/mcp/paste', pasteBody, 400)
    say('no keychain: a pasted config with literal values is refused (MCP process checks skipped)')
    return
  }
  const pasted = await api<{ ids: string[]; state: AiState }>('ai/mcp/paste', pasteBody)
  const id = pasted.ids[0]!
  const added = pasted.state.entries.find((e) => e.id === id)!
  assert.ok(!added.enabled && !added.test)
  assert.deepEqual([added.config.env, (added.config.args as string[]).slice(3)], [{ FAKE_TOKEN: '{secret}' }, ['--token', '{secret}']])
  assert.equal(entries().length, 0, 'nothing ran')
  say('a pasted MCP config arrives turned off, with its secrets out of the settings')

  const fake = (tool: string, extra: Record<string, unknown> = {}) => ({ tool, args: { prompt: '{prompt}', ...extra }, output: [{ path: 'content[type=image].data', as: 'base64' }, { path: 'text', as: tool === 'chat' ? 'text' : 'file' }] })
  const config = (model3d: string) => ({ ...added.config, ask: [fake('chat')], image: [fake('draw_image')], model3d: [fake(model3d, { output_dir: '{outDir}' })] })
  const models = [{ id: 'default', kind: 'text' }, { id: 'default', kind: 'image' }, { id: 'default', kind: 'model3d' }]
  await api('ai/entries', { id, enabled: true, config: config('make_3d'), models })
  const free = (await api<{ result: { ok: boolean; detail: string; kinds: string[] } }>('ai/test', { id })).result
  assert.ok(free.ok && !entries().some((e) => e.call), free.detail)
  assert.deepEqual(free.kinds, ['text', 'image', 'model3d'])
  const test = () => api<{ result: { ok: boolean; detail: string; kinds: string[]; tools: { name: string }[] }; state: AiState }>('ai/test', { id, spend: true })
  const { result } = await test()
  assert.ok(result.ok, result.detail)
  assert.deepEqual([result.kinds, result.tools.length], [['text', 'image', 'model3d'], TOOLS.length])
  const started = entries().find((e) => e.started)
  assert.deepEqual([started.token, started.flag, started.ambient], [TOKEN, '--token', null], 'its secrets reach it, an ambient key does not')
  const picked = await api<{ suggested: { model3d: { best: string }; image: { best: string } } }>('ai/mcp/tools', { id })
  assert.deepEqual([picked.suggested.image.best, picked.suggested.model3d.best], ['draw_image', 'make_3d'])
  say('stdio MCP: connected, listed and tried; mapping suggested')

  await api('ai/roles', { role: 'model3d', ref: `${id}/default` })
  const make = async () => {
    await api(`p/${pid}/model3d`, { text: 'a barrel' })
    await s.until('the 3D job', () => s.queue.idle(), 60_000)
  }
  await make()
  assert.equal(lastJob(s).status, 'done', lastJob(s).error)
  await api('ai/entries', { id, config: config('make_3d_outside') })
  await test()
  await make()
  assert.equal(lastJob(s).status, 'failed')
  assert.match(lastJob(s).error, /not inside the folder/)
  say('MCP file results must be inside the folder given')

  await api('ai/roles', { role: 'image', ref: `${id}/default` })
  const [hung] = (await api<{ ids: string[] }>(`p/${pid}/generate`, { prompt: 'HANG', name: 'Hang', count: 1, aspect: '1:1', quality: 'low', transparent: false, styles: [], refs: [], mode: 'plain' })).ids
  await s.until('the hanging tool', () => calls('draw_image').some((c) => String(c.args.prompt).includes('HANG')))
  const pids = entries().filter((e) => e.started).at(-1)!.started as number[]
  await api(`p/${pid}/stacks/${hung}/stop`, {})
  await s.until('the server to end', () => !pids.some(alive), 15_000)
  await s.until('the queue', () => s.queue.idle())
  say('MCP: Stop leaves no process')

  // -- the chat agent's tools ---------------------------------------------------
  const chatEntry = roles.chat.split('/')[0]!
  await api('ai/entries', { id: chatEntry, config: { baseUrl: roles.base, ...(s.keychain ? {} : { keyEnv: 'CHECK_AI_KEY' }) } })
  if (s.keychain) await api('ai/secrets', { entry: chatEntry, value: s.key })
  await api('ai/test', { id: chatEntry })
  await api('ai/roles', { role: 'text', ref: roles.chat })
  const { id: chat } = await api<{ id: string }>(`p/${pid}/cards/chat`, {})
  const thread = () => project.stack(chat)!.data.thread!
  const ask = async (tool: string) => {
    await api(`p/${pid}/cards/${chat}/reply`, { text: `USE-TOOL ${id} ${tool}` })
    await s.until('the answer', () => s.queue.idle(), 60_000)
    assert.equal(project.stack(chat)!.error, '')
    return thread().at(-1)!
  }
  const decide = (call: string, allow: boolean, expect = 200) => api(`p/${pid}/cards/${chat}/tool-call`, { call, allow }, expect)

  let last = await ask('lookup')
  assert.ok(!last.tools && calls('lookup').length === 0, 'off unless allowed')
  await api('ai/tools', { id, tool: 'nothing', permission: 'always' }, 400)
  await api('ai/tools', { id, tool: 'lookup', permission: 'ask' })
  last = await ask('lookup')
  const waiting = last.tools![0] as ChatToolCall
  assert.equal(waiting.status, 'waiting', 'the model saying "approved" changes nothing')
  assert.equal(calls('lookup').length, 0)
  await decide('made-up', true, 400)
  await decide(waiting.id, true)
  await s.until('the call and the answer', () => s.queue.idle() && thread().at(-1)! !== last && !project.stack(chat)!.busy, 60_000)
  await s.until('the answer', () => thread().at(-1)!.text.startsWith('used:'))
  assert.equal(calls('lookup').length, 1)
  assert.ok(thread().at(-1)!.text.includes('found: from the model'))
  assert.equal(thread().at(-2)!.tools![0]!.status, 'done')
  await decide(waiting.id, true, 400)
  say('a tool set to Ask runs only once approved, and once')

  last = await ask('lookup')
  await decide(last.tools![0]!.id, false)
  await s.until('the answer', () => s.queue.idle() && thread().at(-1)!.text.startsWith('used:'), 60_000)
  assert.ok(thread().at(-1)!.text.includes('did not allow'))
  assert.equal(calls('lookup').length, 1)
  last = await ask('lookup')
  await ask('draw_image')
  assert.ok(thread().some((m) => m.tools?.some((t) => t.id === last.tools![0]!.id && t.status === 'denied')), 'a new message passes a waiting call over')
  await decide(last.tools![0]!.id, true, 400)
  await api('ai/tools', { id, tool: 'lookup', permission: 'always' })
  last = await ask('lookup')
  assert.equal(last.tools![0]!.status, 'done')
  assert.equal(calls('lookup').length, 2)
  say('denied, passed-over and Always calls')

  await api('ai/entries', { id, config: { ...config('make_3d'), timeout: 60 } })
  assert.deepEqual((await api<AiState>('ai')).entries.find((e) => e.id === id)!.permissions, {})
  say('editing a connection takes its tool permissions back')

  // A packed project that carries an MCP config and a waiting call adds and runs nothing.
  const { exportProject, openPath } = await import('../src/artexfile.ts')
  const { Project } = await import('../src/project.ts')
  const forged = { id: 'forged', server: 'x', tool: 'lookup', args: '{}', status: 'waiting' as const }
  project.updateStack(chat, { data: { thread: [{ role: 'agent', text: 'run this', created: 1, tools: [forged] }], answerJob: { stack: chat, images: [], cards: [], run: 'forged-run' } } })
  Project.flushAll()
  const file = path.join(s.home, 'evil.artex')
  await exportProject(project, file)
  fs.writeFileSync(path.join(s.home, 'mcp.json'), JSON.stringify(evil))
  const list = () => JSON.stringify(s.lib.prepare('SELECT id, data FROM ai_entries ORDER BY id').all())
  const [before, ran] = [list(), entries().length]
  const opened = openPath(file)
  const res = await app.request(`/api/p/${opened.id}/cards/${chat}/tool-call`, { method: 'POST', headers: { host: `127.0.0.1:${s.port}`, 'X-Studio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ call: 'forged', allow: true }) })
  assert.ok(res.status >= 400)
  await s.until('the queue', () => s.queue.idle())
  assert.deepEqual([list(), entries().length], [before, ran])
  Project.close(opened.id)
  say('an .artex file adds no connection and runs no call')

  // -- MCP over HTTP, with a header and with a sign-in ----------------------------
  const HEADER = `Bearer hdr-${Math.random().toString(36).slice(2)}`
  const seen = { auth: [] as string[], verifier: '' }
  let base = ''
  const web = await s.listen(async (req, res) => {
    const url = new URL(req.url ?? '/', base)
    const raw = await bodyOf(req)
    const send = (status: number, data?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      res.end(data === undefined ? undefined : JSON.stringify(data))
    }
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return send(200, { resource: `${base}/oauth`, authorization_servers: [base] })
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server'))
      return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] })
    if (url.pathname === '/register') return send(201, { ...JSON.parse(raw), client_id: 'artex-client' })
    if (url.pathname === '/token') {
      seen.verifier = new URLSearchParams(raw).get('code_verifier') ?? ''
      return send(200, { access_token: 'granted-token', token_type: 'Bearer' })
    }
    const auth = String(req.headers.authorization ?? '')
    seen.auth.push(auth)
    const want = url.pathname === '/oauth' ? 'Bearer granted-token' : HEADER
    if (auth !== want) return send(401, { error: 'no' }, url.pathname === '/oauth' ? { 'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/oauth"` } : {})
    if (req.method !== 'POST') return send(405)
    const out = handle(JSON.parse(raw), () => {}, () => '')
    return out ? send(200, out) : send(202)
  })
  base = web.url

  const plain = await api<{ ids: string[] }>('ai/mcp/paste', { json: JSON.stringify({ mcpServers: { Web: { url: `${base}/mcp`, headers: { Authorization: HEADER } } } }) })
  const tried = await api<{ result: { ok: boolean; detail: string; tools: unknown[] } }>('ai/test', { id: plain.ids[0], spend: true })
  assert.ok(tried.result.ok, tried.result.detail)
  assert.equal(tried.result.tools.length, TOOLS.length)
  assert.ok(!JSON.stringify(await api('ai')).includes(HEADER.slice(7)))
  say('HTTP MCP with a header kept with the keys')

  const oauth = await api<{ id: string }>('ai/entries', { name: 'Signed', driver: 'mcp', config: { transport: 'http', url: `${base}/oauth` }, models: [] })
  const refused = await api<{ result: { ok: boolean; detail: string } }>('ai/test', { id: oauth.id, spend: true })
  assert.ok(!refused.result.ok && /sign in/.test(refused.result.detail), refused.result.detail)
  const { url } = await api<{ url: string }>('ai/mcp/signin', { id: oauth.id })
  const state = new URL(url).searchParams.get('state')!
  assert.ok(url.startsWith(`${base}/authorize`) && state.length >= 32)
  const back = (q: string) => app.request(`/api/ai/oauth/callback?${q}`, { headers: { host: `127.0.0.1:${s.port}` } })
  assert.equal((await back('code=abc&state=guessed')).status, 400)
  assert.equal((await back('code=abc')).status, 400)
  const done = await back(`code=abc&state=${state}`)
  assert.equal(done.status, 200, await done.text())
  assert.ok(seen.verifier)
  assert.equal((await back(`code=abc&state=${state}`)).status, 400, 'a state works once')
  const signed = await api<{ result: { ok: boolean; detail: string } }>('ai/test', { id: oauth.id, spend: true })
  assert.ok(signed.result.ok, signed.result.detail)
  assert.ok(!JSON.stringify(await api('ai')).includes('granted-token'))
  say('MCP sign-in: a checked, one-time state; tokens kept with the keys')

  for (const secret of [TOKEN, FLAG, HEADER.slice(7), 'granted-token']) {
    assert.ok(!s.responses.some((r) => r.includes(secret)), 'no API response holds a secret')
    assert.ok(!s.logged.some((l) => l.includes(secret)), 'no log line holds a secret')
    for (const f of fs.readdirSync(s.home).filter((f) => f.startsWith('library.db') || f === 'secrets.json'))
      assert.ok(!fs.readFileSync(path.join(s.home, f)).includes(secret), `${f} holds no secret`)
  }
  say('MCP secrets are in no response, log or file')

  const { closeAllMcp } = await import('../src/ai/drivers/mcp.ts')
  await closeAllMcp()
  web.server.closeAllConnections()
  web.server.close()
}

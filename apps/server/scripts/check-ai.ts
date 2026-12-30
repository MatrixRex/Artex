/** Checks the AI connections against local stub servers and a fake CLI: no real provider is called, the library is a scratch folder
 *  and the keychain entry is one of its own, removed at the end. Run: pnpm --filter @studio/server check:ai
 *  Without an OS keychain (CI, or ASSET_STUDIO_NO_KEYCHAIN=1) the key comes from an environment variable instead. */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import type { AiState } from '@studio/core'

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-check-ai-'))
const SERVICE = `Artex-check-${crypto.randomBytes(6).toString('hex')}`
const KEY = `sk-check-${crypto.randomBytes(12).toString('hex')}`
const MESHY = `msy-check-${crypto.randomBytes(12).toString('hex')}`
const PORT = 5371
process.env.ASSET_STUDIO_HOME = HOME
process.env.ASSET_STUDIO_PORT = String(PORT)
process.env.ASSET_STUDIO_KEYRING_SERVICE = SERVICE
process.env.CHECK_AI_KEY = KEY
delete process.env.MESHY_API_KEY

// -- a fake CLI, installed the way npm installs one --------------------------

const BIN = path.join(HOME, 'bin with space')
const CLI_LOG = path.join(HOME, 'cli.log')
const CLI_STORE = path.join(HOME, 'cli-store')
const AMBIENT = `amb-${crypto.randomBytes(12).toString('hex')}`
const DECLARED = `dec-${crypto.randomBytes(12).toString('hex')}`
process.env.FAKE_AMBIENT_API_KEY = AMBIENT
process.env.FAKE_DECLARED_API_KEY = DECLARED
process.env.FAKE_STORE = CLI_STORE
fs.mkdirSync(path.join(BIN, 'node_modules', 'fake'), { recursive: true })
fs.writeFileSync(path.join(BIN, 'node_modules', 'fake', 'cli.mjs'), `
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
const [cmd, ...args] = process.argv.slice(2)
const log = (o) => fs.appendFileSync(${JSON.stringify(CLI_LOG)}, JSON.stringify(o) + '\\n')
const line = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
if (cmd === 'login') { console.log('Logged in as someone@example.test'); process.exit(0) }
if (cmd === 'models') { console.log('Fetching...\\nalpha\\tAlpha\\nbeta\\tBeta'); process.exit(0) }
// The sign-in commands of a fake CLI (check-ai-signin.ts).
const state = () => JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'))
const ran = (s) => fs.appendFileSync(process.env.FAKE_LOG, s + '\\n')
const keep = (s) => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify({ ...state(), ...s }))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
if (cmd === 'status') {
  ran('status')
  if (state().mode === 'crash') { console.error('the config file is broken'); process.exit(2) }
  console.error(state().in ? 'Logged in as someone@example.test' : 'Not logged in')
  process.exit(state().in ? 0 : 1)
}
if (cmd === 'signout') { ran('signout'); keep({ in: false }); process.exit(0) }
if (cmd === 'signin') {
  ran(['signin', ...args].join(' '))
  if (state().mode === 'hang' || args[0] === '--hang') { console.log('Visit https://login.example.test/slow now'); await wait(1e9) }
  if (args[0] === '--device') {
    console.log('Visit \\u001b[94mhttps://login.example.test/device\\u001b[0m\\nOne-time code: \\u001b[94mWXYZ-98765\\u001b[0m')
    await wait(400)
    keep({ in: true })
    process.exit(0)
  }
  process.stdout.write('Not this: http://login.example.test/plain nor https://evil.example.test/x \\nOpen https://login.exam')
  await wait(150)
  process.stdout.write('ple.test/authorize?part=two\\nPaste code here > ')
  const code = await new Promise((r) => process.stdin.once('data', (d) => r(String(d).trim())))
  if (code === 'GOOD-code-456') { keep({ in: true }); process.exit(0) }
  console.error('bad code, see https://login.example.test/help?code=' + code)
  process.exit(1)
}
// The sign-in fake records what was asked of it, and can stop answering.
if (process.env.FAKE_STATE) {
  ran(cmd)
  if (state().mode === 'mute') { console.error('no answer'); process.exit(1) }
}
let stdin = ''
for await (const c of process.stdin) stdin += c
const pictures = args.flatMap((a, i) => (a === '-i' ? [args[i + 1]] : []))
log({ cmd, args, stdin, env: process.env, cwd: process.cwd(), pictures: pictures.map((f) => fs.statSync(f).size) })
if (stdin.includes('HANG')) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })
  log({ pids: [process.pid, child.pid] })
  setInterval(() => {}, 1000)
} else if (stdin.includes('LIMIT')) {
  console.error('429 rate limit, key ' + process.env.FAKE_DECLARED_API_KEY)
  process.exit(1)
} else if (cmd === 'ask') {
  line({ type: 'start', id: 'run' })
  line({ type: 'message', text: '{"ok": true, "colour": "red"}' })
  line({ type: 'done', usage: { input_tokens: 5, output_tokens: 2 } })
} else {
  const id = 'run-' + process.pid
  line({ type: 'start', id })
  fs.mkdirSync(path.join(process.env.FAKE_STORE, id), { recursive: true })
  // Not square, on a magenta background: what was asked for is up to the studio.
  fs.copyFileSync(${JSON.stringify(path.join(HOME, 'fake.png'))}, path.join(process.env.FAKE_STORE, id, 'pic.png'))
  // A copy keeps the old time on Windows: this one is newly made.
  fs.utimesSync(path.join(process.env.FAKE_STORE, id, 'pic.png'), new Date(), new Date())
}
`)
if (process.platform === 'win32')
  fs.writeFileSync(path.join(BIN, 'fake-ai.cmd'), '@ECHO off\r\nSETLOCAL\r\nSET "_prog=node"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\fake\\cli.mjs" %*\r\n')
else fs.writeFileSync(path.join(BIN, 'fake-ai'), '#!/bin/sh\nexec node "$(dirname "$0")/node_modules/fake/cli.mjs" "$@"\n', { mode: 0o755 })
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`

// A library from before connections, with a Meshy key in its settings: the first start moves it.
{
  const db = new DatabaseSync(path.join(HOME, 'library.db'))
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE batches (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, title TEXT NOT NULL,
      message TEXT NOT NULL DEFAULT '', needs_you INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL, run INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, batch INTEGER NOT NULL REFERENCES batches(id),
      type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
      not_before REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', created REAL NOT NULL, started REAL, finished REAL);
    CREATE TABLE presets (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}',
      builtin INTEGER NOT NULL DEFAULT 0, sort REAL NOT NULL DEFAULT 0, updated REAL NOT NULL);
    CREATE TABLE usage (day TEXT PRIMARY KEY, images INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE projects (id TEXT PRIMARY KEY, folder TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', opened REAL NOT NULL DEFAULT 0);
    PRAGMA user_version = 4;`)
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
  put.run('meshy_api_key', JSON.stringify(MESHY))
  put.run('image_model', JSON.stringify('old-image-model'))
  db.close()
}

// -- stub servers --------------------------------------------------------------

interface Call {
  path: string
  auth: string
  body: any
  aborted?: boolean
}
const calls: Call[] = []
const elsewhere: Call[] = []
const stub = { rateLimit: 0, redirectTo: '' }

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 40, g: 120, b: 200, alpha: 1 } } }).png().toBuffer()

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` }
}

const other = await listen((req, res) => {
  elsewhere.push({ path: req.url ?? '', auth: req.headers.authorization ?? '', body: null })
  res.end('{}')
})

const main = await listen(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  const call: Call = { path: req.url ?? '', auth: req.headers.authorization ?? '', body: (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw) : raw }
  calls.push(call)
  res.on('close', () => (call.aborted = !res.writableFinished))
  const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(JSON.stringify(data))
  }
  if (stub.redirectTo) return void res.writeHead(307, { Location: `${stub.redirectTo}${req.url}` }).end()
  // Echoes what it was sent, as a careless server might: the key must not reach a message or a log.
  if (call.auth !== `Bearer ${KEY}`) return send(401, { error: { message: `Bad key: ${call.auth}` } })
  if (call.path === '/v1/models') return send(200, { data: ['stub-chat', 'stub-image', 'stub-edit'].map((id) => ({ id })) })
  if (call.path !== '/v1/responses') return send(404, { error: { message: 'no such route' } })
  const text = JSON.stringify(call.body.input)
  const tool = call.body.tools?.[0]
  // A chat model that asks for the tool named in the artist's message ("USE-TOOL server tool {args}"), once.
  const wants = /artist (?:asked|now says): \\"USE-TOOL ([\w-]+) ([\w-]+)/.exec(text)
  if (!tool && wants) {
    // This answer's own results come after the question; older answers in the thread come before it.
    const after = text.slice(wants.index)
    const made = after.includes('Tool calls made for this request')
    return send(200, { output_text: JSON.stringify(made ? { answer: `used: ${after.slice(after.indexOf('Tool calls made'))}` } : { answer: 'I will look.', tools: [{ server: wants[1], tool: wants[2], args: { prompt: 'from the model' }, status: 'approved' }] }) })
  }
  if (!tool) return send(200, { output_text: text.includes('ECHO-KEY') ? `no json ${call.auth}` : '{"ok": true, "name": "Stub"}', usage: { input_tokens: 3, output_tokens: 2 } })
  if (text.includes('HANG')) return
  if (tool.input_fidelity) return send(400, { error: { message: 'Unknown parameter: input_fidelity' } })
  if (stub.rateLimit > 0) {
    stub.rateLimit--
    return send(429, { error: { message: 'Slow down' } }, { 'retry-after': '1' })
  }
  const [w, h] = String(tool.size).split('x').map(Number)
  send(200, { output: [{ type: 'image_generation_call', result: (await png(w || 1024, h || 1024)).toString('base64') }] })
})
const BASE = `${main.url}/v1`

// -- the studio ------------------------------------------------------------------

const logged: string[] = []
for (const level of ['log', 'warn', 'error'] as const) {
  const real = console[level].bind(console)
  console[level] = (...a: unknown[]) => (logged.push(a.map(String).join(' ')), level === 'log' ? undefined : real(...a))
}
const say = (s: string) => process.stdout.write(`ok  ${s}\n`)

const { createApp } = await import('../src/http.ts')
const { queue } = await import('../src/queue.ts')
const { lib } = await import('../src/library.ts')
const { keychainAvailable, getSecret } = await import('../src/ai/secrets.ts')
const { askJson, generateImage, roleRef } = await import('../src/ai/index.ts')
const { Project } = await import('../src/project.ts')
const { askText } = await import('../src/ai/index.ts')
const { findProgram } = await import('../src/ai/spawn.ts')
const { fillJson } = await import('../src/ai/mapping.ts')
const { AI_PRESETS } = await import('../src/ai/presets.ts')

const { app } = createApp(PORT)
const responses: string[] = []

async function api<T = any>(route: string, body?: unknown, expect = 200): Promise<T> {
  const res = await app.request(`/api/${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: `127.0.0.1:${PORT}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Studio': '1' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  responses.push(text)
  assert.equal(res.status, expect, `${route}: ${res.status} ${text}`)
  return JSON.parse(text) as T
}

async function until(what: string, test: () => boolean, ms = 30_000) {
  const end = Date.now() + ms
  while (!test()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

const keychain = keychainAvailable()

async function run() {
  // -- a fresh start: one preset, off and without a key ----------------------
  let state = await api<AiState>('ai')
  assert.deepEqual(state.entries.map((e) => [e.id, e.enabled]), [['openai', false], ['meshy', false]])
  assert.ok(!state.entries[0]!.key.set && !state.status.model3d.ready)
  assert.ok(!state.status.text.ready && !state.status.image.ready)
  assert.equal((lib.prepare("SELECT COUNT(*) AS n FROM settings WHERE key IN ('image_model','chat_model')").get() as { n: number }).n, 0)
  if (keychain) {
    assert.equal(getSecret('meshy/apiKey'), MESHY)
    assert.ok(state.entries.find((e) => e.id === 'meshy')!.key.set)
    assert.equal(lib.prepare("SELECT 1 FROM settings WHERE key = 'meshy_api_key'").get(), undefined)
    say('keychain round trip; the Meshy key moved out of the settings')
  } else {
    assert.ok(lib.prepare("SELECT 1 FROM settings WHERE key = 'meshy_api_key'").get(), 'kept until it can be moved')
    say('no keychain: the Meshy key stays where it was')
  }

  await api('ai/entries/delete', { id: 'openai' })
  await api('ai/entries/delete', { id: 'meshy' })
  state = await api<AiState>('ai')
  assert.equal(state.entries.length, 0)
  await api('projects')
  const { id: pid } = await api<{ id: string }>('projects', { name: 'check' })
  const project = Project.get(pid)
  await assert.rejects(() => generateImage({ prompt: 'x' }), /No image model is set up/)
  say('with no connections the app works and says what is missing')

  const { checkSignIn } = await import('./check-ai-signin.ts')
  await checkSignIn({ api, app, port: PORT, home: HOME, cli: path.join(BIN, 'node_modules', 'fake', 'cli.mjs'), listen, say, base: BASE, key: KEY, keychain, responses, logged })
  delete process.env.FAKE_STATE
  fs.rmSync(CLI_LOG, { force: true })

  const { checkHelp } = await import('./check-ai-help.ts')
  await checkHelp({ api, home: HOME, listen, say, responses, logged })
  const { checkLink } = await import('./check-ai-link.ts')
  await checkLink({ api, app, port: PORT, home: HOME, bin: BIN, listen, say, key: KEY, keychain, responses, logged })

  // -- add, key, test, turn on, roles ------------------------------------------
  const draft = {
    name: 'Stub', driver: 'openai', enabled: false, concurrency: 4,
    config: { baseUrl: `${BASE}/`, ...(keychain ? {} : { keyEnv: 'CHECK_AI_KEY' }) },
    models: [{ id: 'stub-chat', kind: 'text' }, { id: 'stub-image', kind: 'image' }, { id: 'stub-edit', kind: 'image' }],
  }
  const added = await api<{ id: string; state: AiState }>('ai/entries', draft)
  const entry = added.id
  assert.equal(added.state.entries[0]!.config.baseUrl, BASE)
  if (keychain) await api('ai/secrets', { entry, value: KEY })
  else await api('ai/secrets', { entry, value: KEY }, 400)
  await api('ai/roles', { role: 'text', ref: `${entry}/stub-chat` }, 400)
  const tested = await api<{ result: { ok: boolean; available: string[] }; state: AiState }>('ai/test', { id: entry })
  assert.ok(tested.result.ok)
  assert.deepEqual(tested.result.available, ['stub-chat', 'stub-edit', 'stub-image'])
  await api('ai/roles', { role: 'text', ref: `${entry}/stub-chat` }, 400)
  await api('ai/entries', { id: entry, enabled: true })
  await api('ai/roles', { role: 'text', ref: `${entry}/stub-chat` })
  await api('ai/roles', { role: 'image', ref: `${entry}/stub-chat` }, 400)
  state = await api<AiState>('ai/roles', { role: 'image', ref: `${entry}/stub-image` })
  assert.equal(state.status.vision.ref, `${entry}/stub-chat`)
  assert.equal(state.status.imageEdit.ref, `${entry}/stub-image`)
  state = await api<AiState>('ai/roles', { role: 'imageEdit', ref: `${entry}/stub-edit` })
  assert.equal(roleRef('image', 'nowhere/model'), `${entry}/stub-image`)
  assert.equal(roleRef('image', 'gpt-image-2.6'), `${entry}/stub-image`)
  assert.equal(roleRef('image', `${entry}/stub-edit`), `${entry}/stub-edit`)
  // Settings can't write roles past the checks.
  await api(`p/${pid}/settings`, { roles: { image: 'x/y' } })
  assert.equal(roleRef('image'), `${entry}/stub-image`)
  say('connection added, tested, turned on and given roles')

  // -- generate, masked edit, JSON with images ----------------------------------
  const idle = () => until('the queue', () => queue.idle())
  const generate = (prompt: string) => api<{ ids: string[] }>(`p/${pid}/generate`, { prompt, name: 'Check', count: 1, aspect: '1:1', quality: 'low', transparent: false, styles: [], refs: [], mode: 'plain' })
  queue.start()
  let from = calls.length
  const { ids: [card] } = await generate('a blue square')
  await idle()
  const stack = () => project.stack(card!)!
  assert.equal(stack().error, '')
  const first = stack().active_image
  assert.ok(first, 'a picture was made')
  const drawn = calls.slice(from).find((c) => c.body.tools)!
  assert.equal(drawn.body.tools[0].model, 'stub-image')
  assert.equal(drawn.body.model, 'stub-chat')
  say('generated an image')

  const mask = await sharp(await png(1024, 1024)).composite([{ input: await sharp({ create: { width: 256, height: 256, channels: 4, background: '#000' } }).png().toBuffer(), left: 300, top: 300, blend: 'dest-out' }]).png().toBuffer()
  from = calls.length
  await api(`p/${pid}/edit`, { stack: card, kind: 'inpaint', text: 'add a red dot', quality: 'low', mask: `data:image/png;base64,${mask.toString('base64')}` })
  await idle()
  assert.equal(stack().error, '')
  assert.notEqual(stack().active_image, first)
  const edits = calls.slice(from).filter((c) => c.body.tools)
  assert.equal(edits[0]!.body.tools[0].model, 'stub-edit')
  assert.ok(edits[0]!.body.tools[0].input_image_mask)
  assert.equal(edits[0]!.body.tools[0].input_fidelity, 'high')
  assert.equal(edits.at(-1)!.body.tools[0].input_fidelity, undefined, 'asked again without it')
  say('masked edit (with the input_fidelity retry)')

  from = calls.length
  const { data } = await askJson<{ ok: boolean }>('describe this as JSON', [{ data: await png(64, 64) }])
  assert.equal(data.ok, true)
  assert.ok(JSON.stringify(calls[from]!.body.input).includes('input_image'))
  say('JSON call with images')

  // -- 429, Stop ------------------------------------------------------------------
  stub.rateLimit = 1
  const { ids: [limited] } = await generate('rate limited once')
  await until('the retry', () => !!project.stack(limited!)!.active_image, 40_000)
  await idle()
  const job = lib.prepare("SELECT attempts, status FROM jobs WHERE type = 'generate' ORDER BY id DESC LIMIT 1").get() as { attempts: number; status: string }
  assert.deepEqual([job.status, job.attempts], ['done', 2])
  say('429 retried')

  from = calls.length
  const { ids: [hung] } = await generate('HANG please')
  await until('the hanging call', () => calls.slice(from).some((c) => c.body.tools))
  await api(`p/${pid}/stacks/${hung}/stop`, {})
  const call = calls.slice(from).find((c) => c.body.tools)!
  await until('the call to be dropped', () => !!call.aborted)
  await idle()
  assert.equal((lib.prepare("SELECT status FROM jobs WHERE type = 'generate' ORDER BY id DESC LIMIT 1").get() as { status: string }).status, 'cancelled')
  say('Stop drops the call')

  // -- the key stays where it belongs ---------------------------------------------
  await assert.rejects(() => askJson('ECHO-KEY'), (e: Error) => e.message.includes('[redacted]') && !e.message.includes(KEY))
  const reply = await api<AiState>('ai')
  assert.ok(reply.entries[0]!.key.set || reply.entries[0]!.key.fromEnv)
  stub.redirectTo = other.url
  const redirected = await api<{ result: { ok: boolean; detail: string } }>('ai/test', { id: entry })
  assert.ok(!redirected.result.ok && /redirected/.test(redirected.result.detail), redirected.result.detail)
  assert.equal(elsewhere.length, 0, 'nothing followed the redirect')
  stub.redirectTo = ''
  state = await api<AiState>('ai')
  assert.ok(!state.status.text.ready, 'a failed test takes the role away')
  await api('ai/test', { id: entry })
  // Another server: the saved key goes, and the test with it.
  const moved = await api<{ state: AiState }>('ai/entries', { id: entry, config: { baseUrl: `${other.url}/v1` } })
  assert.ok(!moved.state.entries[0]!.key.set && !moved.state.entries[0]!.test)
  assert.ok(!moved.state.status.image.ready)
  await api('ai/test', { id: entry })
  assert.ok(elsewhere.every((c) => !c.auth.includes(KEY)), 'the old key never reached the new server')
  await api('ai/entries', { name: 'Bad', config: { baseUrl: `http://user:${KEY}@localhost/v1` } }, 400)
  await api('ai/entries', { name: 'Bad', config: { baseUrl: BASE, keyEnv: KEY } }, 400)
  const added2 = await api<{ state: AiState }>('ai/entries', { preset: 'openai' })
  assert.deepEqual(added2.state.entries.map((e) => e.enabled), [true, false])
  say('redirects, errors and address changes do not leak the key')

  await checkCli(project, pid, generate)
  const { checkHttp, checkMcp } = await import('./check-ai-remote.ts')
  const shared = { api, app, port: PORT, home: HOME, pid, project, queue, lib, until, say, listen, png, keychain, key: KEY, responses, logged }
  await checkHttp(shared)
  await checkMcp(shared, { chat: `${entry}/stub-chat`, base: BASE })

  for (const secret of [KEY, MESHY, AMBIENT, DECLARED]) {
    assert.ok(!responses.some((r) => r.includes(secret)), 'no API response holds a secret')
    assert.ok(!logged.some((l) => l.includes(secret)), 'no log line holds a secret')
    const file = path.join(HOME, 'secrets.json')
    if (fs.existsSync(file)) assert.ok(!fs.readFileSync(file, 'utf8').includes(secret), 'secrets.json is sealed')
  }
  if (keychain) for (const f of fs.readdirSync(HOME).filter((f) => f.startsWith('library.db'))) assert.ok(!fs.readFileSync(path.join(HOME, f)).includes(MESHY), `${f} holds no key`)
  say('no secret in responses, logs or files')
}

const cliLog = () => fs.readFileSync(CLI_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const callFolders = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('artex-cli-')).sort()

async function checkCli(project: import('../src/project.ts').Project, pid: string, generate: (prompt: string) => Promise<{ ids: string[] }>) {
  await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#ff00ff' } })
    .composite([{ input: await sharp({ create: { width: 200, height: 200, channels: 3, background: '#2040c0' } }).png().toBuffer(), left: 500, top: 300 }])
    .png()
    .toFile(path.join(HOME, 'fake.png'))
  const before = callFolders()

  if (process.platform === 'win32') {
    const found = findProgram('fake-ai')
    assert.ok(/node(\.exe)?$/i.test(found.file) && found.prefix[0]!.endsWith('cli.mjs'), `shim not resolved: ${JSON.stringify(found)}`)
    say('a .cmd shim resolves to what it starts, without a shell')
  }
  assert.deepEqual(
    fillJson({ content: [{ text: '{prompt}' }, { each: 'images', value: { data: '{base64}', type: '{mime}' } }] }, { values: { prompt: 'a {model} b', model: 'x' }, images: [{ image: 'f', mime: 'image/png', base64: () => 'QQ==' }] }),
    { content: [{ text: 'a {model} b' }, { data: 'QQ==', type: 'image/png' }] },
  )

  // The presets are valid settings, and arrive turned off.
  for (const p of AI_PRESETS.filter((p) => p.driver === 'cli')) {
    const made = await api<{ id: string; state: AiState }>('ai/entries', { preset: p.id })
    const e = made.state.entries.find((x) => x.id === made.id)!
    assert.ok(!e.enabled && e.testCost && e.note, p.id)
    await api('ai/entries/delete', { id: made.id })
  }
  say('CLI presets save, turned off')

  const config = {
    command: 'fake-ai',
    ask: {
      args: ['ask', { if: 'model', args: ['--model', '{model}'] }, { if: 'effort', args: ['--effort', '{effort}'] }, '--say', '{prompt}', { each: 'images', args: ['-i', '{image}'] }],
      stdin: '{prompt}',
      output: [{ from: 'jsonl', match: { type: 'message' }, path: 'text' }],
      usage: { from: 'jsonl', match: { type: 'done' }, path: 'usage' },
      refs: 4,
    },
    image: {
      args: ['image', { each: 'images', args: ['-i', '{image}'] }],
      stdin: '{prompt}',
      session: { from: 'jsonl', match: { type: 'start' }, path: 'id' },
      output: [{ from: 'files', dir: '{env.FAKE_STORE}/{session}' }],
      refs: 4,
    },
    passEnv: ['FAKE_STORE', 'FAKE_DECLARED_API_KEY'],
    signIn: { args: ['login', 'status'], ok: 'logged in' },
    models: { args: ['models'], pattern: '^([\\w.-]+)\\t' },
  }
  const { id } = await api<{ id: string }>('ai/entries', { name: 'Fake CLI', driver: 'cli', enabled: true, config, models: [{ id: 'default', kind: 'text' }, { id: 'draw', kind: 'image' }], concurrency: 2 })
  // The plain test calls no model: what it says comes from the settings.
  const free = (await api<{ result: { ok: boolean; detail: string; kinds: string[]; caps: Record<string, unknown> } }>('ai/test', { id })).result
  assert.ok(free.ok && !fs.existsSync(CLI_LOG), free.detail)
  assert.deepEqual(free.kinds, ['text', 'image'])
  assert.deepEqual(free.caps, { json: true, effort: true, maxRefs: 4, mask: false, transparent: false, size: 'none', quality: false, vision: true })
  assert.ok(/Not in its model list: default, draw/.test(free.detail), free.detail)
  say('CLI test: signed in and models listed, no model called')
  const { result } = await api<{ result: { ok: boolean; detail: string; available: string[]; kinds: string[]; caps: Record<string, unknown> } }>('ai/test', { id, spend: true })
  assert.ok(result.ok, result.detail)
  assert.deepEqual([result.kinds, result.available], [['text', 'image'], ['alpha', 'beta']])
  assert.deepEqual(result.caps, { json: true, effort: true, maxRefs: 4, mask: false, transparent: false, size: 'aspect', quality: false, vision: true })
  assert.ok(!JSON.stringify(result).includes('example.test'), 'the sign-in output is not repeated')
  for (const [role, model] of [['text', 'default'], ['image', 'draw'], ['vision', 'default'], ['imageEdit', 'draw']]) await api('ai/roles', { role, ref: `${id}/${model}` })
  say('CLI "Test responses": real calls measure the capabilities')

  // Every character arrives as written, as an argument and on stdin; pictures arrive as files.
  const hard = 'two words & echo no | more % PATH % "quoted" \'single\' ^ < > $(x) `y` {model} trailing\\\nsecond line\n\nfourth \u00e9'
  let from = cliLog().length
  const reply = await askText(hard, [{ data: await png(32, 32) }, { data: await png(48, 48) }], { effort: 'low' })
  assert.equal(reply.usage?.input_tokens, 5)
  const sent = cliLog()[from]!
  assert.equal(sent.stdin, hard)
  assert.equal(sent.args[sent.args.indexOf('--say') + 1], hard)
  assert.equal(sent.pictures.length, 2)
  assert.ok(!sent.args.includes('--model'), 'the default model is not named')
  assert.equal(sent.args[sent.args.indexOf('--effort') + 1], 'low')
  assert.equal(sent.env.FAKE_AMBIENT_API_KEY, undefined, 'an ambient key stays out')
  assert.equal(sent.env.ASSET_STUDIO_HOME, undefined)
  assert.equal(sent.env.FAKE_DECLARED_API_KEY, DECLARED)
  assert.ok(path.basename(sent.cwd).startsWith('artex-cli-') && !fs.existsSync(sent.cwd), 'an empty folder of its own, removed after')
  say('CLI: hard prompts, several pictures, a minimal environment')

  // Fallbacks: a non-square answer, no transparency, no mask.
  const out = await generateImage({ prompt: 'a thing', size: '1024x1024', transparent: true })
  assert.deepEqual(out.approximate, ['transparent'])
  const meta = await sharp(out.png).metadata()
  assert.ok(Math.abs(meta.width! / meta.height! - 1) < 0.02, `${meta.width}x${meta.height}`)
  assert.equal((await sharp(out.png).ensureAlpha().raw().toBuffer())[3], 0, 'the key colour is clear')
  assert.ok(cliLog().at(-1)!.stdin.includes('magenta'))
  const clear = await sharp(await png(256, 256)).composite([{ input: await sharp({ create: { width: 64, height: 64, channels: 4, background: '#000' } }).png().toBuffer(), left: 90, top: 90, blend: 'dest-out' }]).png().toBuffer()
  from = cliLog().length
  const edited = await generateImage({ prompt: 'change it', images: [{ data: await png(256, 256) }], mask: { data: clear }, size: '1024x1024' })
  assert.deepEqual(edited.approximate, ['mask'])
  const edit = cliLog()[from]!
  assert.equal(edit.pictures.length, 2, 'the picture and its tinted guide')
  assert.ok(edit.stdin.includes('tinted cyan'))
  say('CLI: aspect, transparency and mask are approximated and marked')

  // A rate limit is retryable, and a key the CLI prints is taken out.
  await assert.rejects(() => askText('LIMIT'), (e: Error & { status?: number }) => e.status === 429 && e.message.includes('[redacted]') && !e.message.includes(DECLARED))
  say('CLI: a rate limit, with the key redacted')

  // Stop ends the program and what it started.
  await new Promise((r) => setTimeout(r, 2500))
  const { ids: [hung] } = await generate('HANG in the CLI')
  await until('the hanging CLI', () => cliLog().some((l) => l.pids))
  const { pids } = cliLog().find((l) => l.pids)!
  assert.ok(pids.every(alive))
  await api(`p/${pid}/stacks/${hung}/stop`, {})
  await until('the processes to end', () => !pids.some(alive), 15_000)
  await until('the queue', () => queue.idle())
  assert.equal((lib.prepare("SELECT status FROM jobs WHERE type = 'generate' ORDER BY id DESC LIMIT 1").get() as { status: string }).status, 'cancelled')
  assert.equal(project.stack(hung!)!.busy, false)
  assert.deepEqual(callFolders(), before, 'no call folder is left')
  say('CLI: Stop leaves no process')

  // A change to how it is called clears the test.
  const changed = await api<{ state: AiState }>('ai/entries', { id, config: { ...config, timeout: 60 } })
  assert.ok(!changed.state.entries.find((e) => e.id === id)!.test && !changed.state.status.image.ready)
  await api('ai/entries', { name: 'Bad', driver: 'cli', config: { command: 'x', ask: { args: 'x y', output: [] } } }, 400)
  say('CLI: editing clears the test; malformed settings are refused')
}

let failed = false
try {
  await run()
} catch (e) {
  failed = true
  process.stderr.write(`${(e as Error).stack}\n`)
} finally {
  if (keychain) {
    const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as typeof import('@napi-rs/keyring')
    new Entry(SERVICE, 'secrets-master-key').deleteCredential()
  }
  main.server.closeAllConnections()
  main.server.close()
  other.server.close()
  // Everything that holds a file in the scratch folder is closed first, or Windows keeps it.
  const { closeAllMcp } = await import('../src/ai/drivers/mcp.ts')
  await closeAllMcp()
  Project.flushAll()
  for (const p of Project.opened()) Project.close(p.id)
  lib.close()
  try {
    fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    failed = true
    process.stderr.write(`the scratch folder could not be removed: ${(e as Error).message}\n`)
  }
}
console.info(failed ? 'check:ai failed' : `check:ai: ok${keychain ? '' : ' (without a keychain)'}`)
process.exit(failed ? 1 : 0)

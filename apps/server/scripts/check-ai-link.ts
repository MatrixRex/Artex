/** Checks adding an MCP server from a link (ai/link.ts) with a fake repository, a fake npm, a fake MCP server and a stub
 *  text model: nothing is downloaded from the internet and nothing real is installed. Called by check-ai.ts. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { externalPrompt, MCP_EXAMPLE, MCP_FORMAT, type AiState, type LinkFlow } from '@studio/core'

interface Shared {
  api: <T = any>(route: string, body?: unknown, expect?: number) => Promise<T>
  app: { request: (path: string, init: RequestInit) => Response | Promise<Response> }
  port: number
  home: string
  /** The folder on PATH with the fake programs. */
  bin: string
  listen: (h: http.RequestListener) => Promise<{ server: http.Server; url: string }>
  say: (s: string) => void
  key: string
  keychain: boolean
  responses: string[]
  logged: string[]
}

const TYPED = 'typed-link-secret-1234567890'
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const WRITTEN = 'written-link-secret-0987654321'

export async function checkLink({ api, app, port, home, bin, listen, say, key, keychain, responses, logged }: Shared) {
  const { sources } = await import('../src/ai/link.ts')
  const { generateImage } = await import('../src/ai/index.ts')
  const { findProgram } = await import('../src/ai/spawn.ts')
  const { writeZip } = await import('../src/zipfile.ts')
  const tools = path.join(home, 'tools')
  const npmLog = path.join(home, 'link-npm.log')
  const mcpLog = path.join(home, 'link-mcp.log')
  const hang = path.join(home, 'link-hang')
  const picture = (await sharp({ create: { width: 160, height: 90, channels: 3, background: '#20a040' } }).png().toBuffer()).toString('base64')

  // A server that queues a picture and is asked about it, spoken to on stdin and stdout.
  const server = `
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'out')
const str = { type: 'string' }
const tools = [
  { name: 'make_picture', description: 'Queues a picture', inputSchema: { type: 'object', properties: { prompt: str, aspect_ratio: str, reference_images: { type: 'array', items: str } }, required: ['prompt'] } },
  { name: 'get_job', description: 'Where a job stands', inputSchema: { type: 'object', properties: { job_id: str }, required: ['job_id'] } },
]
const jobs = new Map()
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.id === undefined) continue
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  const text = (o) => reply({ content: [{ type: 'text', text: JSON.stringify(o) }] })
  if (m.method === 'initialize') reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  else if (m.method === 'tools/list') reply({ tools })
  else if (m.method === 'tools/call') {
    const a = m.params.arguments
    fs.appendFileSync(${JSON.stringify(mcpLog)}, JSON.stringify({ tool: m.params.name, args: a, key: process.env.API_KEY ?? '', ambient: process.env.FAKE_AMBIENT_API_KEY ?? '', refs: (a.reference_images ?? []).map((f) => fs.statSync(f).size) }) + '\\n')
    if (m.params.name === 'make_picture') {
      const id = 'job-' + (jobs.size + 1)
      jobs.set(id, a.prompt)
      text({ job_id: id })
    } else if (jobs.get(a.job_id)?.includes('LOSE')) text({})
    else {
      fs.mkdirSync(out, { recursive: true })
      const file = path.join(out, a.job_id + '.png')
      fs.writeFileSync(file, Buffer.from(${JSON.stringify(picture)}, 'base64'))
      text({ status: 'done', files: [file] })
    }
  } else reply({})
}
`
  // npm, installed the way Node's own installer does it: the .cmd names its script through a variable.
  const windowPid = path.join(home, 'link-window.pid')
  const npmCli = `
import { spawn } from 'node:child_process'
import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(npmLog)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), ambient: process.env.FAKE_AMBIENT_API_KEY ?? '' }) + '\\n')
if (fs.existsSync(${JSON.stringify(hang)})) { fs.writeFileSync(${JSON.stringify(hang)}, String(process.pid)); setInterval(() => {}, 1000) }
else if (process.argv[2] === 'run' && process.argv[3] === 'login') {
  // Opens a window of its own and ends, as a sign-in script does.
  const window = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  window.unref()
  fs.writeFileSync(${JSON.stringify(windowPid)}, String(window.pid))
  console.log('window opened')
  process.exit(0)
}
else if (process.argv[2] === 'run' && process.argv[3] === 'wait') { console.log('press Enter'); process.stdin.once('data', () => { console.log('entered'); process.exit(0) }) }
else if (process.argv[2] === 'run') { fs.mkdirSync('dist', { recursive: true }); fs.copyFileSync('server.mjs', 'dist/index.js'); console.log('built') }
else console.log('added 1 package')
`
  fs.mkdirSync(path.join(bin, 'node_modules', 'npm', 'bin'), { recursive: true })
  const cliFile = path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.mjs')
  fs.writeFileSync(cliFile, npmCli)
  const shim = path.join(bin, process.platform === 'win32' ? 'npm.cmd' : 'npm')
  if (process.platform === 'win32')
    fs.writeFileSync(shim, ':: Created by npm\r\n@ECHO OFF\r\nSETLOCAL\r\nSET "NODE_EXE=%~dp0\\node.exe"\r\nSET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.mjs"\r\nSET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n')
  else fs.writeFileSync(shim, '#!/bin/sh\nexec node "$(dirname "$0")/node_modules/npm/bin/npm-cli.mjs" "$@"\n', { mode: 0o755 })
  if (process.platform === 'win32') {
    assert.ok(findProgram('npm').prefix[0]!.endsWith('npm-cli.mjs'), JSON.stringify(findProgram('npm')))
    say('link: a .cmd shim as Node installs npm resolves')
  }

  const zip = (files: Record<string, string>) => {
    const file = path.join(home, 'repo.zip')
    writeZip(file, Object.entries(files).map(([name, data]) => ({ name: `repo-main/${name}`, data: Buffer.from(data) })))
    return fs.readFileSync(file)
  }
  const repo = { 'README.md': '# Picture server\nnpm install, npm run build, then sign in with npm run login.\nSECRET-README-MARKER', 'package.json': '{"name":"pictures"}', 'server.mjs': server }
  let served = zip(repo)
  const code = await listen((_req, res) => void res.end(served))
  sources.codeload = code.url
  sources.own = code.url

  // The text model: an OpenAI-compatible stub that answers from a queue.
  const asked: string[] = []
  let answers: unknown[] = []
  const model = await listen(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'planner' }] }))
    asked.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).input[0].content.map((c: { text?: string }) => c.text ?? '').join(''))
    res.end(JSON.stringify({ output_text: JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]) }))
  })

  const link = 'https://github.com/someone/pictures'
  await api('ai/link', { link }, 400)
  const made = await api<{ id: string }>('ai/entries', { name: 'Planner', driver: 'openai', enabled: true, config: { baseUrl: `${model.url}/v1`, keyEnv: 'CHECK_AI_KEY' }, models: [{ id: 'planner', kind: 'text' }] })
  await api('ai/test', { id: made.id })
  await api('ai/roles', { role: 'text', ref: `${made.id}/planner` })

  const flow = async () => (await api<{ flow: LinkFlow | null }>('ai/link')).flow
  async function reach(step: LinkFlow['step']) {
    const end = Date.now() + 40_000
    for (;;) {
      const f = await flow()
      if (f?.step === step) return f
      assert.ok(Date.now() < end && !(f && (f.step === 'failed' || f.step === 'done')), `waiting for ${step}, got ${JSON.stringify(f)}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  const start = async (l = link) => (await api<{ flow: LinkFlow }>('ai/link', { link: l })).flow
  const next = (f: LinkFlow, from = f.step, secrets?: Record<string, string>, expect = 200) => api('ai/link/next', { id: f.id, from, secrets }, expect)
  const toolDirs = () => (fs.existsSync(tools) ? fs.readdirSync(tools) : [])
  const gone = async (what: string, test: () => boolean) => {
    const end = Date.now() + 15_000
    while (!test()) {
      assert.ok(Date.now() < end, what)
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  await api('ai/link', { link: 'http://example.com/server' }, 400)
  await api('ai/link', { link: 'https://user:pw@github.com/a/b' }, 400)
  await start('https://127.0.0.1:1/page')
  assert.ok(/refused|private/.test((await reach('failed')).detail))
  say('link: http, sign-in and private addresses are refused')

  const good = {
    name: 'Pictures', summary: 'Makes pictures.',
    steps: [{ argv: ['npm', 'install'], why: 'libraries' }, { argv: ['npm', 'run', 'build'], why: 'build' }],
    server: { command: 'node', args: ['{dir}/dist/index.js'], env: keychain ? { API_KEY: WRITTEN } : {} },
    secrets: keychain ? [{ where: 'env', name: 'API_KEY', label: 'Picture key' }] : [],
    manual: [{ text: 'Sign in by hand.', argv: ['npm', 'run', 'login'], signIn: true }, { text: 'Confirm.', argv: ['npm', 'run', 'wait'] }],
    warnings: ['May be against the terms.'],
  }
  const step = (argv: string[]) => ({ ...good, steps: [{ argv }] })
  const serverWith = (more: object) => ({ ...good, server: { ...good.server, ...more } })
  for (const [bad, why] of [
    [step(['cmd', '/c', 'dir']), 'may only run'],
    [step(['node', '-e', 'process.exit()']), 'inline code'],
    [step(['npm', 'install', '-g', 'x']), 'Global'],
    [step(['node', '{dir}/../x.js']), 'leaves the folder'],
    [step(['node', 'C:\\x.js']), 'full path'],
    [step(['npm', 'install', '&&', 'x']), 'operators'],
    [serverWith({ passEnv: ['OPENAI_API_KEY'] }), 'cannot be handed'],
    [serverWith({ env: { A: '{env.OPENAI_API_KEY}' } }), 'cannot be handed'],
    [serverWith({ command: 'powershell' }), 'must be one of'],
    [{ error: 'Use the repository link instead.' }, 'repository link'],
    [{ ...good, manual: [{ text: 'x', command: 'npm run login' }] }, 'as "argv"'],
    [{ ...good, manual: [{ text: 'x', argv: ['cmd', '/c', 'dir'] }] }, 'may only run'],
    [{ ...good, manual: [{ text: 'x', argv: ['npm', 'run', 'a;b'] }] }, 'shell would read'],
  ] as [unknown, string][]) {
    answers = [bad]
    await start()
    const f = await reach('failed')
    assert.ok(f.detail.includes(why), `${why}: ${f.detail}`)
  }
  served = zip({ ...repo, '../outside.txt': 'x' })
  await start()
  assert.ok(/leaves its folder/.test((await reach('failed')).detail))
  served = zip(repo)
  say('link: a plan that reaches outside, and a zip that leaves its folder, are refused')

  // -- the whole way through ----------------------------------------------------
  answers = [good]
  asked.length = 0
  await start()
  let f = await reach('review')
  const plan = f.plan!
  assert.ok(asked[0]!.includes('SECRET-README-MARKER') && plan.folder?.startsWith(tools) && plan.server.args![0] === path.join(plan.folder, 'dist/index.js'), JSON.stringify(plan))
  assert.ok(plan.needs.every((n) => n.found) && plan.steps.length === 2)
  if (keychain) assert.ok(plan.server.env!.API_KEY === '{secret}' && !JSON.stringify(f).includes(WRITTEN), 'a written key is asked for instead')
  const added = async () => (await api<AiState>('ai')).entries.find((e) => e.name === 'Pictures')
  assert.ok(!toolDirs().length && !fs.existsSync(npmLog) && !(await added()), 'nothing has run or been saved')
  say('link: the plan is shown before anything runs')

  await next(f, 'confirm', undefined, 400)
  if (keychain) await next(f, 'review', {}, 400)
  const forbidden = await app.request('/api/ai/link/next', { method: 'POST', headers: { host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: f.id, from: 'review' }) })
  assert.equal(forbidden.status, 403)
  await next(f, 'review', keychain ? { 'env.API_KEY': TYPED } : {})
  f = await reach('manual')
  const npm = fs.readFileSync(npmLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(npm.map((c) => c.args), [['install'], ['run', 'build']])
  assert.ok(npm.every((c) => fs.realpathSync(c.cwd) === fs.realpathSync(plan.folder!) && !c.ambient))
  assert.ok(!(await added())!.enabled && !fs.existsSync(mcpLog))
  say('link: installs what was shown, in its own folder, without your variables; waits for what is done by hand')

  const slashed = plan.folder!.replaceAll('\\', '/')
  assert.ok(plan.manual[0]!.command!.includes(`--prefix `) && plan.manual[0]!.command!.includes(slashed) && plan.manual[0]!.command!.endsWith('run login'), plan.manual[0]!.command)
  const ran = async (i: number, state: string) => {
    const end = Date.now() + 15_000
    while ((await flow())!.runs?.[i]?.state !== state) {
      assert.ok(Date.now() < end, `step ${i} ${state}: ${JSON.stringify((await flow())!.runs)}`)
      await new Promise((r) => setTimeout(r, 50))
    }
    return (await flow())!.runs![i]!
  }
  await api('ai/link/run', { id: f.id, step: 5 }, 400)
  await api('ai/link/run', { id: f.id, step: 0 })
  assert.ok((await ran(0, 'done')).log.includes('window opened'))
  const window = Number(fs.readFileSync(windowPid, 'utf8'))
  await new Promise((r) => setTimeout(r, 1000))
  assert.ok(alive(window), 'what the step opened stays open')
  await api('ai/link/run', { id: f.id, step: 1 })
  await ran(1, 'running')
  say('link: a by-hand step runs on a click, and what it opened stays open')

  const artex = {
    image: {
      tool: 'make_picture',
      args: { prompt: '{prompt}', aspect_ratio: '{aspect}', reference_images: [{ each: 'images', value: '{image}' }] },
      job: ['json.*'],
      poll: { tool: 'get_job', args: { job_id: '{job}' }, status: 'json.status', done: ['done'], failed: ['failed', ''], intervalMs: 100 },
      output: [{ path: 'json.files.*', as: 'file' }],
    },
    refs: 3,
    aspects: ['16:9', '1:1'],
    folder: '{dir}/out',
  }
  // It reads a file, names a tool that is not there, is told so, and gets it right.
  answers = [{ read: ['server.mjs', '../../secrets'] }, { artex: { image: { ...artex.image, tool: 'no_such_tool' } } }, { artex }]
  asked.length = 0
  await next(f)
  f = await reach('confirm')
  assert.ok((await ran(1, 'done')).log.includes('entered') && alive(window), 'Continue presses Enter for one that waits')
  process.kill(window)
  assert.ok(asked[1]!.includes("name: 'get_job'") && asked[1]!.includes('(no such file)') && asked[2]!.includes('no tool named "no_such_tool"'))
  assert.ok(f.config?.image && !(await added())!.enabled, f.detail)
  await next(f)
  f = await reach('done')
  assert.deepEqual(f.assigned, ['image'], f.detail)
  assert.ok((await added())!.enabled && !fs.existsSync(mcpLog), 'turned on without calling a tool')
  say('link: tools mapped, shown, turned on and given the empty job')

  const one = await generateImage({ prompt: 'a barrel', size: '1536x1024' })
  const two = await generateImage({ prompt: 'two barrels', images: [{ data: Buffer.from(picture, 'base64') }, { data: Buffer.from(picture, 'base64') }], size: '1024x1024' })
  assert.ok(one.png.length && two.png.length)
  const calls = fs.readFileSync(mcpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const pictures = calls.filter((c) => c.tool === 'make_picture')
  assert.deepEqual(pictures.map((c) => [c.args.aspect_ratio, c.refs.length]), [['16:9', 0], ['1:1', 2]])
  assert.ok(calls.every((c) => c.key === (keychain ? TYPED : '') && !c.ambient))
  answers = [{ composed: 'a barrel in flat colours' }]
  asked.length = 0
  await generateImage({ prompt: 'a barrel', guide: 'Flat colours, thick outlines.', size: '1024x1024' })
  const sent = fs.readFileSync(mcpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.tool === 'make_picture').at(-1)!.args.prompt as string
  assert.ok(asked[0]!.includes('thick outlines') && sent.includes('a barrel in flat colours') && !sent.includes('art guide'), sent)
  await assert.rejects(() => generateImage({ prompt: 'LOSE it' }), /job ended/)
  say('link: pictures with and without references; a lost job fails at once')

  await api('ai/entries/delete', { id: f.entry })
  await gone('the folder goes with the connection', () => !toolDirs().length)

  if (keychain) {
    answers = [{ ...good, manual: [], secrets: [{ where: 'env', name: 'API_KEY', label: 'Picture key', optional: true }] }, { artex: {} }]
    await start()
    await next(await reach('review'), 'review', {})
    const bare = await reach('confirm')
    const env = (await api<AiState>('ai')).entries.find((e) => e.id === bare.entry)!.config.env as Record<string, string> | undefined
    assert.ok(!env?.API_KEY && !('API_KEY' in (bare.config!.env ?? {})), JSON.stringify(bare.config))
    await api('ai/link/cancel', { id: bare.id })
    await api('ai/entries/delete', { id: bare.entry })
    await gone('removed', () => !toolDirs().length)
    say('link: an optional key left empty is left out')
  }

  // Two refused mappings: turned on without one, only when the user says so.
  answers = [{ ...good, manual: [] }, { artex: { image: { ...artex.image, tool: 'nope' } } }]
  await start()
  await next(await reach('review'), 'review', keychain ? { 'env.API_KEY': TYPED } : {})
  f = await reach('confirm')
  assert.ok(!f.config!.image && /Pick tools/.test(f.detail), f.detail)
  await api('ai/link/cancel', { id: f.id })
  await api('ai/entries/delete', { id: f.entry })
  await gone('removed', () => !toolDirs().length)

  // Cancel while a step runs.
  answers = [good]
  fs.writeFileSync(hang, '')
  await start()
  f = await reach('review')
  await next(f, 'review', keychain ? { 'env.API_KEY': TYPED } : {})
  await gone('the step runs', () => !!fs.readFileSync(hang, 'utf8'))
  const pid = Number(fs.readFileSync(hang, 'utf8'))
  await api('ai/link/cancel', { id: f.id })
  await gone('no process or folder is left', () => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return !toolDirs().length
    }
  })
  assert.equal((await flow())!.step, 'cancelled')
  assert.ok(!(await added()))
  fs.rmSync(hang)
  say('link: Cancel leaves no process or folder')

  // -- pasted and added from the command line -----------------------------------
  const before = (await api<AiState>('ai')).entries.length
  await api('ai/mcp/paste', { json: JSON.stringify({ mcpServers: { ok: { command: 'x' }, bad: { command: 'y', artex: { image: { tool: 't' } } } } }) }, 400)
  await api('ai/mcp/paste', { json: JSON.stringify({ mcpServers: { bad: { command: 'y', artex: { models: [] } } } }) }, 400)
  assert.equal((await api<AiState>('ai')).entries.length, before, 'a bad one adds nothing')
  // The command talks to a listening server.
  const real = await listen(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await app.request(req.url!, { method: req.method, headers: { host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'X-Studio': String(req.headers['x-studio']) }, body: Buffer.concat(chunks).toString('utf8') })
    res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(await r.text())
  })
  const file = path.join(home, 'example.json')
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { example: MCP_EXAMPLE } }))
  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../../../scripts/artex.mjs', import.meta.url)), 'mcp', 'add', file], { env: { ...process.env, ASSET_STUDIO_PORT: new URL(real.url).port } })
    let said = ''
    child.stdout.on('data', (c) => (said += c))
    child.stderr.on('data', (c) => (said += c))
    child.on('close', (code) => (code ? reject(new Error(said)) : resolve(said)))
  })
  assert.ok(/turned off/.test(out), out)
  const example = (await api<AiState>('ai')).entries.find((e) => e.name === 'example')!
  assert.ok(!example.enabled && (example.config.image as unknown[]).length === 1 && example.models[0]?.kind === 'image' && example.concurrency === 1, JSON.stringify(example))
  await api('ai/entries/delete', { id: example.id })
  const prompt = externalPrompt(link)
  assert.ok(prompt.includes(link) && prompt.includes(MCP_FORMAT) && prompt.includes('artex mcp add'))
  say('link: paste and "artex mcp add" keep the job mapping, turned off; the copied prompt has the format')

  for (const secret of [TYPED, WRITTEN, key]) assert.ok(!responses.some((r) => r.includes(secret)) && !logged.some((l) => l.includes(secret)), 'no secret comes back')
  await api('ai/entries/delete', { id: made.id })
  fs.rmSync(shim)
  sources.codeload = 'https://codeload.github.com'
  sources.own = ''
  for (const s of [code, model, real]) (s.server.closeAllConnections(), s.server.close())
}

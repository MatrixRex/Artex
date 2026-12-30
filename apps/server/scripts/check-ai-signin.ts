/** Checks the one-click set-up (ai/signin.ts) with a fake CLI that has to be "installed" first: no real sign-in or
 *  installer is run. Called by check-ai.ts. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import type { AiState, SignInFlow } from '@studio/core'
import type { Preset } from '../src/ai/presets.ts'

interface Shared {
  api: <T = any>(route: string, body?: unknown, expect?: number) => Promise<T>
  app: { request: (path: string, init: RequestInit) => Response | Promise<Response> }
  port: number
  home: string
  /** The fake CLI's script. */
  cli: string
  listen: (h: http.RequestListener) => Promise<{ server: http.Server; url: string }>
  say: (s: string) => void
  base: string
  key: string
  keychain: boolean
  responses: string[]
  logged: string[]
}

export async function checkSignIn({ api, app, port, home, cli, listen, say, base, key, keychain, responses, logged }: Shared) {
  const { AI_PRESETS } = await import('../src/ai/presets.ts')
  const state = path.join(home, 'signin.json')
  const log = path.join(home, 'signin.log')
  const late = path.join(home, 'late')
  const setState = (s: { in?: boolean; mode?: string }) => fs.writeFileSync(state, JSON.stringify(s))
  const readState = () => JSON.parse(fs.readFileSync(state, 'utf8')) as { in?: boolean; mode?: string }
  const ran = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
  const callFolders = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('artex-cli-')).sort()
  const before = callFolders()
  setState({})
  // The picture the fake CLI "makes".
  await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#2040c0' } }).png().toFile(path.join(home, 'fake.png'))

  // The installer puts the fake CLI in a folder that is not on PATH, the way vendors' installers do.
  const installScript = `
import fs from 'node:fs'
import path from 'node:path'
const dir = ${JSON.stringify(late)}
fs.mkdirSync(path.join(dir, 'node_modules', 'fake'), { recursive: true })
fs.copyFileSync(${JSON.stringify(cli)}, path.join(dir, 'node_modules', 'fake', 'cli.mjs'))
if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'late-ai.cmd'), '@ECHO off\\r\\nSET "_prog=node"\\r\\n"%_prog%"  "%dp0%\\\\node_modules\\\\fake\\\\cli.mjs" %*\\r\\n')
else fs.writeFileSync(path.join(dir, 'late-ai'), '#!/bin/sh\\nexec node "$(dirname "$0")/node_modules/fake/cli.mjs" "$@"\\n', { mode: 0o755 })
`
  const scripts = await listen((_req, res) => void res.end(installScript))
  process.env.FAKE_STATE = state
  process.env.FAKE_LOG = log
  process.env.FAKE_LATE = late
  const installer = { script: `${scripts.url}/install.mjs`, run: [process.execPath, '{script}'] }
  const url = 'https://login\\.example\\.test/\\S+'
  AI_PRESETS.push(
    {
      id: 'fakein', driver: 'cli', name: 'Fake sign-in', preset: 'fakein', enabled: false, concurrency: 2, button: 'Sign in to Fake',
      models: [{ id: 'default', kind: 'text' }, { id: 'draw', kind: 'image' }],
      install: { page: 'https://example.test/install', win32: installer, posix: installer },
      config: {
        command: 'late-ai',
        folders: ['{env.FAKE_LATE}'],
        passEnv: ['FAKE_STATE', 'FAKE_LOG', 'FAKE_STORE', 'FAKE_LATE'],
        ask: { args: ['ask'], stdin: '{prompt}', output: [{ from: 'jsonl', match: { type: 'message' }, path: 'text' }], refs: 4 },
        image: { args: ['image'], stdin: '{prompt}', session: { from: 'jsonl', match: { type: 'start' }, path: 'id' }, output: [{ from: 'files', dir: '{env.FAKE_STORE}/{session}' }], refs: 4 },
        signIn: { args: ['status'], ok: 'logged in', no: 'not logged in', account: 'Logged in as (\\S+)' },
        login: [
          { name: 'Browser', args: ['signin'], url, paste: true },
          { name: 'Device', args: ['signin', '--device'], url, code: 'code:\\s*([A-Z0-9]+-[A-Z0-9]+)' },
          { name: 'Slow', args: ['signin', '--hang'], url, timeout: 2 },
        ],
        logout: { args: ['signout'] },
      },
    } as Preset,
    { id: 'fakekey', driver: 'openai', name: 'Fake key', preset: 'fakekey', enabled: false, concurrency: 2, keyPage: 'https://example.test/keys', config: { baseUrl: base }, models: [{ id: 'stub-chat', kind: 'text' }] },
  )

  const flow = async () => (await api<{ flow: SignInFlow | null }>('ai/signin')).flow
  async function reach(step: SignInFlow['step'], also: (f: SignInFlow) => boolean = () => true) {
    const end = Date.now() + 40_000
    for (;;) {
      const f = await flow()
      if (f?.step === step && also(f)) return f
      assert.ok(Date.now() < end && !(f && (f.step === 'failed' || f.step === 'done') && f.step !== step), `waiting for ${step}, got ${JSON.stringify(f)}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  const start = async (o: object) => (await api<{ flow: SignInFlow }>('ai/signin', o)).flow
  const entryOf = async () => (await api<AiState>('ai')).entries.find((e) => e.preset === 'fakein')

  // -- not installed: nothing runs until asked ---------------------------------
  await start({ preset: 'fakein' })
  let f = await reach('missing')
  assert.ok(f.install?.script?.endsWith('install.mjs') && f.install.run?.includes('{script}'))
  assert.ok(!fs.existsSync(late) && !(await entryOf()), 'nothing installed or added')
  say('sign-in: a missing program is only installed on request')

  // -- install, sign in with a pasted code --------------------------------------
  await start({ preset: 'fakein', install: true })
  f = await reach('waiting', (x) => !!x.url)
  assert.equal(f.url, 'https://login.example.test/authorize?part=two', 'whole, from two writes, and no foreign or http address')
  assert.ok(f.paste)
  await api('ai/signin/code', { id: f.id, code: 'two words' }, 400)
  await api('ai/signin/code', { id: f.id, code: 'WRONG-code-123' })
  f = await reach('failed')
  assert.ok(f.detail.includes('bad code') && !f.detail.includes('http') && f.manual?.includes('signin'), JSON.stringify(f))
  assert.ok(!(await entryOf()), 'no connection for a failed sign-in')
  await start({ preset: 'fakein' })
  f = await reach('waiting', (x) => !!x.url)
  await api('ai/signin/code', { id: f.id, code: 'GOOD-code-456' })
  f = await reach('done')
  assert.equal(f.account, 'someone@example.test')
  assert.deepEqual(f.assigned, ['text', 'image'], f.detail)
  let e = (await entryOf())!
  assert.ok(e.enabled && e.test?.ok && e.test.kinds?.includes('image'))
  assert.ok(!ran().includes('ask') && !ran().includes('image'), 'connecting calls no model')
  say('sign-in: installed, signed in with a code, checked, turned on and given the jobs')

  // -- signed in already: no login, no second test, assignments kept -------------
  await api('ai/roles', { role: 'image', ref: '' })
  let from = ran().length
  await start({ preset: 'fakein' })
  f = await reach('done')
  assert.deepEqual(f.assigned, ['image'])
  assert.deepEqual(ran().slice(from), ['status'])
  // A status check that fails must never lead to a sign-in, which could drop the one there is.
  setState({ mode: 'crash' })
  from = ran().length
  await start({ entry: e.id })
  f = await reach('failed')
  assert.ok(/could not tell/.test(f.detail), f.detail)
  assert.deepEqual(ran().slice(from), ['status'])
  say('sign-in: signed in is left alone; an unclear answer starts nothing')

  // -- a device code, cancel, timeout --------------------------------------------
  setState({})
  await start({ entry: e.id, way: 1 })
  f = await reach('waiting', (x) => !!x.code)
  assert.equal(f.code, 'WXYZ-98765')
  await reach('done')
  setState({ mode: 'hang' })
  await start({ entry: e.id })
  f = await reach('waiting', (x) => !!x.url)
  await api('ai/signin/cancel', { id: f.id })
  assert.equal((await flow())!.step, 'cancelled')
  await api('ai/signin/cancel', { id: f.id })
  assert.equal(await flow(), null, 'closing a finished one clears it')
  await start({ entry: e.id, way: 2 })
  f = await reach('failed')
  assert.ok(/in time/.test(f.detail), f.detail)
  say('sign-in: device code, cancel and timeout')

  // -- switch account; "Test responses" -------------------------------------------
  setState({ in: true })
  from = ran().length
  await start({ entry: e.id, way: 1, switch: true })
  f = await reach('done')
  assert.deepEqual(ran().slice(from), ['status', 'signout', 'signin --device', 'status', 'status'])
  say('sign-in: switching accounts')
  // Nothing answers: the failure is told and the connection stays as it was.
  setState({ in: true, mode: 'mute' })
  from = ran().length
  const tried = (await api<{ result: { ok: boolean; detail: string } }>('ai/test', { id: e.id, spend: true })).result
  assert.ok(!tried.ok && /kept as it was/.test(tried.detail), tried.detail)
  assert.ok(ran().slice(from).includes('ask') && ran().slice(from).includes('image'))
  e = (await entryOf())!
  assert.ok(e.test?.ok && e.test.kinds?.includes('image'), JSON.stringify(e.test))
  setState({ in: true })
  const answered = (await api<{ result: { ok: boolean; detail: string; caps: { size: string } } }>('ai/test', { id: e.id, spend: true })).result
  assert.ok(answered.ok && answered.caps.size === 'aspect', answered.detail)
  say('sign-in: "Test responses" measures, and a failed one takes nothing away')

  await api('ai/signout', { entry: e.id })
  assert.equal(readState().in, false)
  assert.ok(!(await api<AiState>('ai')).status.text.ready, 'signed out: it does no job')
  const end = Date.now() + 10_000
  while (callFolders().join() !== before.join() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(callFolders(), before, 'no folder is left')
  await api('ai/entries/delete', { id: e.id })
  say('sign-out')

  // -- an API by its key ----------------------------------------------------------
  if (keychain) {
    await api('ai/signin/key', { preset: 'fakekey', key: 'sk-wrong-000000000000' })
    f = await reach('failed')
    await api('ai/signin/key', { preset: 'fakekey', key })
    f = await reach('done')
    assert.deepEqual(f.assigned, ['text'])
    await api('ai/entries/delete', { id: f.entry! })
  } else await api('ai/signin/key', { preset: 'fakekey', key }, 400)
  const forbidden = await app.request('/api/ai/signin', { method: 'POST', headers: { host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' }, body: '{"preset":"fakein"}' })
  assert.equal(forbidden.status, 403)
  for (const secret of ['GOOD-code-456', 'WRONG-code-123', 'sk-wrong-000000000000']) assert.ok(!responses.some((r) => r.includes(secret)) && !logged.some((l) => l.includes(secret)), 'no code or key comes back')
  say(keychain ? 'sign-in: an API connected by its key' : 'sign-in: without a keychain no key is taken')

  AI_PRESETS.splice(AI_PRESETS.length - 2, 2)
  scripts.server.close()
}

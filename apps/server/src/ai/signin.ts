/** One-click set-up of a connection: find the program (install it when asked), sign it in with its own command,
 *  test it, turn it on and give it the jobs nothing does yet. Which commands and what they print is all in the
 *  connection's settings and its preset. One set-up at a time, held in memory; the dialog asks how it stands. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SIGN_IN_BUSY, type CliConfig, type CliLogin, type Entry, type SignInFlow, type SignInStep } from '@studio/core'
import { installed, logout, signedIn, startLogin, stripAnsi } from './drivers/cli.ts'
import { testEntry } from './index.ts'
import { download } from './net.ts'
import { AI_PRESETS, type Installer, type Preset } from './presets.ts'
import { assignEmpty, clearTests, connect, draftOf, setEntryKey, testOf } from './registry.ts'
import { StoppedError, withSignal } from './run.ts'
import { hide, keychainAvailable, redact } from './secrets.ts'
import { childEnv, findProgram, runProgram } from './spawn.ts'

const MAX_SCRIPT = 2 * 1024 * 1024
const MAX_SAID = 64 * 1024

interface Run {
  view: SignInFlow
  /** Ends the whole set-up. */
  abort: AbortController
  /** Where a pasted code goes. */
  write?: (line: string) => void
}

let run: Run | null = null

const busy = (r: Run) => SIGN_IN_BUSY.includes(r.view.step)

export const currentFlow = (): SignInFlow | null => (run ? { ...run.view } : null)

function set(r: Run, step: SignInStep, more: Partial<SignInFlow> = {}) {
  // Once cancelled it stays so, whatever the work it left behind still says.
  if (r.abort.signal.aborted && step !== 'cancelled') return
  r.view = { ...r.view, detail: '', url: undefined, code: undefined, paste: undefined, opens: undefined, install: undefined, manual: undefined, ...more, step, since: Date.now() }
}

/** Replace whatever set-up there was with a new one doing `work`. */
function begin(view: Pick<SignInFlow, 'preset' | 'entry' | 'name' | 'ways' | 'way'>, work: (r: Run) => Promise<void>): SignInFlow {
  if (run && busy(run)) run.abort.abort()
  const r: Run = { view: { id: crypto.randomUUID(), step: 'checking', detail: '', since: Date.now(), ...view }, abort: new AbortController() }
  run = r
  void withSignal(r.abort.signal, () => work(r)).catch((e: Error) => {
    if (e instanceof StoppedError) set(r, r.abort.signal.aborted ? 'cancelled' : 'failed', { detail: e.message })
    else set(r, 'failed', { detail: redact(e.message).slice(0, 600) })
  })
  return { ...r.view }
}

const mine = (id: string) => {
  if (run?.view.id !== id) throw new Error('That sign-in is over')
  return run
}

export function cancelFlow(id: string): SignInFlow | null {
  if (run?.view.id !== id) return currentFlow()
  if (!busy(run)) run = null
  else {
    run.abort.abort()
    set(run, 'cancelled')
  }
  return currentFlow()
}

export function sendCode(id: string, code: string): SignInFlow | null {
  const r = mine(id)
  if (r.view.step !== 'waiting' || !r.write) throw new Error('No code is being asked for')
  // Not echoed back: it signs in.
  if (!/^\S{1,4096}$/.test(code.trim())) throw new Error('Paste the whole code, with no spaces')
  hide(code.trim())
  r.write(`${code.trim()}\n`)
  return currentFlow()
}

export interface Start {
  preset?: string
  entry?: string
  /** Install the program first: only on the user's click. */
  install?: boolean
  /** Which way of signing in. */
  way?: number
  /** Sign out first, to use another account. */
  switch?: boolean
}

export function startFlow(o: Start): SignInFlow {
  const draft = draftOf({ preset: o.preset, entry: o.entry })
  const e = draft.entry
  if (e.driver !== 'cli') throw new Error('Only a command-line connection is signed in')
  const config = e.config as unknown as CliConfig
  const preset = AI_PRESETS.find((p) => p.id === e.preset)
  const way = Math.max(0, Math.min((config.login?.length ?? 1) - 1, Math.round(Number(o.way) || 0)))
  const view = { preset: preset?.id, entry: draft.saved ? e.id : undefined, name: e.name, ways: config.login?.map((l) => l.name) ?? [], way }
  return begin(view, (r) => signIn(r, o, draft, preset))
}

const manualOf = (c: CliConfig, preset: Preset | undefined, way: number) =>
  preset?.manual ?? [c.command, ...(c.login?.[way]?.args ?? [])].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')

async function signIn(r: Run, o: Start, draft: ReturnType<typeof draftOf>, preset: Preset | undefined) {
  const e = draft.entry
  const config = e.config as unknown as CliConfig
  if (!installed(e)) {
    const installer = preset?.install?.[process.platform === 'win32' ? 'win32' : 'posix']
    const info = preset?.install && { page: preset.install.page, ...(installer ? { script: installer.script, run: installer.run.join(' ') } : {}) }
    if (!o.install || !installer) return set(r, 'missing', { install: info, detail: `"${config.command}" is not installed` })
    set(r, 'installing')
    await install(installer, r.abort.signal)
    if (!installed(e)) return set(r, 'failed', { detail: `The installer ran, but "${config.command}" was not found. Restart Artex, then try again.`, install: info })
  }

  const manual = manualOf(config, preset, r.view.way)
  let state: Awaited<ReturnType<typeof signedIn>>
  try {
    set(r, 'checking')
    state = await signedIn(e)
  } catch (err) {
    if (err instanceof StoppedError) throw err
    return set(r, 'failed', { detail: (err as Error).message, manual })
  }
  let fresh = false
  if (!state.ok || o.switch) {
    const login = config.login?.[r.view.way]
    if (!login) return set(r, 'manual', { manual, detail: 'Sign it in from a terminal, then press Check again.' })
    if (o.switch && state.ok) await logout(e)
    if (!(await waitForLogin(r, e, login, manual))) return
    set(r, 'verifying')
    state = await signedIn(e)
    if (!state.ok) return set(r, 'failed', { detail: 'The sign-in ended, but it still says it is not signed in.', manual })
    fresh = true
  }
  r.view.account = state.account
  r.abort.signal.throwIfAborted()
  const id = connect(draft)
  await finish(r, id, fresh)
}

/** Runs the sign-in command until it ends, showing the address and code it prints. */
async function waitForLogin(r: Run, e: Entry, login: CliLogin, manual: string): Promise<boolean> {
  r.abort.signal.throwIfAborted()
  const { child, stop, cleanup } = startLogin(e, r.view.way)
  const said = { out: '', err: '' }
  const shown: Partial<SignInFlow> = { paste: login.paste, opens: login.opens }
  set(r, 'waiting', shown)
  const read = () => {
    for (const raw of [said.out, said.err]) {
      const text = stripAnsi(raw)
      // Only up to the last space: what is still arriving is not shown.
      const whole = text.slice(0, text.search(/\S*$/))
      const url = shown.url ? undefined : new RegExp(login.url).exec(whole)?.[0]
      if (url?.startsWith('https://') && URL.canParse(url)) shown.url = url
      const code = login.code && !shown.code ? new RegExp(login.code, 'i').exec(whole)?.[1] : undefined
      if (code) shown.code = code
    }
    if (r.view.step === 'waiting') r.view = { ...r.view, ...shown }
  }
  const take = (to: 'out' | 'err') => (chunk: Buffer) => {
    said[to] = (said[to] + chunk.toString('utf8')).slice(-MAX_SAID)
    read()
  }
  child.stdout!.on('data', take('out'))
  child.stderr!.on('data', take('err'))
  child.stdin!.on('error', () => {})
  r.write = (line) => void child.stdin!.write(line)

  let late = false
  const timer = setTimeout(
    () => {
      late = true
      stop()
    },
    (login.timeout ?? 600) * 1000,
  )
  r.abort.signal.addEventListener('abort', stop, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', (err) => reject(new Error(`Could not start it: ${err.message}`)))
      // Not 'close': a browser it started may hold the pipes open long after.
      child.on('exit', (c) => setTimeout(() => resolve(c), 300))
    })
    if (r.abort.signal.aborted) throw new StoppedError()
    if (late) {
      set(r, 'failed', { detail: 'Nobody signed in in time.', manual })
      return false
    }
    if (code !== 0) {
      const why = redact(stripAnsi(`${said.out}\n${said.err}`)).replace(/https?:\/\/\S+/g, '…').trim().slice(-400)
      set(r, 'failed', { detail: why || 'The sign-in command failed and said nothing.', manual })
      return false
    }
    return true
  } finally {
    clearTimeout(timer)
    r.abort.signal.removeEventListener('abort', stop)
    r.write = undefined
    child.stdout!.destroy()
    child.stderr!.destroy()
    child.stdin!.destroy()
    cleanup()
  }
}

async function install(installer: Installer, signal: AbortSignal) {
  const url = new URL(installer.script)
  // A script of this computer's own (the checks) is the one address that need not be public https.
  const local = url.hostname === '127.0.0.1'
  const script = await download(url.href, local ? { origin: url.origin, headers: {} } : null)
  if (!script.length || script.length > MAX_SCRIPT || script.subarray(0, 512).toString('utf8').trimStart().startsWith('<'))
    throw new Error('What the install address sent is not a script')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-'))
  try {
    const file = path.join(work, path.basename(url.pathname).replace(/[^\w.-]/g, '') || 'install')
    fs.writeFileSync(file, script)
    const [command, ...args] = installer.run.map((a) => (a === '{script}' ? file : a))
    const ran = await runProgram(findProgram(command!), args, { cwd: work, env: childEnv([], installer.env), signal, timeoutMs: 15 * 60_000 })
    if (ran.killed === 'stop') throw new StoppedError()
    if (ran.killed || ran.code !== 0) throw new Error(`The installer failed: ${stripAnsi(ran.stderr || ran.stdout).trim().slice(-400) || 'it said nothing'}`)
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** Test the saved connection (unless it passed and nothing changed) and give it the empty jobs. */
async function finish(r: Run, id: string, fresh: boolean) {
  r.view.entry = id
  let result = testOf(id)
  if (fresh || !result?.ok) {
    set(r, 'testing')
    result = await testEntry(id)
    r.abort.signal.throwIfAborted()
  }
  if (!result.ok) return set(r, 'failed', { detail: result.detail })
  const assigned = assignEmpty(id)
  set(r, 'done', { detail: result.detail, assigned })
}

/** An API set up by its key: saved to the preset's connection, tested, given the empty jobs. */
export function connectKey(presetId: string, key: string): SignInFlow {
  const preset = AI_PRESETS.find((p) => p.id === presetId)
  if (!preset?.keyPage) throw new Error('No such preset')
  if (!key || /\s/.test(key) || key.length > 4096) throw new Error('Paste the whole key, with no spaces')
  if (!keychainAvailable()) throw new Error('This computer has no keychain to keep a key in: set the connection up by hand with an environment variable')
  hide(key)
  return begin({ preset: preset.id, name: preset.name, ways: [], way: 0 }, async (r) => {
    const id = connect(draftOf({ preset: preset.id }))
    setEntryKey(id, key)
    await finish(r, id, true)
  })
}

/** Signs the tool out, everywhere on this computer. */
export async function signOut(entry: string) {
  const { entry: e } = draftOf({ entry })
  if (e.driver !== 'cli') throw new Error('Only a command-line connection is signed out')
  if (run && busy(run) && run.view.entry === entry) cancelFlow(run.view.id)
  await logout(e)
  clearTests(entry)
}

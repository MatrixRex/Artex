/** Running another program for a CLI connection: found on PATH without a shell (Windows .cmd shims resolve to what
 *  they start), with a minimal environment, and killed with everything it started. */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const WIN = process.platform === 'win32'
const MAX_OUTPUT = 64 * 1024 * 1024

let loginPath: string | null = null

/** PATH, on Mac with what the login shell adds (an app started from the Finder has a bare one). */
function searchPath() {
  const own = process.env.PATH ?? ''
  if (process.platform !== 'darwin') return own
  if (loginPath === null) {
    try {
      const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "\\n__PATH__%s\\n" "$PATH"'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] })
      loginPath = /__PATH__(.*)/.exec(out)?.[1] ?? ''
    } catch {
      loginPath = ''
    }
  }
  return [own, loginPath].filter(Boolean).join(path.delimiter)
}

const isFile = (f: string) => {
  try {
    return fs.statSync(f).isFile()
  } catch {
    return false
  }
}

const EXTENSIONS = ['.exe', '.com', '.cmd', '.bat']

function locate(command: string, folders: string[] = []): string | null {
  // On Windows a name without an extension is not a program (npm puts a sh script of that name beside its .cmd).
  const withExt = (f: string) => (!WIN ? [f] : EXTENSIONS.includes(path.extname(f).toLowerCase()) ? [f] : [...EXTENSIONS.map((e) => f + e), ...(/\.[cm]?js$/i.test(f) ? [f] : [])])
  if (/[\\/]/.test(command)) return path.isAbsolute(command) ? (withExt(command).find(isFile) ?? null) : null
  for (const dir of [...searchPath().split(path.delimiter), ...folders]) {
    if (!dir) continue
    const found = withExt(path.join(dir.replace(/^"|"$/g, ''), command)).find(isFile)
    if (found) return found
  }
  return null
}

export interface Program {
  file: string
  /** Arguments before the call's own. */
  prefix: string[]
  env: Record<string, string>
}

function withNode(script: string, beside: string): Program {
  const own = path.join(beside, WIN ? 'node.exe' : 'node')
  const node = isFile(own) ? own : locate('node')
  // No Node installed: the app's own runtime can run the script.
  return node ? { file: node, prefix: [script], env: {} } : { file: process.execPath, prefix: [script], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

/** A .cmd shim (npm, pnpm, yarn) cannot be started without a shell: run what it starts instead. */
function fromShim(shim: string): Program {
  const dir = path.dirname(shim)
  let target = ''
  // npm's own shims name the script through a variable: SET "NPM_CLI_JS=%~dp0\…". The first one is the plain case.
  const vars = new Map<string, string>()
  for (const line of fs.readFileSync(shim, 'utf8').split(/\r?\n/)) {
    const set = /^\s*SET "(\w+)=%(?:~dp0|dp0%)\\?([^"%]+)"/i.exec(line)
    if (set && !vars.has(set[1]!)) vars.set(set[1]!, set[2]!)
    if (!line.includes('%*')) continue
    for (const m of line.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+)"|"%(\w+)%"/g)) {
      const named = m[1] ?? vars.get(m[2]!)
      if (named && !/^node(\.exe)?$/i.test(named)) target = path.resolve(dir, named)
    }
  }
  if (!target || !isFile(target)) throw new Error(`${shim} is a script Artex cannot run without a shell: give the program it starts instead`)
  if (/\.(exe|com)$/i.test(target)) return { file: target, prefix: [], env: {} }
  if (/\.(cmd|bat|ps1)$/i.test(target)) throw new Error(`${shim} starts another script: give the program itself instead`)
  return withNode(target, dir)
}

/** `folders`: looked in after PATH. */
export function findProgram(command: string, folders: string[] = []): Program {
  const file = locate(command, folders)
  if (!file) throw new Error(`"${command}" was not found: install it, or give its full path`)
  if (WIN && /\.(cmd|bat)$/i.test(file)) return fromShim(file)
  if (WIN && /\.[cm]?js$/i.test(file)) return withNode(file, path.dirname(file))
  return { file, prefix: [], env: {} }
}

/** What a program needs to run at all; nothing here holds a key. */
const BASE = [
  'PATH', 'PATHEXT', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'TMP', 'TEMP', 'TMPDIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMPUTERNAME', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE', 'SSL_CERT_DIR',
]

export function childEnv(pass: string[] = [], set: Record<string, string> = {}): Record<string, string> {
  // Names are matched without case: Windows says "Path".
  const allowed = new Set([...BASE, ...pass].map((n) => n.toUpperCase()))
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    const up = name.toUpperCase()
    if (value !== undefined && (allowed.has(up) || up.startsWith('LC_') || up.startsWith('XDG_'))) env[name] = value
  }
  if (process.platform === 'darwin') env.PATH = searchPath()
  return { ...env, ...set }
}

const live = new Set<ChildProcess>()

function killTree(child: ChildProcess) {
  if (!child.pid) return
  if (WIN) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

process.on('exit', () => live.forEach(killTree))

/** A program that stays running (an MCP server): killed with everything it started, at the latest when Artex ends. */
export function startProgram(program: Program, args: string[], o: { cwd: string; env: Record<string, string> }): ChildProcess {
  const child = spawn(program.file, [...program.prefix, ...args], { cwd: o.cwd, env: { ...o.env, ...program.env }, shell: false, windowsHide: true, detached: !WIN, stdio: ['pipe', 'pipe', 'pipe'] })
  live.add(child)
  child.on('close', () => live.delete(child))
  return child
}

const opened = new Map<ChildProcess, string>()

/** A step the user asked to run, such as a sign-in: what it opens (a browser to sign in to) is theirs to close, so
 *  nothing ends it by itself, not even Artex closing on Windows beyond the program itself. Its input stays open, and
 *  `enter` presses Enter for one that waits for that. */
export function openProgram(program: Program, args: string[], o: { cwd: string; env: Record<string, string>; onOutput: (chunk: Buffer) => void; onEnd: (ok: boolean, why?: string) => void }) {
  const child = spawn(program.file, [...program.prefix, ...args], { cwd: o.cwd, env: { ...o.env, ...program.env }, shell: false, windowsHide: true, detached: !WIN, stdio: ['pipe', 'pipe', 'pipe'] })
  opened.set(child, path.resolve(o.cwd))
  child.stdout!.on('data', o.onOutput)
  child.stderr!.on('data', o.onOutput)
  child.stdin!.on('error', () => {})
  child.on('error', (e) => {
    opened.delete(child)
    o.onEnd(false, e.message)
  })
  // Not 'close': what it opened may hold the pipes. The pause lets its last words arrive.
  child.on('exit', (code) => setTimeout(() => (opened.delete(child), o.onEnd(code === 0)), 300))
  return { enter: () => void (child.exitCode === null && child.stdin!.writable && child.stdin!.write('\n')) }
}

/** Ends the steps still running in a folder that is about to be removed. */
export function stopOpened(dir: string) {
  const root = path.resolve(dir)
  for (const [child, cwd] of opened) if (cwd === root || cwd.startsWith(root + path.sep)) killTree(child)
}

/** `tree: false`: only the program itself, not what it started (a browser it opened stays). */
export function stopProgram(child: ChildProcess, tree = true) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (tree) killTree(child)
  else child.kill()
}

export interface Ran {
  code: number | null
  stdout: string
  stderr: string
  /** Why it did not end by itself. */
  killed?: 'stop' | 'timeout' | 'output'
}

export function runProgram(program: Program, args: string[], o: { cwd: string; env: Record<string, string>; stdin?: string; signal?: AbortSignal; timeoutMs: number; onOutput?: (chunk: Buffer) => void }): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const all = [...program.prefix, ...args]
    // Windows has one command line, at most 32,767 characters.
    if (WIN && all.reduce((n, a) => n + a.length + 3, program.file.length) > 32_000)
      return reject(new Error('The command line is too long for Windows: this connection should send the prompt on stdin'))
    if (o.signal?.aborted) return resolve({ code: null, stdout: '', stderr: '', killed: 'stop' })
    const child = spawn(program.file, all, { cwd: o.cwd, env: { ...o.env, ...program.env }, shell: false, windowsHide: true, detached: !WIN, stdio: ['pipe', 'pipe', 'pipe'] })
    live.add(child)
    const out: Buffer[] = [], err: Buffer[] = []
    let size = 0
    let killed: Ran['killed']
    let drain: NodeJS.Timeout | undefined
    const kill = (why: NonNullable<Ran['killed']>) => {
      if (killed) return
      killed = why
      killTree(child)
    }
    const stop = () => kill('stop')
    const timer = setTimeout(() => kill('timeout'), o.timeoutMs)
    o.signal?.addEventListener('abort', stop, { once: true })
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length
      o.onOutput?.(chunk)
      if (size > MAX_OUTPUT) kill('output')
      else into.push(chunk)
    }
    const done = () => {
      clearTimeout(timer)
      clearTimeout(drain)
      o.signal?.removeEventListener('abort', stop)
      live.delete(child)
    }
    child.stdout!.on('data', take(out))
    child.stderr!.on('data', take(err))
    child.on('error', (e) => {
      done()
      reject(new Error(`Could not start ${program.file}: ${e.message}`))
    })
    // Something it started may hold the pipes open after it ends.
    child.on('exit', () => {
      drain = setTimeout(() => {
        killTree(child)
        child.stdout!.destroy()
        child.stderr!.destroy()
      }, 3000)
    })
    child.on('close', (code) => {
      done()
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), killed })
    })
    child.stdin!.on('error', () => {})
    child.stdin!.end(o.stdin ?? '')
  })
}

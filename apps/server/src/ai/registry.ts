/** The connections (library.db), their keys and test results, and which model does each role. Only the library holds
 *  them: a project or .artex file can never add or enable one. */
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_MODEL, ROLE_FALLBACK, ROLE_KIND, ROLES, parseModelRef,
  type CliArg, type CliCall, type CliConfig, type CliLogin, type CliPick, type Entry, type HttpCall, type HttpConfig, type McpCall, type McpConfig, type ModelDef,
  type ModelRef, type PollSpec, type ResultPick, type Role, type RoleStatus, type TestResult, type ToolPermission,
} from '@studio/core'
import { json } from '../db.ts'
import { getSettings, lib, setSettings } from '../library.ts'
import { TOOLS_DIR, within } from '../paths.ts'
import { AI_PRESETS } from './presets.ts'
import { deleteSecrets, getSecret, hide, setSecret } from './secrets.ts'
import { stopOpened } from './spawn.ts'

/** Ids only their preset may take: keys saved before the connection existed are kept under them. */
const RESERVED = ['meshy']

export function listEntries(): Entry[] {
  return (lib.prepare('SELECT id, data FROM ai_entries ORDER BY sort, id').all() as { id: string; data: string }[]).map((r) => ({ ...json(r.data, {} as Entry), id: r.id }))
}

export const getEntry = (id: string): Entry | undefined => listEntries().find((e) => e.id === id)

function need(id: string) {
  const e = getEntry(id)
  if (!e) throw new Error('No such connection')
  return e
}

export function cleanConfig(driver: string, c: Record<string, unknown>): Record<string, unknown> {
  if (driver === 'cli') return cleanCli(c) as unknown as Record<string, unknown>
  if (driver === 'http') return cleanHttp(c) as unknown as Record<string, unknown>
  if (driver === 'mcp') return cleanMcp(c) as unknown as Record<string, unknown>
  if (driver !== 'openai') throw new Error('That kind of connection is not available yet')
  return { baseUrl: cleanBase(c.baseUrl), ...cleanKeyEnv(c.keyEnv) }
}

function webAddress(v: unknown, what: string) {
  let url: URL
  try {
    url = new URL(String(v ?? '').trim())
  } catch {
    throw new Error(`Give ${what}, e.g. https://api.openai.com/v1`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The server address starts with https:// or http://')
  return url
}

function cleanBase(v: unknown) {
  const url = webAddress(v, 'the server address')
  if (url.username || url.password || url.search || url.hash) throw new Error('The server address holds no sign-in, query or #part: put the key in its own box')
  return url.href.replace(/\/+$/, '')
}

function cleanKeyEnv(v: unknown): { keyEnv?: string } {
  const keyEnv = String(v ?? '').trim()
  // Not echoed: a key pasted here by mistake must not travel back.
  if (keyEnv && !ENV_NAME.test(keyEnv)) throw new Error('That is not an environment variable name (letters, digits and _)')
  return keyEnv ? { keyEnv } : {}
}

const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/

const json5 = (v: unknown, what: string) => must<unknown>(v !== undefined && JSON.stringify(v).length <= 100_000, what, v)

const count = (v: unknown) => Math.max(0, Math.min(64, Math.round(Number(v) || 0)))

function cleanPicks(v: unknown, what: string): ResultPick[] {
  const picks = list(v, what).map((x) => {
    const o = must<Record<string, unknown>>(isObject(x), what, x)
    return {
      path: text(o.path, `${what}: path`),
      ...(o.as !== undefined ? { as: must<ResultPick['as']>(['text', 'url', 'base64', 'file'].includes(o.as as string), `${what}: as`, o.as) } : {}),
      ...(o.join ? { join: true } : {}),
    }
  })
  return must<ResultPick[]>(picks.length > 0, what, picks)
}

function cleanPoll(v: unknown, what: string): PollSpec {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  return {
    status: text(o.status, `${what}: status`),
    done: strings(o.done, `${what}: done`),
    failed: strings(o.failed, `${what}: failed`),
    ...(o.progress !== undefined ? { progress: text(o.progress, `${what}: progress`) } : {}),
    ...(o.error !== undefined ? { error: text(o.error, `${what}: error`) } : {}),
    ...(o.intervalMs !== undefined ? { intervalMs: Math.max(100, Math.min(60_000, Math.round(Number(o.intervalMs) || 3000))) } : {}),
  }
}

/** What an http and an mcp call share. */
function cleanCommon(o: Record<string, unknown>, what: string) {
  return {
    ...(o.minImages !== undefined ? { minImages: count(o.minImages) } : {}),
    ...(o.maxImages !== undefined ? { maxImages: count(o.maxImages) } : {}),
    ...(o.job !== undefined ? { job: strings(Array.isArray(o.job) ? o.job : [o.job], `${what}: job`) } : {}),
    output: cleanPicks(o.output, `${what}: output`),
  }
}

function cleanHttpCall(v: unknown, what: string): HttpCall {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  const poll = o.poll === undefined ? undefined : (o.poll as Record<string, unknown>)
  return {
    ...(o.method !== undefined ? { method: must<'GET' | 'POST'>(o.method === 'GET' || o.method === 'POST', `${what}: method`, o.method) } : {}),
    path: text(o.path, `${what}: path`),
    ...(o.body !== undefined ? { body: json5(o.body, `${what}: body`) } : {}),
    ...(poll ? { poll: { ...cleanPoll(poll, `${what}: poll`), path: text(poll.path, `${what}: poll path`) } } : {}),
    ...(o.error !== undefined ? { error: text(o.error, `${what}: error`) } : {}),
    ...(o.usage !== undefined ? { usage: text(o.usage, `${what}: usage`) } : {}),
    ...cleanCommon(o, what),
  }
}

function cleanMcpCall(v: unknown, what: string): McpCall {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  const poll = o.poll === undefined ? undefined : (o.poll as Record<string, unknown>)
  return {
    tool: must<string>(typeof o.tool === 'string' && !!o.tool && o.tool.length <= 200, `${what}: tool`, o.tool),
    args: json5(o.args ?? {}, `${what}: args`),
    ...(poll ? { poll: { ...cleanPoll(poll, `${what}: poll`), tool: text(poll.tool, `${what}: poll tool`), args: json5(poll.args ?? {}, `${what}: poll args`) } } : {}),
    ...cleanCommon(o, what),
  }
}

/** The ask, image and 3D calls (one, or variants by picture count) and the limits. */
function cleanCalls<C>(c: Record<string, unknown>, one: (v: unknown, what: string) => C) {
  const calls = (v: unknown, what: string) => list(Array.isArray(v) ? v : [v], what).map((x) => one(x, what))
  return {
    ...(c.ask ? { ask: calls(c.ask, 'Text call') } : {}),
    ...(c.image ? { image: calls(c.image, 'Image call') } : {}),
    ...(c.model3d ? { model3d: calls(c.model3d, '3D call') } : {}),
    ...(c.refs !== undefined ? { refs: count(c.refs) } : {}),
    ...(c.aspects !== undefined ? { aspects: strings(c.aspects, 'aspects').map((a) => must<string>(/^[1-9]\d*:[1-9]\d*$/.test(a), 'aspects', a)) } : {}),
    ...(c.timeout !== undefined ? { timeout: Math.max(1, Math.min(7200, Math.round(Number(c.timeout) || 900))) } : {}),
  }
}

function cleanHttp(c: Record<string, unknown>): HttpConfig {
  const auth = c.auth as Record<string, unknown> | undefined
  const models = c.models as Record<string, unknown> | undefined
  const check = c.check as Record<string, unknown> | undefined
  return {
    baseUrl: cleanBase(c.baseUrl),
    ...cleanKeyEnv(c.keyEnv),
    ...(auth ? { auth: { header: must<string>(HEADER.test(String(auth.header)), 'auth: header', auth.header), value: must<string>(String(auth.value).includes('{key}'), 'auth: value (write {key} where the key goes)', text(auth.value, 'auth: value')) } } : {}),
    ...(c.headers !== undefined ? { headers: record(c.headers, 'headers', HEADER) } : {}),
    ...(models
      ? {
          models: {
            path: text(models.path, 'models: path'),
            list: text(models.list, 'models: list'),
            ...(models.id !== undefined ? { id: text(models.id, 'models: id') } : {}),
            ...(models.strip !== undefined ? { strip: text(models.strip, 'models: strip') } : {}),
          },
        }
      : {}),
    ...(check ? { check: { path: text(check.path, 'check: path') } } : {}),
    ...cleanCalls(c, cleanHttpCall),
  }
}

/** A name whose value is taken for a secret wherever it is written out. */
const SENSITIVE = /auth|key|token|secret|password|passwd|cookie|credential/i

function cleanMcp(c: Record<string, unknown>): McpConfig {
  const transport = must<McpConfig['transport']>(c.transport === 'stdio' || c.transport === 'http', 'transport (stdio or http)', c.transport)
  const out: McpConfig = { transport, ...cleanCalls(c, cleanMcpCall), ...cleanKeyEnv(c.keyEnv) }
  if (c.folder) out.folder = must<string>(typeof c.folder === 'string' && path.isAbsolute(c.folder), 'folder (a full path)', c.folder)
  if (transport === 'stdio') {
    const command = String(c.command ?? '').trim()
    if (!command || command.length > 500 || /[\r\n\0]/.test(command)) throw new Error('Give the program to run, by name or full path')
    out.command = command
    out.args = c.args === undefined ? [] : strings(c.args, 'args')
    if (c.env !== undefined) out.env = record(c.env, 'env', ENV_NAME)
    if (c.passEnv !== undefined) out.passEnv = strings(c.passEnv, 'passEnv').map((n) => must<string>(ENV_NAME.test(n), 'passEnv (variable names only)', n))
  } else {
    const url = webAddress(c.url, 'the server address')
    if (url.username || url.password || url.hash || [...url.searchParams.keys()].some((k) => SENSITIVE.test(k)))
      throw new Error('The server address holds no sign-in or key: put it in a header')
    out.url = url.href
    if (c.headers !== undefined) out.headers = record(c.headers, 'headers', HEADER)
  }
  return out
}

// -- secrets written into settings -------------------------------------------

/** A value that only names where its secret is. */
const PLACEHOLDER = /\{(secret|key|env\.[A-Za-z_]\w*)\}/

/** Literal secrets in headers, environment and arguments: taken out of the settings ("{secret}") to be kept with the
 *  keys. `all`: every header and environment value (a pasted config). */
export function takeSecrets(config: Record<string, unknown>, all = false) {
  const secrets: [string, string][] = []
  const out = { ...config }
  for (const [field, prefix] of [['headers', 'header'], ['env', 'env']] as const) {
    if (!isObject(out[field])) continue
    out[field] = Object.fromEntries(
      Object.entries(out[field]).map(([name, value]) => {
        if (typeof value !== 'string' || !value || PLACEHOLDER.test(value) || !(all || SENSITIVE.test(name))) return [name, value]
        secrets.push([`${prefix}.${name}`, value])
        return [name, '{secret}']
      }),
    )
  }
  if (Array.isArray(out.args)) {
    const args = [...(out.args as unknown[])]
    args.forEach((a, i) => {
      if (typeof a !== 'string' || PLACEHOLDER.test(a)) return
      const joined = /^(--?[\w-]+)=(.+)$/.exec(a)
      if (joined && SENSITIVE.test(joined[1]!)) {
        secrets.push([`arg.${joined[1]}`, joined[2]!])
        args[i] = `${joined[1]}={secret}`
        return
      }
      const flag = args[i - 1]
      if (typeof flag === 'string' && /^--?[\w-]+$/.test(flag) && SENSITIVE.test(flag) && !a.startsWith('-')) {
        secrets.push([`arg.${flag}`, a])
        args[i] = '{secret}'
      }
    })
    out.args = args
  }
  return { config: out, secrets }
}

/** A value the user typed for a "{secret}" of the settings. */
export function setConfigSecret(id: string, where: 'env' | 'header', name: string, value: string) {
  setSecret(`${id}/${where}.${name}`, value)
  changed(id)
}

/** A header or environment value of a call: its saved secret, and {key} and {env.NAME} filled in. */
export function resolveValue(e: Entry, kind: 'header' | 'env' | 'arg', name: string, value: string): string {
  const out = value.replace(PLACEHOLDER_ALL, (_, what: string) => {
    if (what === 'secret') return getSecret(`${e.id}/${kind}.${name}`)
    if (what === 'key') return entryKey(e)
    const found = process.env[what.slice(4)] ?? ''
    if (SENSITIVE.test(what)) hide(found)
    return found
  })
  return out
}

const PLACEHOLDER_ALL = new RegExp(PLACEHOLDER.source, 'g')

export function resolveArgs(e: Entry, args: string[]): string[] {
  return args.map((a, i) => resolveValue(e, 'arg', /^(--?[\w-]+)=/.exec(a)?.[1] ?? args[i - 1] ?? '', a))
}

// -- changes -------------------------------------------------------------------

const listeners: ((id: string) => void)[] = []
/** Called when a connection is changed, deleted or given a key: whatever is open for it must be closed. */
export const onEntryChange = (fn: (id: string) => void) => void listeners.push(fn)
const changed = (id: string) => listeners.forEach((fn) => fn(id))

function cleanModels(v: unknown): ModelDef[] {
  const out = new Map<string, ModelDef>()
  for (const m of Array.isArray(v) ? (v as Partial<ModelDef>[]) : []) {
    const id = String(m?.id ?? '').trim()
    const kind = m?.kind
    if (!id || id.length > 200 || /[\r\n]/.test(id) || (kind !== 'text' && kind !== 'image' && kind !== 'model3d')) continue
    out.set(`${kind}:${id}`, { id, kind })
  }
  return [...out.values()]
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function must<T>(ok: boolean, what: string, v: unknown): T {
  if (!ok) throw new Error(`${what} is not right`)
  return v as T
}

const text = (v: unknown, what: string) => must<string>(typeof v === 'string' && v.length <= 20_000 && !v.includes('\0'), what, v)
const list = (v: unknown, what: string) => must<unknown[]>(Array.isArray(v) && v.length <= 200, what, v)
const strings = (v: unknown, what: string) => list(v, what).map((x) => text(x, what))

function record(v: unknown, what: string, key?: RegExp): Record<string, string> {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [must<string>(!key || key.test(k), `${what}: "${k}"`, k), text(x, `${what}: ${k}`)]))
}

function regex(v: unknown, what: string) {
  const s = text(v, what)
  try {
    new RegExp(s)
  } catch {
    throw new Error(`${what} is not a regular expression`)
  }
  return s
}

function cleanArg(v: unknown, what: string): CliArg {
  if (typeof v === 'string') return text(v, what)
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  if (o.each !== undefined) return { each: must<'images'>(o.each === 'images', `${what}: each`, o.each), args: strings(o.args, what) }
  return { if: text(o.if, `${what}: if`), args: strings(o.args, what) }
}

function cleanPick(v: unknown, what: string): CliPick {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  return {
    from: must(['stdout', 'json', 'jsonl', 'files'].includes(o.from as string), `${what}: from`, o.from),
    ...(o.match !== undefined ? { match: record(o.match, `${what}: match`) } : {}),
    ...(o.path !== undefined ? { path: text(o.path, `${what}: path`) } : {}),
    ...(o.join ? { join: true } : {}),
    ...(o.dir !== undefined ? { dir: must<string>(/^\{(workDir|outDir|home|env\.\w+)\}/.test(String(o.dir)) || path.isAbsolute(String(o.dir)), `${what}: dir`, o.dir) } : {}),
    ...(o.pattern !== undefined ? { pattern: text(o.pattern, `${what}: pattern`) } : {}),
    ...(o.as !== undefined ? { as: must<'path' | 'base64'>(o.as === 'path' || o.as === 'base64', `${what}: as`, o.as) } : {}),
  }
}

function cleanCall(v: unknown, what: string): CliCall {
  const o = must<Record<string, unknown>>(isObject(v), what, v)
  const picks = (x: unknown, name: string) => list(x, `${what}: ${name}`).map((p) => cleanPick(p, `${what}: ${name}`))
  const stdin = o.stdin === undefined ? undefined : isObject(o.stdin) ? { json: o.stdin.json } : text(o.stdin, `${what}: stdin`)
  return {
    args: list(o.args, `${what}: args`).map((a) => cleanArg(a, `${what}: args`)),
    ...(stdin !== undefined ? { stdin } : {}),
    ...(o.env !== undefined ? { env: record(o.env, `${what}: env`, ENV_NAME) } : {}),
    ...(o.files !== undefined ? { files: record(o.files, `${what}: files`, /^[\w.-]*\w[\w.-]*$/) } : {}),
    output: must<CliPick[]>(Array.isArray(o.output) && o.output.length > 0, `${what}: output`, picks(o.output ?? [], 'output')),
    ...(o.error !== undefined ? { error: picks(o.error, 'error') } : {}),
    ...(o.usage !== undefined ? { usage: cleanPick(o.usage, `${what}: usage`) } : {}),
    ...(o.session !== undefined ? { session: cleanPick(o.session, `${what}: session`) } : {}),
    refs: Math.max(0, Math.min(64, Math.round(Number(o.refs) || 0))),
  }
}

function cleanCli(c: Record<string, unknown>): CliConfig {
  const command = String(c.command ?? '').trim()
  if (!command || command.length > 500 || /[\r\n\0]/.test(command)) throw new Error('Give the program to run, by name or full path')
  const signIn = c.signIn as Record<string, unknown> | undefined
  const models = c.models as Record<string, unknown> | undefined
  const logout = c.logout as Record<string, unknown> | undefined
  return {
    command,
    ...(c.folders !== undefined ? { folders: strings(c.folders, 'folders').map((f) => must<string>(/^\{(home|env\.\w+)\}/.test(f) || path.isAbsolute(f), 'folders (full paths)', f)) } : {}),
    ...(c.login !== undefined ? { login: list(c.login, 'login').map(cleanLogin) } : {}),
    ...(logout ? { logout: { args: strings(logout.args, 'logout: args') } } : {}),
    ...(c.ask ? { ask: cleanCall(c.ask, 'Text call') } : {}),
    ...(c.image ? { image: cleanCall(c.image, 'Image call') } : {}),
    ...(c.env !== undefined ? { env: record(c.env, 'env', ENV_NAME) } : {}),
    ...(c.passEnv !== undefined ? { passEnv: strings(c.passEnv, 'passEnv').map((n) => must<string>(ENV_NAME.test(n), 'passEnv (variable names only)', n)) } : {}),
    ...(signIn
      ? {
          signIn: {
            args: strings(signIn.args, 'signIn: args'),
            ...(signIn.ok !== undefined ? { ok: regex(signIn.ok, 'signIn: ok') } : {}),
            ...(signIn.no !== undefined ? { no: regex(signIn.no, 'signIn: no') } : {}),
            ...(signIn.account !== undefined ? { account: regex(signIn.account, 'signIn: account') } : {}),
          },
        }
      : {}),
    ...(models
      ? {
          models: {
            args: strings(models.args, 'models: args'),
            ...(models.pattern !== undefined ? { pattern: regex(models.pattern, 'models: pattern') } : {}),
            ...(models.path !== undefined ? { path: text(models.path, 'models: path') } : {}),
            ...(models.id !== undefined ? { id: text(models.id, 'models: id') } : {}),
            ...(models.where !== undefined ? { where: record(models.where, 'models: where') } : {}),
          },
        }
      : {}),
    ...(c.timeout !== undefined ? { timeout: Math.max(1, Math.min(7200, Math.round(Number(c.timeout) || 900))) } : {}),
  }
}

function cleanLogin(v: unknown): CliLogin {
  const o = must<Record<string, unknown>>(isObject(v), 'login', v)
  return {
    name: text(o.name, 'login: name').slice(0, 60),
    args: strings(o.args, 'login: args'),
    ...(o.env !== undefined ? { env: record(o.env, 'login: env', ENV_NAME) } : {}),
    url: regex(o.url, 'login: url'),
    ...(o.code !== undefined ? { code: regex(o.code, 'login: code') } : {}),
    ...(o.paste ? { paste: true } : {}),
    ...(o.opens ? { opens: true } : {}),
    ...(o.timeout !== undefined ? { timeout: Math.max(1, Math.min(3600, Math.round(Number(o.timeout) || 600))) } : {}),
  }
}

/** Where a connection's secrets are sent: they are dropped when this changes. */
function endpointOf(e: Entry) {
  if (e.driver === 'cli') return ''
  if (e.driver !== 'mcp') return new URL(String(e.config.baseUrl)).origin
  return e.config.transport === 'http' ? new URL(String(e.config.url)).origin : JSON.stringify([e.config.command, e.config.args])
}

/** Add a connection (no id; from a preset or blank) or change one. */
export function saveEntry(input: Partial<Entry>, pasted = false): Entry {
  const old = input.id ? need(input.id) : undefined
  const preset = AI_PRESETS.find((p) => p.id === (old?.preset ?? input.preset))
  const base = old ?? preset ?? { driver: 'openai' as const, name: '', enabled: false, config: {}, models: [], concurrency: 4 }
  const driver = old?.driver ?? input.driver ?? base.driver
  const name = String(input.name ?? base.name).trim().slice(0, 60)
  if (!name) throw new Error('Give the connection a name')
  let id = old?.id
  if (!id) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'connection'
    id = slug
    const kept = (x: string) => RESERVED.includes(x) && preset?.id === x
    while ((RESERVED.includes(id) && !kept(id)) || getEntry(id)) id = `${slug}-${Math.random().toString(36).slice(2, 6)}`
    if (!kept(id)) deleteSecrets(id)
  }
  // A CLI's settings hold no secrets: it names variables of yours it may see (passEnv).
  const given = input.config ?? base.config
  const taken = driver === 'mcp' || driver === 'http' ? takeSecrets(given, pasted) : { config: given, secrets: [] }
  const e: Entry = {
    id,
    driver,
    name,
    enabled: !!(input.enabled ?? (old ? old.enabled : false)),
    ...(preset ? { preset: preset.id } : {}),
    config: cleanConfig(driver, taken.config),
    models: cleanModels(input.models ?? base.models),
    concurrency: Math.max(1, Math.min(64, Math.round(Number(input.concurrency ?? base.concurrency) || 4))),
  }
  // A key is only ever sent to the server it was entered for.
  if (old && endpointOf(old) !== endpointOf(e)) deleteSecrets(id)
  for (const [name, value] of taken.secrets) setSecret(`${id}/${name}`, value)
  lib
    .prepare(`INSERT INTO ai_entries (id, data, sort, updated) VALUES (?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated`)
    .run(id, JSON.stringify(e), Date.now(), Date.now())
  if (old && JSON.stringify(old.config) !== JSON.stringify(e.config)) {
    clearTests(id)
    // What was allowed was for the server as it was.
    lib.prepare('DELETE FROM ai_tool_permissions WHERE entry = ?').run(id)
  }
  changed(id)
  return e
}

// -- one-click set-up ----------------------------------------------------------

/** The connection a set-up works on, as it would be saved: the one there is (of this preset), else a new one. One made
 *  before sign-in from Artex gets the preset's sign-in settings; its own settings stay. */
export function draftOf(target: { preset?: string; entry?: string }): { entry: Entry; saved: boolean } {
  const old = target.entry ? need(target.entry) : listEntries().find((e) => !!target.preset && e.preset === target.preset)
  const preset = AI_PRESETS.find((p) => p.id === (old ? old.preset : target.preset))
  if (!old) {
    if (!preset) throw new Error('No such preset')
    return { entry: preset, saved: false }
  }
  if (!preset || old.driver !== 'cli') return { entry: old, saved: true }
  const config = { ...old.config } as unknown as CliConfig
  const from = preset.config as unknown as CliConfig
  if (config.command === from.command) {
    config.folders ??= from.folders
    config.login ??= from.login
    config.logout ??= from.logout
    // The same check, now with what tells "signed out" from "could not tell".
    if (!config.signIn || !config.signIn.no) config.signIn = from.signIn ?? config.signIn
  }
  return { entry: { ...old, config: JSON.parse(JSON.stringify(config)) as Record<string, unknown> }, saved: true }
}

/** Save the draft, turned on. */
export function connect(draft: { entry: Entry; saved: boolean }): string {
  const { entry, saved } = draft
  return saveEntry(saved ? { id: entry.id, config: entry.config, enabled: true } : { preset: entry.preset, enabled: true }).id
}

/** Give the connection every job that nothing does yet (one a fallback covers is done). */
export function assignEmpty(id: string): Role[] {
  const given: Role[] = []
  for (const role of ROLES) {
    if (getSettings().roles[role] || roleStatus()[role].ready) continue
    const model = need(id).models.find((m) => m.kind === ROLE_KIND[role])
    if (!model) continue
    try {
      setRole(role, `${id}/${model.id}`)
      given.push(role)
    } catch {
      /* it cannot do this job: left empty */
    }
  }
  return given
}

/** A "mcpServers" config as other apps write it. Its connections arrive turned off and untested, and every value in
 *  its headers and environment is kept with the keys. */
export function pasteMcp(input: string): string[] {
  let data: unknown
  try {
    data = JSON.parse(input)
  } catch {
    // Not echoed: it may hold keys.
    throw new Error('That is not valid JSON')
  }
  const servers = isObject(data) ? (data.mcpServers ?? data.servers) : undefined
  if (!isObject(servers) || !Object.keys(servers).length) throw new Error('No "mcpServers" in that JSON')
  const refs = (v: unknown) =>
    isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? x.replace(/\$\{(?:env:)?([A-Za-z_]\w*)\}/g, '{env.$1}') : x])) : v
  const drafts = Object.entries(servers).map(([name, s]) => {
    if (!isObject(s)) throw new Error(`${name}: not a server`)
    if (s.type === 'sse') throw new Error(`${name}: the old SSE transport is not supported`)
    const server = s.url
      ? { transport: 'http', url: s.url, headers: refs(s.headers ?? {}) }
      : { transport: 'stdio', command: s.command, args: s.args ?? [], env: refs(s.env ?? {}) }
    // Artex's own block (MCP_FORMAT): which tool does which job.
    const { concurrency = 2, ...mapping } = (s.artex === undefined ? {} : must<Record<string, unknown>>(isObject(s.artex), `${name}: artex`, s.artex))
    const unknown = Object.keys(mapping).find((k) => !MAPPING.includes(k))
    if (unknown) throw new Error(`${name}: "artex" has no "${unknown}"`)
    const config = { ...server, ...mapping }
    // All are checked before any is added.
    cleanConfig('mcp', takeSecrets(config, true).config)
    const models = (['ask', 'image', 'model3d'] as const).filter((k) => mapping[k]).map((k) => ({ id: DEFAULT_MODEL, kind: k === 'ask' ? ('text' as const) : k }))
    return { name, config, models, concurrency: Number(concurrency) }
  })
  return drafts.map((d) => saveEntry({ driver: 'mcp', name: d.name, enabled: false, config: d.config, models: d.models, concurrency: d.concurrency }, true).id)
}

const MAPPING = ['ask', 'image', 'model3d', 'refs', 'aspects', 'timeout', 'folder']

// -- tool permissions ----------------------------------------------------------

export function permissionsOf(id: string): Record<string, ToolPermission> {
  const rows = lib.prepare('SELECT tool, permission FROM ai_tool_permissions WHERE entry = ?').all(id) as { tool: string; permission: ToolPermission }[]
  return Object.fromEntries(rows.map((r) => [r.tool, r.permission]))
}

export function setPermission(id: string, tool: string, permission: ToolPermission) {
  need(id)
  if (!['ask', 'always', 'never'].includes(permission)) throw new Error('Ask, always or never')
  if (!testOf(id)?.tools?.some((t) => t.name === tool)) throw new Error('Test the connection first: it has no such tool')
  lib
    .prepare(`INSERT INTO ai_tool_permissions (entry, tool, permission) VALUES (?,?,?)
              ON CONFLICT(entry, tool) DO UPDATE SET permission = excluded.permission`)
    .run(id, tool, permission)
}

/** The folders under TOOLS_DIR that a connection starts something from. */
export function toolFolders(e: Entry): string[] {
  if (e.driver !== 'mcp') return []
  return [e.config.command, ...((e.config.args as string[] | undefined) ?? [])].flatMap((a) => {
    if (typeof a !== 'string' || !path.isAbsolute(a) || !within(TOOLS_DIR, a)) return []
    const first = path.relative(TOOLS_DIR, a).split(path.sep)[0]
    return first && first !== '..' ? [first] : []
  })
}

export function removeToolFolder(name: string) {
  const dir = path.join(TOOLS_DIR, name)
  if (!name || path.dirname(dir) !== TOOLS_DIR) return
  stopOpened(dir)
  // Not waited for, and retried: a server just closed may still hold files.
  fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => console.warn(`[ai] could not remove ${dir}`))
}

export function deleteEntry(id: string) {
  const old = getEntry(id)
  lib.prepare('DELETE FROM ai_entries WHERE id = ?').run(id)
  lib.prepare('DELETE FROM ai_tool_permissions WHERE entry = ?').run(id)
  changed(id)
  deleteSecrets(id)
  const roles = { ...getSettings().roles }
  for (const r of ROLES) if (parseModelRef(roles[r] ?? '')?.entry === id) delete roles[r]
  setSettings({ roles })
  // What Artex installed for it goes too, unless another connection runs from there.
  const used = new Set(listEntries().flatMap(toolFolders))
  for (const folder of old ? toolFolders(old) : []) if (!used.has(folder)) removeToolFolder(folder)
}

// -- keys --------------------------------------------------------------------

export function setEntryKey(id: string, value: string) {
  need(id)
  setSecret(`${id}/apiKey`, value.trim())
  clearTests(id)
  changed(id)
}

export function entryKeyState(e: Entry) {
  const set = !!getSecret(`${e.id}/apiKey`)
  return { set, fromEnv: !set && !!envKey(e) }
}

function envKey(e: Entry) {
  const name = e.config.keyEnv
  return typeof name === 'string' && name ? (process.env[name] ?? '').trim() : ''
}

/** The connection's key, only for a call to its own server. */
export function entryKey(e: Entry): string {
  const key = getSecret(`${e.id}/apiKey`) || envKey(e)
  hide(key)
  return key
}

// -- tests -------------------------------------------------------------------

// The model column is '' for the whole connection; per-model test-runs can be added beside it.
export function testOf(id: string): TestResult | null {
  const row = lib.prepare("SELECT data FROM ai_tests WHERE entry = ? AND model = ''").get(id) as { data: string } | undefined
  return row ? json<TestResult | null>(row.data, null) : null
}

export function saveTest(id: string, r: TestResult) {
  lib
    .prepare(`INSERT INTO ai_tests (entry, model, data, tested) VALUES (?, '', ?, ?)
              ON CONFLICT(entry, model) DO UPDATE SET data = excluded.data, tested = excluded.tested`)
    .run(id, JSON.stringify(r), r.at)
}

export function clearTests(id: string) {
  lib.prepare('DELETE FROM ai_tests WHERE entry = ?').run(id)
}

// -- roles -------------------------------------------------------------------

/** Why `ref` cannot do `role` ('' : it can). */
function problem(ref: ModelRef, role: Role, entries: Entry[]): string {
  const at = parseModelRef(ref)
  const e = at && entries.find((x) => x.id === at.entry)
  if (!at || !e) return 'Its connection is gone'
  if (!e.models.some((m) => m.id === at.model && m.kind === ROLE_KIND[role])) return `${e.name} no longer lists ${at.model}`
  if (!e.enabled) return `${e.name} is turned off`
  const test = testOf(e.id)
  if (!test) return `${e.name} has not been tested since it changed`
  if (!test.ok) return `${e.name} failed its test: ${test.detail}`
  if (test.kinds && !test.kinds.includes(ROLE_KIND[role])) return `${e.name} has not passed a test for ${ROLE_KIND[role]} models`
  if (role === 'vision' && test.caps.vision === false) return `${e.name} cannot read pictures`
  if (role === 'imageEdit' && !test.caps.maxRefs) return `${e.name} cannot take pictures`
  return ''
}

/** `need` is the job to be done: a fallback role's model must be able to do it too. */
function resolve(role: Role, override: string | undefined, entries: Entry[], need = role): ModelRef {
  const assigned = getSettings().roles[role]
  for (const ref of [override, assigned]) if (ref && !problem(ref, need, entries)) return ref
  const next = ROLE_FALLBACK[role]
  return next ? resolve(next, undefined, entries, need) : ''
}

/** The model that does `role`: `override` when it can (a model picked for one run; an unknown one in a project counts
 *  as none), else the assigned one, else the fallback role's. '' : none. */
export const roleRef = (role: Role, override?: string): ModelRef => resolve(role, override, listEntries())

export function roleStatus(): Record<Role, RoleStatus> {
  const entries = listEntries()
  const { roles } = getSettings()
  return Object.fromEntries(
    ROLES.map((role) => {
      const ref = resolve(role, undefined, entries)
      const assigned = roles[role] ?? (ROLE_FALLBACK[role] ? roles[ROLE_FALLBACK[role]] : undefined)
      const reason = ref ? '' : assigned ? problem(assigned, role, entries) : 'No model is assigned'
      return [role, { ref, ready: !!ref, reason }]
    }),
  ) as Record<Role, RoleStatus>
}

export function setRole(role: Role, ref: string) {
  if (!ROLES.includes(role)) throw new Error('No such role')
  const roles = { ...getSettings().roles }
  if (ref) {
    const why = problem(ref, role, listEntries())
    if (why) throw new Error(why)
    roles[role] = ref
  } else delete roles[role]
  setSettings({ roles })
}

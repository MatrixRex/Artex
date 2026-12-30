/** A connection's call description filled with the inputs of one call, and its results read back. */
import fs from 'node:fs'
import path from 'node:path'
import type { CliArg, CliPick } from '@studio/core'

export interface PictureInput {
  image: string
  mime: string
  base64: () => string
}

export interface Inputs {
  values: Record<string, string>
  images: PictureInput[]
}

/** {name} for a known name; anything else in braces stays as it is. One pass: a value's own braces are not read. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{([A-Za-z][\w.]*)\}/g, (all, name: string) => (name in values ? values[name]! : all))
}

const pictureValues = (i: Inputs, p: PictureInput, template: string) => {
  const values: Record<string, string> = { ...i.values, image: p.image, mime: p.mime }
  if (/\{(base64|dataUrl)\}/.test(template)) {
    values.base64 = p.base64()
    values.dataUrl = `data:${p.mime};base64,${values.base64}`
  }
  return values
}

export function fillArgs(args: CliArg[], i: Inputs): string[] {
  return args.flatMap((a) => {
    if (typeof a === 'string') return [fill(a, i.values)]
    if ('each' in a) return i.images.flatMap((p) => a.args.map((x) => fill(x, pictureValues(i, p, x))))
    const has = a.if === 'images' ? i.images.length > 0 : !!i.values[a.if]
    return has ? a.args.map((x) => fill(x, i.values)) : []
  })
}

export function fillJson(v: unknown, i: Inputs, values = i.values): unknown {
  if (typeof v === 'string') return fill(v, values)
  if (Array.isArray(v))
    return v.flatMap((x) =>
      x && typeof x === 'object' && (x as { each?: string }).each === 'images'
        ? i.images.map((p) => fillJson((x as { value: unknown }).value, i, pictureValues(i, p, JSON.stringify((x as { value: unknown }).value))))
        : [fillJson(x, i, values)],
    )
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillJson(x, i, values)]))
  return v
}

export const at = (v: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v)

/** Every value a result path names: a dot path; "name[key=value]" keeps the array items that match, "*" takes all. */
export function all(v: unknown, path: string): unknown[] {
  return (path.match(/[^.[\]]+(\[[^\]]*\])?/g) ?? []).reduce<unknown[]>(
    (list, part) => {
      const [, name, key, value] = /^([^[]*)(?:\[([^=\]]+)=([^\]]*)\])?$/.exec(part)!
      return list.flatMap((o) => {
        let next: unknown = name === '*' ? o : o && typeof o === 'object' ? (o as Record<string, unknown>)[name!] : undefined
        if (name === '*') next = o && typeof o === 'object' ? Object.values(o) : []
        const items = Array.isArray(next) && (name === '*' || key) ? next : next === undefined || next === null ? [] : [next]
        return key ? items.filter((x) => String(at(x, key)) === value) : items
      })
    },
    [v],
  )
}

/** A templated JSON value (HTTP body, tool arguments). A string that is one empty placeholder is left out with its
 *  key, {"$if": name, value} too; a name in `raw` that is a whole string becomes the JSON it holds. */
export function fillBody(v: unknown, i: Inputs, raw: ReadonlySet<string>, values = i.values): unknown {
  if (typeof v === 'string') {
    const whole = /^\{([A-Za-z][\w.]*)\}$/.exec(v)?.[1]
    if (whole && whole in values) {
      const x = values[whole]!
      return x === '' ? undefined : raw.has(whole) ? parse(x) : x
    }
    return fill(v, values)
  }
  const when = (x: unknown) => x && typeof x === 'object' && '$if' in x
  if (when(v)) {
    const { $if, value } = v as { $if: string; value: unknown }
    return ($if === 'images' ? i.images.length : values[$if]) ? fillBody(value, i, raw, values) : undefined
  }
  if (Array.isArray(v))
    return v.flatMap((x) => {
      if (x && typeof x === 'object' && (x as { each?: string }).each === 'images') {
        const item = (x as { value: unknown }).value
        return i.images.map((p) => fillBody(item, i, raw, pictureValues(i, p, JSON.stringify(item))))
      }
      const out = fillBody(x, i, raw, values)
      return out === undefined ? [] : [out]
    })
  if (v && typeof v === 'object') {
    const entries = Object.entries(v)
    const out = entries.map(([k, x]) => [k, fillBody(x, i, raw, values)] as const).filter(([, x]) => x !== undefined)
    // An object all of whose parts were left out goes too.
    return entries.length && !out.length ? undefined : Object.fromEntries(out)
  }
  return v
}

export const matches = (v: unknown, where: Record<string, string> = {}) => Object.entries(where).every(([k, x]) => String(at(v, k)) === x)

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).map(parse).filter((v) => v !== undefined)

// Colour and cursor codes a CLI writes although nothing reads them as a terminal.
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()

/** The value a pick names in what the call printed (undefined: not there). */
export function pickValue(p: CliPick, stdout: string): unknown {
  if (p.from === 'stdout') return plain(stdout) || undefined
  let records: unknown[]
  if (p.from === 'json') records = [parse(stdout.trim()) ?? lines(stdout).at(-1)]
  else if (p.from === 'jsonl') records = lines(stdout)
  else return undefined
  const found = records.filter((r) => r !== undefined && matches(r, p.match)).map((r) => (p.path ? at(r, p.path) : r)).filter((v) => v !== undefined && v !== null && v !== '')
  return p.join && found.length ? found.join('') : found.at(-1)
}

export const pickText = (picks: CliPick[] = [], stdout: string): string => {
  for (const p of picks) {
    const v = pickValue(p, stdout)
    if (v !== undefined) return typeof v === 'string' ? v : JSON.stringify(v)
  }
  return ''
}

const PICTURE = /\.(png|jpe?g|webp)$/i

/** A folder template with every name in it known, else null. */
function folder(template: string, values: Record<string, string>) {
  const names = [...template.matchAll(/\{([A-Za-z][\w.]*)\}/g)].map((m) => m[1]!)
  if (names.some((n) => !values[n])) return null
  const dir = fill(template, values)
  return path.isAbsolute(dir) ? path.resolve(dir) : null
}

/** `file` as a real file inside `dir` (links followed), else null. */
export function inside(dir: string, file: string): string | null {
  try {
    const real = fs.realpathSync(path.resolve(dir, file))
    const root = fs.realpathSync(dir)
    const rel = path.relative(root, real)
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.statSync(real).isFile() ? real : null
  } catch {
    return null
  }
}

/** The picture a call left: the first pick that gives one. Files older than the call do not count. */
export function pickPicture(picks: CliPick[], stdout: string, values: Record<string, string>, started: number): Buffer | null {
  for (const p of picks) {
    const dir = folder(p.dir ?? '{outDir}', values)
    if (p.from === 'files') {
      if (!dir || !fs.existsSync(dir)) continue
      const name = p.pattern ? new RegExp(`^${p.pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i') : PICTURE
      const found = fs
        .readdirSync(dir)
        .filter((f) => name.test(f))
        .map((f) => inside(dir, f))
        .filter((f): f is string => !!f)
        .map((file) => ({ file, at: fs.statSync(file).mtimeMs }))
        .filter((f) => f.at >= started - 2000)
        .sort((a, b) => b.at - a.at)
      if (found[0]) return fs.readFileSync(found[0].file)
      continue
    }
    const v = pickValue(p, stdout)
    if (typeof v !== 'string') continue
    if (p.as === 'base64') return Buffer.from(v.replace(/^data:[^,]*,/, ''), 'base64')
    const file = dir && inside(dir, v)
    if (file && PICTURE.test(file)) return fs.readFileSync(file)
  }
  return null
}

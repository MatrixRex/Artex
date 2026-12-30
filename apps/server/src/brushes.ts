/** The paint brush library (docs/brush-engine.md): brushes imported, made, or changed from a built-in in Image edit,
 * kept for every project in `<library>/brushes/brushes.json`, and their shape and grain images in `files/` named by
 * their SHA-1 (so the same image imported twice is one file). The page owns what a brush holds; here it is kept as it
 * comes, by id.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from './paths.ts'

const DIR = path.join(HOME, 'brushes')
const FILES = path.join(DIR, 'files')
const LIST = path.join(DIR, 'brushes.json')

type Brush = { id: string } & Record<string, unknown>

function read(): Brush[] {
  try {
    const v = JSON.parse(fs.readFileSync(LIST, 'utf8')) as { brushes?: Brush[] }
    return Array.isArray(v.brushes) ? v.brushes.filter((b) => b && typeof b.id === 'string') : []
  } catch {
    return []
  }
}

function write(brushes: Brush[]) {
  fs.mkdirSync(DIR, { recursive: true })
  const tmp = `${LIST}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ brushes }, null, 1))
  fs.renameSync(tmp, LIST)
}

export const listBrushes = () => read()

/** Add or replace brushes (by id), keeping the order they were first added in. */
export function saveBrushes(list: unknown): Brush[] {
  if (!Array.isArray(list)) throw new Error('No brushes to save')
  const all = read()
  for (const b of list as Brush[]) {
    if (!b || typeof b.id !== 'string' || !/^[\w-]{1,64}$/.test(b.id)) throw new Error('A brush has no valid id')
    const i = all.findIndex((x) => x.id === b.id)
    if (i >= 0) all[i] = b
    else all.push(b)
  }
  write(all)
  return all
}

/** Forget brushes; images no brush uses any more go too. */
export function deleteBrushes(ids: unknown): Brush[] {
  const drop = new Set(Array.isArray(ids) ? ids : [])
  const all = read().filter((b) => !drop.has(b.id))
  write(all)
  const used = new Set(all.flatMap((b) => [b.shape, b.grain]).filter((v): v is string => typeof v === 'string' && v.startsWith('file:')).map((v) => v.slice(5)))
  if (fs.existsSync(FILES)) for (const f of fs.readdirSync(FILES)) if (!used.has(f)) fs.rmSync(path.join(FILES, f), { force: true })
  return all
}

/** Keep a PNG; its file name. */
export function saveBrushFile(png: Buffer): string {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('A brush image must be a PNG')
  const name = `${crypto.createHash('sha1').update(png).digest('hex')}.png`
  fs.mkdirSync(FILES, { recursive: true })
  const full = path.join(FILES, name)
  if (!fs.existsSync(full)) fs.writeFileSync(full, png)
  return name
}

/** A kept image's path (null: no such file). */
export function brushFile(name: string): string | null {
  if (!/^[0-9a-f]{40}\.png$/.test(name)) return null
  const full = path.join(FILES, name)
  return fs.existsSync(full) ? full : null
}

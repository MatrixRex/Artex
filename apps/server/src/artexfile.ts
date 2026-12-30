/** The .artex file: a whole project in one zip, to copy, send or keep (docs/save-system.md 3.3).
 *
 * Inside: the project folder without its cache (.artex/) and git (.git/): project.artex, board/, images/, paint/,
 * context/ (and an older context.md) and cover.webp, at the top level. "Current versions only" keeps each card's version on show (and the pictures cards
 * point at: concept, asset sources, views) and leaves out earlier versions, deleted cards and loose history.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { HOME, PROJECTS_DIR } from './paths.ts'
import { Project, slug } from './project.ts'
import { MANIFEST, render } from './store.ts'
import { readZip, writeZip, type ZipInput } from './zipfile.ts'

export const EXT = '.artex'
/** What a project folder shares (everything else in it is cache or someone else's). */
const SHARED = /^(project\.artex|cover\.webp|context\.md|context\/.+|board\/.+|images\/.+|paint\/.+)$/

type Row = Record<string, unknown>

/** Every shared file of the project folder, as zip entries. */
function folderEntries(p: Project): ZipInput[] {
  const out: ZipInput[] = []
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(p.folder, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name
      if (d.isDirectory()) {
        if (/^(board|images|paint|context)(\/|$)/.test(r)) walk(r)
      } else if (SHARED.test(r) && !r.endsWith('.tmp')) out.push({ name: r, file: path.join(p.folder, r) })
    }
  }
  walk('')
  return out
}

/** The entries of a copy that keeps only the versions on show (and what cards point at). */
function currentEntries(p: Project): ZipInput[] {
  const keep = new Set<string>()
  const add = (id: unknown) => typeof id === 'string' && id && keep.add(id)
  for (const s of p.stacks()) {
    add(s.active_image)
    add(s.data.box?.image)
    for (const v of Object.values(s.data.views?.images ?? {})) add(v)
  }
  add(p.meta('concept_image', ''))
  add(p.meta('cover_image', ''))

  const files = new Set<string>()
  const fileOf = (v: unknown) => typeof v === 'string' && /^(images|paint)\//.test(v) && files.add(v)
  const trim = (versions: Row[]) =>
    versions
      .filter((v) => keep.has(v.id as string))
      .map((v) => {
        fileOf(v.file)
        for (const x of Object.values((v.params as Row) ?? {})) fileOf(x)
        for (const l of (v.paint as Row[]) ?? []) fileOf(l.file)
        return { ...v, parents: ((v.parents as string[]) ?? []).filter((id) => keep.has(id)) }
      })

  const out: ZipInput[] = []
  const text = render(p)
  for (const [rel, s] of text) {
    if (rel.startsWith('board/cards/')) {
      const card = JSON.parse(s) as Row
      if (card.hidden) continue
      out.push({ name: rel, data: Buffer.from(JSON.stringify({ ...card, versions: trim((card.versions as Row[]) ?? []) }, null, 2) + '\n') })
    } else if (rel === 'board/loose.json') {
      // Loose versions only when a card points at one (an asset box on a picture from a deleted card).
      const versions = trim(((JSON.parse(s) as Row).versions as Row[]) ?? [])
      if (versions.length) out.push({ name: rel, data: Buffer.from(JSON.stringify({ versions }, null, 2) + '\n') })
    } else out.push({ name: rel, data: Buffer.from(s) })
  }
  for (const name of ['cover.webp', 'context.md']) if (fs.existsSync(path.join(p.folder, name))) out.push({ name, file: path.join(p.folder, name) })
  out.push(...folderEntries(p).filter((e) => e.name.startsWith('context/')))
  for (const f of [...files].sort()) {
    const full = p.abs(f)
    if (full && fs.existsSync(full)) out.push({ name: f, file: full })
  }
  return out
}

/** Write the project to an .artex file. */
export function exportProject(p: Project, out: string, o: { current?: boolean } = {}) {
  p.text.flush()
  const entries = o.current ? currentEntries(p) : folderEntries(p)
  // Written next to the target and moved in place, so a failed export never leaves half a file.
  const tmp = `${out}.${randomBytes(4).toString('hex')}.tmp`
  const bytes = writeZip(tmp, entries)
  fs.renameSync(tmp, out)
  return { bytes, files: entries.length }
}

/** A temporary .artex file of the project (for a download); the caller deletes it. */
export function exportToTemp(p: Project, o: { current?: boolean } = {}) {
  const dir = path.join(HOME, 'tmp')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${p.id}-${randomBytes(4).toString('hex')}${EXT}`)
  exportProject(p, file, o)
  return file
}

/** The suggested file name for a project's .artex file. */
export const fileNameOf = (p: Project) => `${p.name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim() || p.id}${EXT}`

const isZip = (file: string) => {
  const fd = fs.openSync(file, 'r')
  const b = Buffer.alloc(4)
  fs.readSync(fd, b, 0, 4, 0)
  fs.closeSync(fd)
  return b.readUInt32LE(0) === 0x04034b50
}

/** Unpack an .artex file into a new folder (in `into`, else the library) and open it. */
export function unpackProject(file: string, into?: string): { id: string; copy: boolean; folder: string } {
  const zip = readZip(file)
  try {
    const manifest = zip.entries.find((e) => e.name === MANIFEST)
    if (!manifest) throw new Error(`That file isn't an Artex project (it has no ${MANIFEST})`)
    let name = ''
    try {
      const m = JSON.parse(manifest.read().toString('utf8')) as { meta?: { name?: unknown }; id?: unknown }
      name = typeof m.meta?.name === 'string' ? m.meta.name : typeof m.id === 'string' ? m.id : ''
    } catch {
      throw new Error(`That file's ${MANIFEST} is damaged`)
    }
    // In the library, folders are named by id; elsewhere, after the project.
    const parent = into ?? PROJECTS_DIR
    const base = into ? name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim() || path.basename(file, EXT) : slug(name || path.basename(file, EXT)).replace(/_/g, '-').slice(0, 40) || 'project'
    let folder = path.join(parent, base)
    for (let n = 2; fs.existsSync(folder); n++) folder = path.join(parent, into ? `${base} ${n}` : `${base}-${n}`)
    fs.mkdirSync(folder, { recursive: true })
    try {
      for (const e of zip.entries) {
        // Only the shared parts of a project, and nothing that climbs out of the folder.
        const rel = e.name.replace(/\\/g, '/')
        if (!SHARED.test(rel) || rel.split('/').some((s) => s === '..' || s === '' || s === '.')) continue
        const full = path.join(folder, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, e.read())
      }
    } catch (e) {
      fs.rmSync(folder, { recursive: true, force: true })
      throw e
    }
    zip.close()
    return { ...Project.openFolder(folder), folder }
  } catch (e) {
    try {
      zip.close()
    } catch {
      // Already closed.
    }
    throw e
  }
}

/** Open whatever was picked or double-clicked: a project folder, its project.artex, or a packed .artex file. */
export function openPath(target: string): { id: string; copy: boolean; unpacked?: string } {
  const full = path.resolve(target.trim().replace(/^"(.*)"$/, '$1'))
  if (!fs.existsSync(full)) throw new Error(`"${full}" isn't there`)
  if (fs.statSync(full).isDirectory()) return Project.openFolder(full)
  if (isZip(full)) {
    const r = unpackProject(full)
    return { id: r.id, copy: r.copy, unpacked: r.folder }
  }
  if (path.extname(full).toLowerCase() === EXT) return Project.openFolder(path.dirname(full))
  throw new Error(`"${path.basename(full)}" isn't an Artex project`)
}

/** An .artex file sent by the window (dropped on the project picker): unpacked into the library. */
export function openUpload(data: Buffer) {
  const dir = path.join(HOME, 'tmp')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `upload-${randomBytes(4).toString('hex')}${EXT}`)
  fs.writeFileSync(file, data)
  try {
    if (!isZip(file)) throw new Error("That file isn't an Artex project")
    const r = unpackProject(file)
    return { id: r.id, copy: r.copy, unpacked: r.folder }
  } finally {
    fs.rmSync(file, { force: true })
  }
}

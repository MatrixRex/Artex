/** The project's text files: the shared, git-friendly copy of project.db (docs/save-system.md).
 *
 *   project.artex          manifest: format, id and the shared meta (name, settings, concept, …)
 *   board/frames.json      every frame
 *   board/cards/<id>.json  one card: its row, its versions, and each version's marks and paint layers
 *   board/loose.json       versions with no card (a deleted card's history), and marks / layers of missing versions
 *
 * project.db (in .artex/) stays the working store every module reads and writes. A flush writes the text from it
 * (only the files whose content changed); when the text changes from outside (a git pull or restore, a copy over the
 * top) the db is rebuilt from it. Outside changes win over edits not flushed yet. Live fields (busy, status, error)
 * and the local meta (rev, edited, preview_rev) stay out of the text.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { tx } from './db.ts'
import type { Project } from './project.ts'

export const FORMAT = 1
export const MANIFEST = 'project.artex'
export const CACHE = '.artex'
const BOARD = 'board'
const CARDS = 'board/cards'
const FRAMES = 'board/frames.json'
const LOOSE = 'board/loose.json'
const STATE = `${CACHE}/state.json`
/** Meta that changes on every edit or only describes this machine's cache. */
const LOCAL_META = new Set(['rev', 'edited', 'preview_rev'])

const FLUSH_MS = 500
const POLL_MS = 5_000
const WATCH_MS = 300

type Row = Record<string, unknown>
type Text = Map<string, string>

const sha = (s: string) => createHash('sha1').update(s).digest('hex')

/** JSON with object keys sorted at every level, so the same board always gives the same bytes. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon)
  if (v && typeof v === 'object') {
    const out: Row = {}
    for (const k of Object.keys(v).sort()) out[k] = canon((v as Row)[k])
    return out
  }
  return v
}

const stringify = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
const parse = (s: string) => JSON.parse(s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

/** Hash of a whole text set, independent of the order files were read in. */
function hashOf(text: Text) {
  const h = createHash('sha1')
  for (const rel of [...text.keys()].sort()) h.update(rel).update('\0').update(sha(text.get(rel)!)).update('\0')
  return h.digest('hex')
}

const isText = (rel: string) => rel === MANIFEST || rel === FRAMES || rel === LOOSE || (rel.startsWith(`${CARDS}/`) && rel.endsWith('.json'))

/** File name of a card: its id, which is already a slug ([\p{L}\p{N}_]). */
const cardFile = (id: string) => `${CARDS}/${id}.json`

// -- db → text ----------------------------------------------------------------

const json = (s: unknown, fallback: unknown) => {
  if (typeof s !== 'string' || !s) return fallback
  try {
    return JSON.parse(s)
  } catch {
    return fallback
  }
}

/** The text files of a project, from its db. */
export function render(p: Project): Text {
  const db = p.db
  const out: Text = new Map()

  const meta: Row = {}
  for (const r of db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]) {
    if (!LOCAL_META.has(r.key)) meta[r.key] = json(r.value, r.value)
  }
  out.set(MANIFEST, stringify({ format: FORMAT, app: 'Artex', id: p.id, meta: canon(meta) }))

  const frames = db.prepare('SELECT id, name, x, y, w, h, created FROM frames ORDER BY created, id').all() as Row[]
  out.set(FRAMES, stringify({ frames: frames.map((f) => ({ id: f.id, name: f.name, x: f.x, y: f.y, w: f.w, h: f.h, created: f.created })) }))

  const marks = new Map<string, Row>()
  for (const r of db.prepare('SELECT * FROM marks').all() as Row[]) marks.set(r.image as string, r)
  const tldraw = new Map<string, Row>()
  for (const r of db.prepare('SELECT * FROM marks_tldraw').all() as Row[]) tldraw.set(r.image as string, r)
  const paint = new Map<string, Row[]>()
  for (const r of db.prepare('SELECT * FROM paint_layers ORDER BY sort, id').all() as Row[]) {
    const list = paint.get(r.image as string) ?? []
    list.push(r)
    paint.set(r.image as string, list)
  }

  // The stack a marks / paint row names, kept only where it isn't the card the version is filed under.
  const owner = (row: Row, holder: string | null) => (row.stack !== holder ? { stack: row.stack } : {})
  const version = (img: Row, holder: string | null) => {
    const id = img.id as string
    const m = marks.get(id)
    const t = tldraw.get(id)
    const layers = paint.get(id)
    marks.delete(id)
    tldraw.delete(id)
    paint.delete(id)
    return {
      id, file: img.file, w: img.w, h: img.h, op: img.op, parents: json(img.parents, []), prompt: img.prompt,
      resolved: img.resolved, params: canon(json(img.params, {})), ...(img.media ? { media: canon(json(img.media, {})) } : {}), created: img.created,
      ...(holder === null ? { stack: img.stack } : {}),
      ...(m ? { marks: { ...owner(m, holder), w: m.w, stamp: m.stamp, records: canon(json(m.records, [])) } } : {}),
      ...(t ? { marks_tldraw: { ...owner(t, holder), w: t.w, stamp: t.stamp, saved: t.saved, records: canon(json(t.records, [])) } } : {}),
      ...(layers?.length
        ? { paint: layers.map((l) => ({ id: l.id, ...owner(l, holder), name: l.name, file: l.file, opacity: l.opacity, blend: l.blend, sort: l.sort, visible: l.visible, stamp: l.stamp })) }
        : {}),
    }
  }

  const images = db.prepare('SELECT * FROM images ORDER BY created, rowid').all() as Row[]
  const byStack = new Map<string, Row[]>()
  for (const img of images) {
    const list = byStack.get(img.stack as string) ?? []
    list.push(img)
    byStack.set(img.stack as string, list)
  }
  for (const s of db.prepare('SELECT * FROM stacks').all() as Row[]) {
    const id = s.id as string
    const versions = (byStack.get(id) ?? []).map((img) => version(img, id))
    byStack.delete(id)
    out.set(cardFile(id), stringify({
      id, kind: s.kind, label: s.label, description: s.description, ...(s.category ? { category: s.category } : {}), sort: s.sort, created: s.created,
      origin: s.origin, active_image: s.active_image, x: s.x, y: s.y, w: s.w, h: s.h, frame: s.frame, hidden: !!s.hidden,
      data: canon(json(s.data, {})), versions,
    }))
  }

  // Versions whose card is gone (or never had one), then marks and layers whose version is gone.
  const loose = [...byStack.values()].flat().sort((a, b) => (a.created as number) - (b.created as number) || images.indexOf(a) - images.indexOf(b))
  const looseVersions = loose.map((img) => version(img, null))
  const strayMarks = [...marks.values()].map((m) => ({ image: m.image, stack: m.stack, w: m.w, stamp: m.stamp, records: canon(json(m.records, [])) }))
  const strayTldraw = [...tldraw.values()].map((t) => ({ image: t.image, stack: t.stack, w: t.w, stamp: t.stamp, saved: t.saved, records: canon(json(t.records, [])) }))
  const strayPaint = [...paint.values()].flat()
    .map((l) => ({ id: l.id, image: l.image, stack: l.stack, name: l.name, file: l.file, opacity: l.opacity, blend: l.blend, sort: l.sort, visible: l.visible, stamp: l.stamp }))
  if (looseVersions.length || strayMarks.length || strayTldraw.length || strayPaint.length) {
    out.set(LOOSE, stringify({
      versions: looseVersions,
      ...(strayMarks.length ? { marks: strayMarks } : {}),
      ...(strayTldraw.length ? { marks_tldraw: strayTldraw } : {}),
      ...(strayPaint.length ? { paint: strayPaint } : {}),
    }))
  }
  return out
}

// -- text → db ----------------------------------------------------------------

const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d)
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const strOrNull = (v: unknown) => (typeof v === 'string' ? v : null)
const arr = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])

/** Replace the board in project.db with the one in the text (a broken file's entry is the db's own copy). */
function rebuild(p: Project, text: Text) {
  const db = p.db
  const live = new Map<string, Row>()
  for (const r of db.prepare('SELECT id, busy, status, error FROM stacks').all() as Row[]) live.set(r.id as string, r)

  tx(db, () => {
    for (const { key } of db.prepare('SELECT key FROM meta').all() as { key: string }[]) {
      if (!LOCAL_META.has(key)) db.prepare('DELETE FROM meta WHERE key = ?').run(key)
    }
    const m = parse(text.get(MANIFEST) ?? '{}') as { meta?: Row }
    const insMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    for (const [k, v] of Object.entries(m.meta ?? {})) if (!LOCAL_META.has(k)) insMeta.run(k, JSON.stringify(v))

    for (const t of ['frames', 'marks', 'marks_tldraw', 'paint_layers', 'images', 'stacks']) db.exec(`DELETE FROM ${t}`)
    const insFrame = db.prepare('INSERT OR REPLACE INTO frames (id, name, x, y, w, h, created) VALUES (?,?,?,?,?,?,?)')
    for (const f of arr((parse(text.get(FRAMES) ?? '{}') as Row).frames)) {
      if (typeof f.id === 'string') insFrame.run(f.id, str(f.name), num(f.x), num(f.y), num(f.w, 800), num(f.h, 600), num(f.created))
    }

    const insStack = db.prepare(
      `INSERT OR REPLACE INTO stacks (id, sort, kind, label, description, category, active_image, data, busy, error, status, origin, created, x, y, w, h, frame, hidden)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    const insImage = db.prepare('INSERT OR REPLACE INTO images (id, stack, file, w, h, op, parents, prompt, resolved, params, media, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    const insMarks = db.prepare('INSERT OR REPLACE INTO marks (image, stack, w, stamp, records) VALUES (?,?,?,?,?)')
    const insTldraw = db.prepare('INSERT OR REPLACE INTO marks_tldraw (image, stack, w, stamp, records, saved) VALUES (?,?,?,?,?,?)')
    const insPaint = db.prepare('INSERT OR REPLACE INTO paint_layers (id, image, stack, name, file, opacity, blend, sort, visible, stamp) VALUES (?,?,?,?,?,?,?,?,?,?)')
    const marksOf = (m: Row | undefined, image: string, holder: string | null) => {
      if (m && typeof m === 'object') insMarks.run(image, str(m.stack, holder ?? ''), num(m.w), num(m.stamp), JSON.stringify(m.records ?? []))
    }
    const tldrawOf = (t: Row | undefined, image: string, holder: string | null) => {
      if (t && typeof t === 'object') insTldraw.run(image, str(t.stack, holder ?? ''), num(t.w), num(t.stamp), JSON.stringify(t.records ?? []), num(t.saved))
    }
    const paintOf = (l: Row, image: string, holder: string | null) => {
      if (typeof l.id === 'string' && typeof l.file === 'string') {
        insPaint.run(l.id, image, str(l.stack, holder ?? ''), str(l.name), l.file, num(l.opacity, 1), str(l.blend, 'normal'), num(l.sort), num(l.visible, 1), num(l.stamp))
      }
    }
    const versionOf = (v: Row, holder: string | null) => {
      if (typeof v.id !== 'string' || typeof v.file !== 'string') return
      const stack = holder ?? strOrNull(v.stack)
      insImage.run(v.id, stack, v.file, num(v.w), num(v.h), str(v.op, 'import'), JSON.stringify(Array.isArray(v.parents) ? v.parents : []),
        str(v.prompt), str(v.resolved), JSON.stringify(v.params && typeof v.params === 'object' ? v.params : {}),
        v.media && typeof v.media === 'object' && typeof (v.media as Row).type === 'string' ? JSON.stringify(v.media) : '', num(v.created))
      marksOf(v.marks as Row | undefined, v.id, holder ?? strOrNull(v.stack))
      tldrawOf(v.marks_tldraw as Row | undefined, v.id, holder ?? strOrNull(v.stack))
      for (const l of arr(v.paint)) paintOf(l, v.id, holder ?? strOrNull(v.stack))
    }

    for (const [rel, s] of text) {
      if (!rel.startsWith(`${CARDS}/`)) continue
      const c = parse(s) as Row
      if (typeof c.id !== 'string') continue
      const l = live.get(c.id)
      insStack.run(c.id, num(c.sort), str(c.kind, 'image'), str(c.label), str(c.description), str(c.category), str(c.active_image),
        JSON.stringify(c.data && typeof c.data === 'object' ? c.data : {}), num(l?.busy), str(l?.error), str(l?.status), str(c.origin),
        num(c.created), numOrNull(c.x), numOrNull(c.y), numOrNull(c.w), numOrNull(c.h), strOrNull(c.frame), c.hidden ? 1 : 0)
      for (const v of arr(c.versions)) versionOf(v, c.id)
    }
    if (text.has(LOOSE)) {
      const l = parse(text.get(LOOSE)!) as Row
      for (const v of arr(l.versions)) versionOf(v, null)
      for (const m of arr(l.marks)) if (typeof m.image === 'string') marksOf(m, m.image, null)
      for (const t of arr(l.marks_tldraw)) if (typeof t.image === 'string') tldrawOf(t, t.image, null)
      for (const x of arr(l.paint)) if (typeof x.image === 'string') paintOf(x, x.image, null)
    }
  })
}

// -- the sync -------------------------------------------------------------------

interface Stamp { size: number; mtime: number }

export class TextSync {
  /** Content hash of each text file as we last wrote or read it. */
  private known = new Map<string, string>()
  private stamps = new Map<string, Stamp>()
  /** Hash of the whole text set as we last wrote or read it. */
  private hash = ''
  private changes = -1
  private flushTimer: NodeJS.Timeout | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  private watcher: fs.FSWatcher | null = null
  private closed = false
  /** Text files that didn't parse (a merge conflict left in them): not loaded, never overwritten. */
  broken = new Map<string, string>()

  constructor(private p: Project) {}

  private abs(rel: string) {
    return path.join(this.p.folder, rel)
  }

  /** On open: load the text into the db if it changed since we last saw it, else write the text from the db. */
  open() {
    const text = this.read()
    const state = this.readState()
    if (!text.has(MANIFEST)) this.flush()
    else if (hashOf(text) !== state.hash || state.format !== FORMAT) this.load(text)
    else {
      this.adopt(text)
      this.flush()
    }
    this.watch()
    this.poll = setInterval(() => this.changed() && this.flush(), POLL_MS)
    this.poll.unref()
  }

  close() {
    this.closed = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.watchTimer) clearTimeout(this.watchTimer)
    if (this.poll) clearInterval(this.poll)
    this.watcher?.close()
  }

  /** A change was made: write the text soon. */
  schedule() {
    if (this.closed || this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, FLUSH_MS)
    this.flushTimer.unref?.()
  }

  /** Write the text now (if anything changed). Outside edits to the text are loaded first and win. */
  flush() {
    if (this.closed) return
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.outsideChange()) return
    this.changes = this.dbChanges()
    const text = render(this.p)
    let wrote = false
    for (const [rel, s] of text) {
      if (this.broken.has(rel)) continue
      const h = sha(s)
      if (this.known.get(rel) === h && fs.existsSync(this.abs(rel))) continue
      this.write(rel, s)
      this.known.set(rel, h)
      wrote = true
    }
    for (const rel of [...this.known.keys()]) {
      if (text.has(rel) || this.broken.has(rel)) continue
      fs.rmSync(this.abs(rel), { force: true })
      this.known.delete(rel)
      this.stamps.delete(rel)
      wrote = true
    }
    const hash = hashOf(text)
    if (wrote || hash !== this.hash) {
      this.hash = hash
      this.saveState()
    }
  }

  /** Re-check the folder now (after git touched it). */
  check() {
    if (!this.closed) this.outsideChange()
  }

  private dbChanges() {
    return (this.p.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
  }

  /** The db was written since the last flush (catches writes that didn't call touch()). */
  private changed() {
    return this.dbChanges() !== this.changes
  }

  /** If any text file changed on disk since we wrote or read it, load the text into the db. */
  private outsideChange() {
    const now = this.listStamps()
    let differ = now.size !== this.stamps.size
    if (!differ) for (const [rel, s] of now) {
      const k = this.stamps.get(rel)
      if (!k || k.size !== s.size || k.mtime !== s.mtime) {
        differ = true
        break
      }
    }
    if (!differ) return false
    const text = this.read()
    if (hashOf(text) === this.hash && [...this.broken.keys()].every((r) => text.has(r))) {
      // Same content (touched, or our own write landing): just remember the new stamps.
      this.stamps = now
      return false
    }
    console.log(`[store] ${this.p.id}: the project files changed outside Artex, reloading`)
    this.load(text)
    return true
  }

  private load(text: Text) {
    this.broken.clear()
    for (const [rel, s] of text) {
      try {
        const v = parse(s)
        if (!v || typeof v !== 'object') throw new Error('not an object')
        if (rel === MANIFEST && typeof (v as Row).format === 'number' && ((v as Row).format as number) > FORMAT) {
          throw new Error(`made by a newer Artex (format ${(v as Row).format})`)
        }
      } catch (e) {
        this.broken.set(rel, (e as Error).message)
      }
    }
    for (const [rel, why] of this.broken) console.log(`[store] ${this.p.id}: ${rel} could not be read (${why}); keeping what was there`)
    // A broken file loads as what the db already has for it.
    const own = this.broken.size ? render(this.p) : null
    const use: Text = new Map(text)
    for (const rel of this.broken.keys()) {
      const mine = own!.get(rel)
      if (mine) use.set(rel, mine)
      else use.delete(rel)
    }
    rebuild(this.p, use)
    // Card files from before one picture card (an old copy, a git restore) load in the current shape.
    this.p.migrateCards()
    this.p.migrateMedia()
    this.p.migrateChats()
    this.adopt(text)
    this.changes = this.dbChanges()
    this.saveState()
    this.p.touch()
  }

  /** Take the text on disk as the last known state. */
  private adopt(text: Text) {
    this.known.clear()
    for (const [rel, s] of text) this.known.set(rel, sha(s))
    this.hash = hashOf(text)
    this.stamps = this.listStamps()
  }

  private textFiles(): string[] {
    const out: string[] = []
    if (fs.existsSync(this.abs(MANIFEST))) out.push(MANIFEST)
    if (fs.existsSync(this.abs(FRAMES))) out.push(FRAMES)
    if (fs.existsSync(this.abs(LOOSE))) out.push(LOOSE)
    const dir = this.abs(CARDS)
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) out.push(`${CARDS}/${f}`)
    return out
  }

  private listStamps() {
    const out = new Map<string, Stamp>()
    for (const rel of this.textFiles()) {
      const st = fs.statSync(this.abs(rel), { throwIfNoEntry: false })
      if (st) out.set(rel, { size: st.size, mtime: st.mtimeMs })
    }
    return out
  }

  private read(): Text {
    const out: Text = new Map()
    for (const rel of this.textFiles()) {
      try {
        out.set(rel, fs.readFileSync(this.abs(rel), 'utf8'))
      } catch {
        // Gone between listing and reading: treated as removed.
      }
    }
    return out
  }

  private write(rel: string, s: string) {
    const full = this.abs(rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    const tmp = `${full}.${randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, s)
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(tmp, full)
        break
      } catch (e) {
        // Windows: another program (git, an editor, a virus scanner) has the file open for a moment.
        if (i >= 5) {
          fs.rmSync(tmp, { force: true })
          throw e
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1))
      }
    }
    const st = fs.statSync(full)
    this.stamps.set(rel, { size: st.size, mtime: st.mtimeMs })
  }

  private readState(): { hash?: string; format?: number } {
    try {
      return JSON.parse(fs.readFileSync(this.abs(STATE), 'utf8'))
    } catch {
      return {}
    }
  }

  private saveState() {
    fs.mkdirSync(this.abs(CACHE), { recursive: true })
    fs.writeFileSync(this.abs(STATE), JSON.stringify({ format: FORMAT, hash: this.hash }))
  }

  /** Watch the text for outside changes (git, a copy over the top, an editor). */
  private watch() {
    try {
      this.watcher = fs.watch(this.p.folder, { recursive: true }, (_e, name) => {
        const rel = String(name ?? '').replace(/\\/g, '/')
        if (rel && !(isText(rel) || rel === BOARD || rel === CARDS)) return
        if (this.watchTimer) clearTimeout(this.watchTimer)
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null
          this.check()
        }, WATCH_MS)
      })
      this.watcher.on('error', () => this.watcher?.close())
    } catch (e) {
      console.log(`[store] ${this.p.id}: can't watch the folder (${(e as Error).message}); outside changes load on the next open`)
    }
  }
}

// -- folder layout ---------------------------------------------------------------

/** The id and name a project folder's manifest gives (empty for one from before the text files). */
export function manifest(folder: string): { id?: string; name?: string } {
  try {
    const m = parse(fs.readFileSync(path.join(folder, MANIFEST), 'utf8')) as { id?: unknown; meta?: { name?: unknown } }
    return { id: typeof m.id === 'string' ? m.id : undefined, name: typeof m.meta?.name === 'string' ? m.meta.name : undefined }
  } catch {
    return {}
  }
}

/** True for a folder holding a project (text, a cache, or the layout from before the text files). */
export function isProjectFolder(dir: string) {
  return fs.existsSync(path.join(dir, MANIFEST)) || fs.existsSync(path.join(dir, CACHE, 'project.db')) || fs.existsSync(path.join(dir, 'project.db'))
}

/** Move the cache of a project from before the text files (project.db, thumbs, minis, preview) into .artex/. */
export function moveCache(folder: string) {
  const cache = path.join(folder, CACHE)
  fs.mkdirSync(cache, { recursive: true })
  // Hidden in Explorer, like .git (cosmetic, so failures are ignored).
  if (process.platform === 'win32') spawn('attrib', ['+h', cache], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
  const legacyDb = path.join(folder, 'project.db')
  if (fs.existsSync(legacyDb) && !fs.existsSync(path.join(cache, 'project.db'))) {
    // The db and its WAL move together; nothing has them open yet.
    for (const ext of ['', '-wal', '-shm']) {
      const from = legacyDb + ext
      if (fs.existsSync(from)) fs.renameSync(from, path.join(cache, 'project.db' + ext))
    }
  }
  for (const name of ['thumbs', 'minis', 'preview.webp']) {
    const from = path.join(folder, name)
    const to = path.join(cache, name)
    if (!fs.existsSync(from)) continue
    if (!fs.existsSync(to)) fs.renameSync(from, to)
    else fs.rmSync(from, { recursive: true, force: true })
  }
}

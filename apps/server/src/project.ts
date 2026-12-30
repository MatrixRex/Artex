/** A project: a folder with its text files (store.ts: project.artex and board/, the shared copy), images/ and paint/
 * (originals, never modified), and .artex/, this machine's cache: project.db, thumbs/ (512 px webp), minis/, preview.
 *
 * Images form a history graph (parents[]). A Stack is one card on the canvas that owns a chain of versions:
 * its kind (@studio/core kinds.ts) says what it holds: 'image' (generated / imported / concept / cut from a box on
 * another image), 'note' (the agent's answer in words, no images) or 'vector' (each version a vector document, see
 * vector.ts). A version's file is its poster (always a raster); what else it holds is its media.
 * Cards and frames are placed in page coordinates; the server places new ones, the canvas moves them.
 */
import type { UnityLink } from './unity.ts'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { DEFAULT_PROJECT_SETTINGS, type CardKind, type CardProps, type ImageEffects, type MarksLayer, type ProjectSettings, type ProjectSummary, type VersionMedia, type ChatMessage, kindSpec } from '@studio/core'
import { json, openDb, tx, type Db } from './db.ts'
import { events } from './events.ts'
import { PROJECTS_DIR, within } from './paths.ts'
import { lib } from './library.ts'
import { CACHE, isProjectFolder, MANIFEST, manifest, moveCache, TextSync } from './store.ts'

const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE images (
     id TEXT PRIMARY KEY, stack TEXT, file TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
     op TEXT NOT NULL, parents TEXT NOT NULL DEFAULT '[]', prompt TEXT NOT NULL DEFAULT '',
     resolved TEXT NOT NULL DEFAULT '', params TEXT NOT NULL DEFAULT '{}', created REAL NOT NULL);
   CREATE INDEX images_stack ON images(stack, created);
   CREATE TABLE stacks (
     id TEXT PRIMARY KEY, sort REAL NOT NULL, label TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
     category TEXT NOT NULL DEFAULT '', active_image TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}',
     busy INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', created REAL NOT NULL);`,
  `ALTER TABLE stacks ADD COLUMN kind TEXT NOT NULL DEFAULT 'asset';
   ALTER TABLE stacks ADD COLUMN x REAL;
   ALTER TABLE stacks ADD COLUMN y REAL;
   ALTER TABLE stacks ADD COLUMN w REAL;
   ALTER TABLE stacks ADD COLUMN h REAL;
   ALTER TABLE stacks ADD COLUMN frame TEXT;
   ALTER TABLE stacks ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE stacks ADD COLUMN status TEXT NOT NULL DEFAULT '';
   ALTER TABLE stacks ADD COLUMN origin TEXT NOT NULL DEFAULT '';
   CREATE TABLE frames (
     id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', x REAL NOT NULL, y REAL NOT NULL,
     w REAL NOT NULL, h REAL NOT NULL, created REAL NOT NULL);`,
  `CREATE TABLE marks (
     image TEXT PRIMARY KEY, stack TEXT NOT NULL, w REAL NOT NULL, stamp REAL NOT NULL, records TEXT NOT NULL);`,
  // The tldraw copy of a drawing layer, kept when the Leafer canvas first saves it in its own format.
  `CREATE TABLE marks_tldraw (
     image TEXT PRIMARY KEY, stack TEXT NOT NULL, w REAL NOT NULL, stamp REAL NOT NULL, records TEXT NOT NULL, saved REAL NOT NULL);`,
  // Paint layers of an image version (paint.ts).
  `CREATE TABLE paint_layers (
     id TEXT PRIMARY KEY, image TEXT NOT NULL, stack TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', file TEXT NOT NULL,
     opacity REAL NOT NULL DEFAULT 1, blend TEXT NOT NULL DEFAULT 'normal', sort REAL NOT NULL,
     visible INTEGER NOT NULL DEFAULT 1, stamp REAL NOT NULL);
   CREATE INDEX paint_layers_image ON paint_layers(image, sort);`,
  // A card made without a kind is an image card. (Asset cards become image cards in migrateCards, which needs to
  // see the old kind to keep their polycount and size.)
  `CREATE TABLE stacks_new (
     id TEXT PRIMARY KEY, sort REAL NOT NULL, kind TEXT NOT NULL DEFAULT 'image', label TEXT NOT NULL DEFAULT '',
     description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', active_image TEXT NOT NULL DEFAULT '',
     data TEXT NOT NULL DEFAULT '{}', busy INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', created REAL NOT NULL,
     x REAL, y REAL, w REAL, h REAL, frame TEXT, hidden INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '',
     origin TEXT NOT NULL DEFAULT '');
   INSERT INTO stacks_new (id, sort, kind, label, description, category, active_image, data, busy, error, created, x, y, w, h, frame, hidden, status, origin)
     SELECT id, sort, kind, label, description, category, active_image, data, busy, error,
       created, x, y, w, h, frame, hidden, status, origin FROM stacks;
   DROP TABLE stacks;
   ALTER TABLE stacks_new RENAME TO stacks;`,
  // What a version holds besides its poster (JSON VersionMedia, '' for none); vector params.doc / svg move into it
  // (migrateMedia).
  `ALTER TABLE images ADD COLUMN media TEXT NOT NULL DEFAULT '';`,
  // Frames can collapse into a folder to hide their cards and release their decoded image RAM.
  `ALTER TABLE frames ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 0;`,
]

export type ImageOp =
  | 'import' | 'crop' | 'annotate' | 'mask' | 'extract' | 'refine' | 'solid' | 'generate' | 'variation' | 'edit'
  | 'inpaint' | 'remove_bg' | 'upscale' | 'branch' | 'view' | 'vector' | 'paint' | 'poster' | 'render' | 'rerender' | 'composite'

export interface ImageRow {
  id: string
  stack: string | null
  file: string
  w: number
  h: number
  op: ImageOp
  parents: string[]
  prompt: string
  resolved: string
  params: Record<string, unknown>
  /** What the version holds besides its poster (the file): a vector's document and SVG. */
  media: VersionMedia | null
  created: number
}

/** A version row's media, from the params of a vector version made before the media field (doc / svg moved out of
 *  them). Null: nothing to move. */
export function migrateMedia(params: Record<string, unknown>): { media: VersionMedia; params: Record<string, unknown> } | null {
  const files: Record<string, string> = {}
  for (const k of ['doc', 'svg']) if (typeof params[k] === 'string' && params[k]) files[k] = params[k] as string
  if (!Object.keys(files).length) return null
  const rest = { ...params }
  delete rest.doc
  delete rest.svg
  return { media: { type: 'vector', files }, params: rest }
}

/** A note card from before chat cards (kind 'note': label its title, description the answer) as a chat with one agent
 *  message. Null: not a note. */
export function noteToChat(r: { kind: string; description: string; created: number; data: Record<string, unknown> }) {
  if (r.kind !== 'note') return null
  const thread: ChatMessage[] = Array.isArray(r.data.thread) ? (r.data.thread as ChatMessage[]) : r.description.trim() ? [{ role: 'agent', text: r.description, created: r.created }] : []
  return { kind: 'chat' as const, data: { ...r.data, thread } }
}

/** The media as stored ('' when none). */
export const mediaText = (m: VersionMedia | null | undefined) => (m && m.type ? JSON.stringify(m) : '')

/** What a card keeps besides its columns. Every field is optional and only stored when set (see slimData). */
export interface StackData {
  /** Marked as done (picked for a batch export). */
  final?: boolean
  /** The box this card was cut from: the image it is on and "x0,y0,x1,y1" (0-1) on it. */
  box?: { image: string; rect: string }
  /** A piece of a split character (character.ts): the main body in a T-pose (with the names of the parts left off it), or
   *  one separated part or weapon. Extract draws it again from its box. */
  character?: { role: 'body' | 'part'; parts?: string[] }
  /** Optional properties: polycount, size_m, category or any other. */
  props?: CardProps
  /** Live, non-destructive image processing effects (applied on render and export). */
  effects?: ImageEffects
  model_status?: string
  tags?: string[]
  rating?: number
  /** Multi-view turnaround (see views.ts). */
  views?: { images: Partial<Record<string, string>>; from: Partial<Record<string, string>>; busy: string[]; error: string }
  /** An empty card's pixel size (emptyCard.ts). */
  size?: { w: number; h: number }
  /** A chat card's messages (chat.ts). */
  thread?: ChatMessage[]
  /** The chat's pending question as the agent was asked it (chat.ts AnswerPayload), kept so Retry can ask again. */
  answerJob?: Record<string, unknown>
  /** A briefing chat (Chat mode): the agent first works out the requirements with the artist and proposes no work until
   *  they say go (chat.ts). */
  brief?: boolean
  /** When the card was deleted from the board (it is in the Archive, archive.ts). */
  deleted?: number
  /** Unity Link (unity.ts): the texture file in a Unity project the card replaces, and how the last send went. */
  unity?: UnityLink
  unity_status?: string
}

/** The data without the fields that hold nothing (false, '', 0, empty lists and objects, undefined). */
export function slimData(d: StackData): StackData {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(d)) {
    if (v === undefined || v === null || v === false || v === '' || v === 0) continue
    if (Array.isArray(v) && !v.length) continue
    if (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) continue
    out[k] = v
  }
  return out as StackData
}

/** Fields of the asset cards from before one picture card (docs/card-cleanup.md step 1). */
const OLD_FIELDS = ['approved', 'stage', 'keep', 'is_new', 'bbox', 'sheet_image', 'split_image', 'instances', 'detail', 'note', 'analysis', 'fixes',
  'analyzed_image', 'polycount', 'size_m']

/** A card row as it is now, from one in the old shape: kind 'asset' is 'image'; approved / APPROVED is final; bbox and
 *  sheet_image (the concept when empty) are the box; an asset's polycount, size and category are properties; instances
 *  above 1 go into the description; the stage, keep, note, the AI check and the rest are dropped. Null: nothing to change. */
export function migrateCard(r: { kind: string; description: string; category: string; data: Record<string, unknown> }, concept: string) {
  const d = r.data
  if (r.kind !== 'asset' && !r.category && !OLD_FIELDS.some((k) => k in d)) return null
  const asset = r.kind === 'asset'
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(d)) if (!OLD_FIELDS.includes(k)) out[k] = v
  if (d.approved === true || d.stage === 'APPROVED') out.final = true
  const rect = typeof d.bbox === 'string' ? d.bbox : ''
  const image = (typeof d.sheet_image === 'string' && d.sheet_image) || concept
  if (!out.box && rect && image) out.box = { image, rect }
  const props: CardProps = { ...((out.props as CardProps) ?? {}) }
  if (asset) {
    if (typeof d.polycount === 'number' && d.polycount > 0) props.polycount = d.polycount
    if (typeof d.size_m === 'number' && d.size_m > 0) props.size_m = d.size_m
  }
  if (r.category) props.category = r.category
  out.props = props
  let description = r.description
  const n = Number(d.instances)
  if (asset && n > 1 && !/×\d+ in the source/.test(description)) description = `${description}${description ? ' ' : ''}(×${n} in the source)`
  return { kind: asset ? 'image' : r.kind, description, category: '', data: slimData(out as StackData) }
}

export type StackKind = CardKind

export interface StackRow {
  id: string
  sort: number
  kind: StackKind
  label: string
  description: string
  category: string
  active_image: string
  data: StackData
  busy: boolean
  error: string
  /** Progress text while busy (e.g. "Writing prompts…"). */
  status: string
  /** Stack this one was made from (variation source), for the link line on the canvas. */
  origin: string
  created: number
  x: number | null
  y: number | null
  w: number | null
  h: number | null
  frame: string | null
  hidden: boolean
}

export interface FrameRow {
  id: string
  name: string
  x: number
  y: number
  w: number
  h: number
  collapsed: boolean
  created: number
}

type StackFields = Partial<Omit<StackRow, 'id' | 'data'>> & { data?: Partial<StackData> }

export const newId = () => randomBytes(6).toString('base64url').replace(/-/g, 'x')

export function slug(s: string) {
  return (s || '').trim().toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '') || 'asset'
}

const THUMB = 512
const MINI = 64
const open = new Map<string, Project>()
const IDLE_MS = 10 * 60_000
setInterval(() => Project.closeIdle(), 60_000).unref()

export class Project {
  readonly db: Db
  readonly text: TextSync
  /** Last time a request used this project (idle projects are closed, so their folders can be moved). */
  used = Date.now()
  /** The part of the board the user last had on screen (page coordinates, sent with each request; see layout.ts). */
  view: { x: number; y: number; w: number; h: number } | null = null
  private constructor(
    readonly id: string,
    readonly folder: string,
  ) {
    moveCache(folder)
    fs.mkdirSync(path.join(folder, 'images'), { recursive: true })
    fs.mkdirSync(path.join(folder, 'paint'), { recursive: true })
    fs.mkdirSync(path.join(folder, CACHE, 'thumbs'), { recursive: true })
    fs.mkdirSync(path.join(folder, CACHE, 'minis'), { recursive: true })
    this.db = openDb(path.join(folder, CACHE, 'project.db'), MIGRATIONS)
    this.text = new TextSync(this)
    this.text.open()
    this.migrateConcept()
    if (this.migrateCards() + this.migrateMedia() + this.migrateChats()) this.text.flush()
  }

  /** A file of this machine's cache (.artex/), e.g. 'preview.webp'. */
  cache(rel: string) {
    return path.join(this.folder, CACHE, rel)
  }

  // -- registry -------------------------------------------------------------
  // library.db's projects table says where each project is; folders in the library's projects/ are found by scanning.

  static get(id: string): Project {
    const cached = open.get(id)
    if (cached) {
      cached.used = Date.now()
      return cached
    }
    if (!/^[\w-]+$/.test(id)) throw new NotFound(`No project "${id}"`)
    const folder = folderOf(id)
    if (!isProjectFolder(folder)) throw new NotFound(`No project "${id}"`)
    const p = new Project(id, folder)
    open.set(id, p)
    register(id, folder, p.name)
    return p
  }

  /** A new project in `location` (a folder named after it), or in the library's projects/ folder. */
  static create(name: string, location?: string): Project {
    const base = slug(name).replace(/_/g, '-').slice(0, 40) || 'project'
    let id = base
    for (let n = 2; taken(id); n++) id = `${base}-${n}`
    let folder = path.join(PROJECTS_DIR, id)
    if (location) {
      if (!fs.existsSync(location) || !fs.statSync(location).isDirectory()) throw new Error(`No folder "${location}"`)
      const dir = fileName(name) || id
      folder = path.join(location, dir)
      for (let n = 2; fs.existsSync(folder); n++) folder = path.join(location, `${dir} ${n}`)
    }
    const p = new Project(id, folder)
    p.setMeta('name', name.trim() || id)
    p.setMeta('created', Date.now())
    p.text.flush()
    open.set(id, p)
    register(id, folder, p.name)
    return p
  }

  /** Open a project folder from anywhere. A copy of a project that's already listed gets an id of its own. */
  static openFolder(dir: string): { id: string; copy: boolean } {
    const folder = path.resolve(dir.trim().replace(/^"(.*)"$/, '$1'))
    if (path.basename(folder).toLowerCase() === MANIFEST && fs.existsSync(folder)) return Project.openFolder(path.dirname(folder))
    if (!isProjectFolder(folder)) throw new Error(`"${folder}" isn't an Artex project folder (it has no ${MANIFEST})`)
    const known = registered().find((r) => sameFolder(r.folder, folder))
    if (known) return { id: Project.get(known.id).id, copy: false }
    const m = manifest(folder)
    const wanted = /^[\w-]+$/.test(m.id ?? '') ? m.id! : slug(m.name || path.basename(folder)).replace(/_/g, '-').slice(0, 40) || 'project'
    // The id is free, or its folder is gone (the project was moved: this is its new place).
    const other = taken(wanted) ? folderOf(wanted) : ''
    let id = wanted
    const copy = !!other && isProjectFolder(other) && !sameFolder(other, folder)
    if (copy) {
      // In the library a folder is named by its id: keep that name when it's free.
      const own = path.basename(folder)
      if (sameFolder(path.dirname(folder), PROJECTS_DIR) && /^[\w-]+$/.test(own) && !taken(own, false)) id = own
      else for (let n = 2; taken(id); n++) id = `${wanted}-${n}`
    }
    if (other && !copy) Project.close(wanted)
    register(id, folder, m.name ?? id)
    // A copy writes its new id into its project.artex on open.
    const p = Project.get(id)
    p.text.flush()
    return { id: p.id, copy }
  }

  /** Point a listed project at the folder it moved to. */
  static locate(id: string, dir: string) {
    const folder = path.resolve(dir.trim().replace(/^"(.*)"$/, '$1'))
    if (!isProjectFolder(folder)) throw new Error(`"${folder}" isn't an Artex project folder (it has no ${MANIFEST})`)
    const other = registered().find((r) => sameFolder(r.folder, folder) && r.id !== id)
    if (other) throw new Error(`That folder is already in the list as "${other.name || other.id}"`)
    Project.close(id)
    register(id, folder, manifest(folder).name ?? id)
    return Project.get(id)
  }

  /** Take a project off the list; its folder stays where it is. */
  static forget(id: string) {
    Project.close(id)
    lib.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  /** Close an open project (it opens again on the next request). */
  static close(id: string) {
    const p = open.get(id)
    if (!p) return
    try {
      p.text.flush()
    } catch (e) {
      console.log(`[store] ${id}: couldn't write the project files: ${(e as Error).message}`)
    }
    p.text.close()
    p.db.close()
    open.delete(id)
  }

  /** Close the project and delete its folder (text, images, cache). */
  static removeFolder(id: string) {
    const p = Project.get(id)
    open.delete(id)
    p.text.close()
    p.db.close()
    fs.rmSync(p.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    lib.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  /** Every listed project, plus the ones in the library's projects/ folder. Missing folders are listed as missing. */
  static list(): ProjectSummary[] {
    if (fs.existsSync(PROJECTS_DIR)) {
      const listed = registered()
      for (const d of fs.readdirSync(PROJECTS_DIR)) {
        const folder = path.join(PROJECTS_DIR, d)
        if (!/^[\w-]+$/.test(d) || taken(d, false) || listed.some((r) => sameFolder(r.folder, folder))) continue
        if (isProjectFolder(folder)) register(d, folder, '')
      }
    }
    const wasOpen = new Set(open.keys())
    const out = registered()
      .map((r): ProjectSummary => {
        const inLibrary = sameFolder(path.dirname(r.folder), PROJECTS_DIR)
        let p: Project
        try {
          p = Project.get(r.id)
        } catch {
          return { id: r.id, name: r.name || r.id, created: 0, edited: r.opened, rev: 0, cover: 0, assets: 0, folder: r.folder, inLibrary, missing: true }
        }
        const { n } = p.db.prepare('SELECT COUNT(*) AS n FROM stacks WHERE hidden = 0').get() as { n: number }
        // Projects from before 'edited' was kept: their newest image.
        const edited = p.meta('edited', 0) || ((p.db.prepare('SELECT MAX(created) AS t FROM images').get() as { t: number | null }).t ?? 0)
        if (r.name !== p.name) lib.prepare('UPDATE projects SET name = ? WHERE id = ?').run(p.name, r.id)
        return { id: r.id, name: p.name, created: p.meta('created', 0), edited, rev: p.rev, cover: p.meta('cover', 0), assets: n, folder: p.folder, inLibrary }
      })
      .sort((a, b) => b.created - a.created)
    // Opened only to be listed: closed again, so their folders aren't held open.
    for (const id of open.keys()) if (!wasOpen.has(id)) Project.close(id)
    return out
  }

  /** The projects open now (background work such as the memory looks only at these, so it keeps none open). */
  static opened(): Project[] {
    return [...open.values()]
  }

  /** Close projects nobody has used for a while and that have no work running (a Windows folder that's open can't be moved). */
  static closeIdle(ms = IDLE_MS) {
    for (const p of [...open.values()]) {
      if (Date.now() - p.used < ms) continue
      const jobs = lib.prepare("SELECT 1 FROM jobs WHERE project = ? AND status IN ('queued', 'running') LIMIT 1").get(p.id)
      const busy = p.db.prepare('SELECT 1 FROM stacks WHERE busy = 1 LIMIT 1').get()
      let running: unknown = null
      try {
        running = lib.prepare("SELECT 1 FROM runs WHERE project = ? AND status = 'running' LIMIT 1").get(p.id)
      } catch {
        // No recipe runner in this process (scripts).
      }
      if (!jobs && !busy && !running) Project.close(p.id)
    }
  }

  // -- meta -----------------------------------------------------------------
  meta<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
    return r ? json(r.value, fallback) : fallback
  }

  setMeta(key: string, value: unknown) {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value))
  }

  get name() {
    return this.meta('name', this.id)
  }

  rename(name: string) {
    if (name.trim()) this.setMeta('name', name.trim())
  }

  get rev() {
    return this.meta('rev', 0)
  }

  /** Mark a change: bumps the revision, tells the open windows and writes the text files soon. */
  touch() {
    const rev = this.rev + 1
    this.setMeta('rev', rev)
    this.setMeta('edited', Date.now())
    events.emit({ type: 'project', project: this.id, rev })
    this.text?.schedule()
  }

  /** Write every open project's text files now (on quit). */
  static flushAll() {
    for (const p of open.values()) {
      try {
        p.text.flush()
      } catch (e) {
        console.log(`[store] ${p.id}: couldn't write the project files: ${(e as Error).message}`)
      }
    }
  }

  /** The project's settings (only the ones there are now: an older project's max_polycount is left out). */
  settings(): ProjectSettings {
    const saved = this.meta<Record<string, unknown>>('settings', {})
    const out = { ...DEFAULT_PROJECT_SETTINGS }
    for (const k of Object.keys(out) as (keyof ProjectSettings)[]) if (typeof saved[k] === 'string') out[k] = saved[k] as string
    return out
  }

  setSettings(patch: Partial<ProjectSettings>) {
    const s = this.settings()
    for (const k of Object.keys(DEFAULT_PROJECT_SETTINGS) as (keyof ProjectSettings)[]) {
      if (k in patch) (s as unknown as Record<string, unknown>)[k] = patch[k]
    }
    this.setMeta('settings', s)
  }

  conceptImage(): ImageRow | null {
    const id = this.meta('concept_image', '')
    return id ? this.image(id) : null
  }

  /** The image stack holding the concept and its earlier versions (created on demand). */
  conceptStack(): StackRow {
    const id = this.meta('concept_stack', '')
    const s = id ? this.stack(id) : null
    if (s) return s
    const row = this.insertStack('concept', { kind: 'image', label: 'Concept' })
    this.setMeta('concept_stack', row.id)
    return row
  }

  /** Older projects kept the concept as a loose image: give it (and earlier loose imports) a card. */
  migrateConcept() {
    const concept = this.meta('concept_image', '')
    if (!concept || this.meta('concept_stack', '')) return
    const s = this.conceptStack()
    this.db.prepare("UPDATE images SET stack = ? WHERE stack IS NULL AND op = 'import'").run(s.id)
    this.updateStack(s.id, { active_image: concept })
  }

  /** Cards in the old shape (asset cards, the asset fields) rewritten as they are now; true if any changed. Run on
   *  open and after the text is loaded (an old card file can come back with a git restore). */
  migrateCards() {
    const concept = this.meta('concept_image', '')
    const rows = this.db.prepare('SELECT id, kind, description, category, data FROM stacks').all() as { id: string; kind: string; description: string; category: string; data: string }[]
    const upd = this.db.prepare('UPDATE stacks SET kind = ?, description = ?, category = ?, data = ? WHERE id = ?')
    let n = 0
    tx(this.db, () => {
      for (const r of rows) {
        const m = migrateCard({ ...r, data: json(r.data, {}) }, concept)
        if (!m) continue
        upd.run(m.kind, m.description, m.category, JSON.stringify(m.data), r.id)
        n++
      }
    })
    if (n) console.log(`[project] ${this.id}: ${n} card${n > 1 ? 's' : ''} moved to one picture card`)
    return n
  }

  /** Note cards from before chat cards become chats with one agent message. The number changed. Run on open and after
   *  the text is loaded, like migrateCards. */
  migrateChats() {
    const rows = this.db.prepare(`SELECT id, kind, description, created, data FROM stacks WHERE kind = 'note'`).all() as { id: string; kind: string; description: string; created: number; data: string }[]
    const upd = this.db.prepare('UPDATE stacks SET kind = ?, data = ? WHERE id = ?')
    let n = 0
    tx(this.db, () => {
      for (const r of rows) {
        const c = noteToChat({ ...r, data: json(r.data, {}) })
        if (!c) continue
        upd.run(c.kind, JSON.stringify(slimData(c.data as StackData)), r.id)
        n++
      }
    })
    if (n) console.log(`[project] ${this.id}: ${n} note card${n > 1 ? 's' : ''} became chat cards`)
    return n
  }

  /** Vector versions from before the media field: their document and SVG move from params into media. The number
   *  changed. Run on open and after the text is loaded, like migrateCards. */
  migrateMedia() {
    const rows = this.db.prepare(`SELECT id, params FROM images WHERE media = '' AND (params LIKE '%"doc"%' OR params LIKE '%"svg"%')`).all() as { id: string; params: string }[]
    const upd = this.db.prepare('UPDATE images SET media = ?, params = ? WHERE id = ?')
    let n = 0
    tx(this.db, () => {
      for (const r of rows) {
        const m = migrateMedia(json(r.params, {}))
        if (!m) continue
        upd.run(mediaText(m.media), JSON.stringify(m.params), r.id)
        n++
      }
    })
    if (n) console.log(`[project] ${this.id}: ${n} vector version${n > 1 ? 's' : ''} moved to media`)
    return n
  }

  // -- files ----------------------------------------------------------------
  /** Absolute path of a project-relative file, or '' if it is outside the project. thumbs/ and minis/ are in the cache. */
  abs(rel: string) {
    if (!rel) return ''
    const p = path.resolve(this.folder, /^(thumbs|minis)[\\/]/.test(rel) ? `${CACHE}/${rel}` : rel)
    return within(this.folder, p) ? p : ''
  }

  imagePath(img: ImageRow | string | null | undefined) {
    const row = typeof img === 'string' ? this.image(img) : img
    return row ? path.join(this.folder, row.file) : ''
  }

  /** A version's own crop (versionCrop.ts) names its thumbnails apart, so a new crop never shows an old picture. */
  static thumbFile(img: ImageRow) {
    return `thumbs/${img.id}${cropTag(img)}.webp`
  }

  /** Make the 512 px thumbnail if it is missing (older images get theirs on first request). */
  static miniFile(img: ImageRow) {
    return `minis/${img.id}${cropTag(img)}.webp`
  }

  /** The 64 px picture a zoomed-out canvas draws (made from the thumbnail on first request). */
  async ensureMini(img: ImageRow) {
    const out = this.abs(Project.miniFile(img))
    if (fs.existsSync(out)) return out
    const src = await this.ensureThumb(img)
    await sharp(src).resize(MINI, MINI, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toFile(out)
    return out
  }

  async ensureThumb(img: ImageRow) {
    const out = this.abs(Project.thumbFile(img))
    if (fs.existsSync(out)) return out
    await sharp(this.imagePath(img)).resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(out)
    return out
  }

  // -- images ---------------------------------------------------------------
  async addImage(o: {
    data: Buffer
    op: ImageOp
    stack?: string | null
    parents?: string[]
    prompt?: string
    resolved?: string
    params?: Record<string, unknown>
    /** What the version holds besides its poster (written by the caller under images/). */
    media?: VersionMedia | null
    ext?: string
    created?: number
    /** Reuse an existing file instead of writing data (branching shares the immutable original). */
    file?: string
  }): Promise<ImageRow> {
    const meta = await sharp(o.file ? path.join(this.folder, o.file) : o.data).metadata()
    if (!meta.width || !meta.height) throw new Error('Not an image')
    // An edit of an animation's sheet keeps its grid (not its source GIF): the version it was made from has it.
    if (o.media === undefined && o.stack) {
      const holds = kindSpec(this.stack(o.stack)?.kind ?? '').media
      const from = holds ? (o.parents ?? []).map((id) => this.image(id)).find((p) => p?.media?.type === holds) : null
      if (from?.media && holds === 'animation') o = { ...o, media: { type: holds, files: {}, meta: from.media.meta } }
    }
    const id = newId()
    let file = o.file
    if (!file) {
      const ext = o.ext ?? (meta.format === 'jpeg' ? '.jpg' : meta.format === 'webp' ? '.webp' : '.png')
      file = `images/${id}${ext}`
      fs.writeFileSync(path.join(this.folder, file), o.data)
    }
    const row: ImageRow = {
      id, stack: o.stack ?? null, file, w: meta.width, h: meta.height, op: o.op, parents: o.parents ?? [],
      prompt: o.prompt ?? '', resolved: o.resolved ?? '', params: o.params ?? {}, media: o.media ?? null, created: o.created ?? Date.now(),
    }
    this.db
      .prepare('INSERT INTO images (id, stack, file, w, h, op, parents, prompt, resolved, params, media, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(row.id, row.stack, row.file, row.w, row.h, row.op, JSON.stringify(row.parents), row.prompt, row.resolved, JSON.stringify(row.params), mediaText(row.media), row.created)
    await this.ensureThumb(row).catch((e) => console.log(`[project] thumbnail failed: ${(e as Error).message}`))
    return row
  }

  /** Change a version's media in place (its settings, such as an animation's grid; the files stay). */
  setMedia(id: string, media: VersionMedia | null) {
    this.db.prepare('UPDATE images SET media = ? WHERE id = ?').run(mediaText(media), id)
  }

  image(id: string): ImageRow | null {
    const r = this.db.prepare('SELECT * FROM images WHERE id = ?').get(id)
    return r ? imageRow(r) : null
  }

  imageByFile(file: string): ImageRow | null {
    const r = this.db.prepare('SELECT * FROM images WHERE file = ? ORDER BY created LIMIT 1').get(file)
    return r ? imageRow(r) : null
  }

  // -- drawing layers (marks pinned to an image version) ------------------------
  marks(image: string): MarksLayer | null {
    const r = this.db.prepare('SELECT w, stamp, records FROM marks WHERE image = ?').get(image) as { w: number; stamp: number; records: string } | undefined
    return r ? { w: r.w, stamp: r.stamp, records: json(r.records, []) } : null
  }

  /** Images of a stack that have a drawing layer. */
  markedImages(stack: string): Set<string> {
    return new Set((this.db.prepare('SELECT image FROM marks WHERE stack = ?').all(stack) as { image: string }[]).map((r) => r.image))
  }

  /** Keep the tldraw copy of a layer before it is replaced by one in another format (once per image). */
  backupTldrawMarks(image: string) {
    const cur = this.marks(image)
    if (!cur || !cur.records.some(isTldrawRecord)) return
    this.db
      .prepare('INSERT OR IGNORE INTO marks_tldraw (image, stack, w, stamp, records, saved) SELECT image, stack, w, stamp, records, ? FROM marks WHERE image = ?')
      .run(Date.now(), image)
  }

  setMarks(image: string, stack: string, layer: MarksLayer | null) {
    if (!layer || !layer.records.length) this.db.prepare('DELETE FROM marks WHERE image = ?').run(image)
    else
      this.db
        .prepare('INSERT INTO marks (image, stack, w, stamp, records) VALUES (?,?,?,?,?) ON CONFLICT(image) DO UPDATE SET stack=excluded.stack, w=excluded.w, stamp=excluded.stamp, records=excluded.records')
        .run(image, stack, layer.w, layer.stamp, JSON.stringify(layer.records))
  }

  stackImages(stack: string): ImageRow[] {
    return this.db.prepare('SELECT * FROM images WHERE stack = ? ORDER BY created, rowid').all(stack).map(imageRow)
  }

  /** Points a version at another file of itself (its crop, versionCrop.ts); the files themselves never change. */
  setImageFile(id: string, file: string, w: number, h: number, params: Record<string, unknown>) {
    this.db.prepare('UPDATE images SET file = ?, w = ?, h = ?, params = ? WHERE id = ?').run(file, w, h, JSON.stringify(params), id)
  }

  updateImage(id: string, fields: { stack?: string | null; prompt?: string }) {
    const cur = this.image(id)
    if (!cur) return
    this.db.prepare('UPDATE images SET stack = ?, prompt = ? WHERE id = ?').run(fields.stack !== undefined ? fields.stack : cur.stack, fields.prompt ?? cur.prompt, id)
  }

  // -- stacks ---------------------------------------------------------------
  stacks(opts: { kind?: StackKind; hidden?: boolean } = {}): StackRow[] {
    const where: string[] = []
    if (opts.kind) where.push('kind = ?')
    if (!opts.hidden) where.push('hidden = 0')
    return this.db
      .prepare(`SELECT * FROM stacks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sort, created`)
      .all(...(opts.kind ? [opts.kind] : []))
      .map(stackRow)
  }

  stack(id: string): StackRow | null {
    const r = this.db.prepare('SELECT * FROM stacks WHERE id = ?').get(id)
    return r ? stackRow(r) : null
  }

  /** Insert a stack with a unique id derived from `wanted`. */
  insertStack(wanted: string, fields: StackFields): StackRow {
    const base = slug(wanted).slice(0, 48)
    let id = base
    for (let n = 2; this.stack(id); n++) id = `${base}_${n}`
    const { max } = this.db.prepare('SELECT MAX(sort) AS max FROM stacks').get() as { max: number | null }
    const row: StackRow = {
      id, sort: fields.sort ?? (max ?? 0) + 1, kind: fields.kind ?? 'image', label: fields.label ?? '',
      description: fields.description ?? '', category: fields.category ?? '', active_image: fields.active_image ?? '',
      data: slimData({ ...fields.data }), busy: fields.busy ?? false, error: fields.error ?? '',
      status: fields.status ?? '', origin: fields.origin ?? '', created: fields.created ?? Date.now(),
      x: fields.x ?? null, y: fields.y ?? null, w: fields.w ?? null, h: fields.h ?? null, frame: fields.frame ?? null,
      hidden: fields.hidden ?? false,
    }
    this.db
      .prepare(
        `INSERT INTO stacks (id, sort, kind, label, description, category, active_image, data, busy, error, status, origin, created, x, y, w, h, frame, hidden)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(row.id, row.sort, row.kind, row.label, row.description, row.category, row.active_image, JSON.stringify(row.data),
        row.busy ? 1 : 0, row.error, row.status, row.origin, row.created, row.x, row.y, row.w, row.h, row.frame, row.hidden ? 1 : 0)
    return row
  }

  /** Update columns and/or merge into data. */
  updateStack(id: string, fields: StackFields) {
    const cur = this.stack(id)
    if (!cur) return
    const n = { ...cur, ...fields, data: slimData({ ...cur.data, ...fields.data }) }
    this.db
      .prepare(
        `UPDATE stacks SET sort=?, kind=?, label=?, description=?, category=?, active_image=?, data=?, busy=?, error=?, status=?, origin=?,
         x=?, y=?, w=?, h=?, frame=?, hidden=? WHERE id=?`,
      )
      .run(n.sort, n.kind, n.label, n.description, n.category, n.active_image, JSON.stringify(n.data), n.busy ? 1 : 0, n.error, n.status,
        n.origin, n.x, n.y, n.w, n.h, n.frame, n.hidden ? 1 : 0, id)
  }

  /** Delete stacks for good; their images stay on disk and in the history, detached. */
  deleteStacks(ids: string[]) {
    tx(this.db, () => {
      for (const id of ids) {
        this.db.prepare('UPDATE images SET stack = NULL WHERE stack = ?').run(id)
        this.db.prepare('DELETE FROM stacks WHERE id = ?').run(id)
      }
    })
  }

  // -- frames ---------------------------------------------------------------
  frames(): FrameRow[] {
    const rows = this.db.prepare('SELECT * FROM frames ORDER BY created').all() as unknown as (Omit<FrameRow, 'collapsed'> & { collapsed?: number | boolean })[]
    return rows.map((r) => ({ ...r, collapsed: Boolean(r.collapsed) }))
  }

  frame(id: string): FrameRow | null {
    const r = this.db.prepare('SELECT * FROM frames WHERE id = ?').get(id) as unknown as (Omit<FrameRow, 'collapsed'> & { collapsed?: number | boolean }) | undefined
    return r ? { ...r, collapsed: Boolean(r.collapsed) } : null
  }

  upsertFrame(f: Partial<FrameRow> & { id?: string }): FrameRow {
    const cur = f.id ? this.frame(f.id) : null
    const row: FrameRow = {
      id: f.id || newId(), name: f.name ?? cur?.name ?? '', x: f.x ?? cur?.x ?? 0, y: f.y ?? cur?.y ?? 0,
      w: f.w ?? cur?.w ?? 800, h: f.h ?? cur?.h ?? 600, collapsed: f.collapsed ?? cur?.collapsed ?? false,
      created: cur?.created ?? Date.now(),
    }
    this.db
      .prepare(`INSERT INTO frames (id, name, x, y, w, h, collapsed, created) VALUES (?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name, x=excluded.x, y=excluded.y, w=excluded.w, h=excluded.h, collapsed=excluded.collapsed`)
      .run(row.id, row.name, row.x, row.y, row.w, row.h, row.collapsed ? 1 : 0, row.created)
    return row
  }

  /** Remove a frame; its cards stay where they are. */
  deleteFrame(id: string) {
    this.db.prepare('UPDATE stacks SET frame = NULL WHERE frame = ?').run(id)
    this.db.prepare('DELETE FROM frames WHERE id = ?').run(id)
  }
}

export class NotFound extends Error {}

interface Registered { id: string; folder: string; name: string; opened: number }

const registered = () => lib.prepare('SELECT id, folder, name, opened FROM projects ORDER BY opened DESC').all() as unknown as Registered[]

const sameFolder = (a: string, b: string) =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b)

/** Where a project is: its listed folder, else the library's projects/<id>. */
function folderOf(id: string) {
  const r = lib.prepare('SELECT folder FROM projects WHERE id = ?').get(id) as { folder: string } | undefined
  return r?.folder ?? path.join(PROJECTS_DIR, id)
}

/** An id in use: listed, or (unless `library` is false) a folder of that name in the library. */
const taken = (id: string, library = true) =>
  !!lib.prepare('SELECT 1 FROM projects WHERE id = ?').get(id) || (library && fs.existsSync(path.join(PROJECTS_DIR, id)))

function register(id: string, folder: string, name: string) {
  lib
    .prepare(`INSERT INTO projects (id, folder, name, opened) VALUES (?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET folder = excluded.folder, name = CASE WHEN excluded.name = '' THEN name ELSE excluded.name END`)
    .run(id, path.resolve(folder), name, Date.now())
}

/** A folder name for a project name (what Windows allows). */
const fileName = (name: string) => name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').slice(0, 80)

/** A record saved by the tldraw canvas (the Leafer canvas saves Leafer JSON, which has a tag instead). */
export const isTldrawRecord = (r: unknown) => !!r && typeof r === 'object' && typeof (r as { typeName?: unknown }).typeName === 'string'

/** '.c<n>' when the version shows a crop of itself (n tells its crops apart), '' otherwise. */
const cropTag = (img: ImageRow) => {
  const n = (img.params.crop as { n?: number } | undefined)?.n
  return n ? `.c${n}` : ''
}

function imageRow(r: any): ImageRow {
  const media = json<VersionMedia | null>(r.media || 'null', null)
  return { ...r, parents: json(r.parents, []), params: json(r.params, {}), media: media && typeof media === 'object' && media.type ? media : null }
}

function stackRow(r: any): StackRow {
  return { ...r, busy: !!r.busy, hidden: !!r.hidden, data: json(r.data, {}) }
}

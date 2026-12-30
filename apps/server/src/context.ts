/** Project context: the guides a team writes for the project (art style, rules, how each kind of picture is drawn),
 *  which the AI steps read so new pictures come out in the project's look without restating it in each prompt.
 *
 * A guide is split into modules, one Markdown file each with a short front matter that says when it applies:
 *
 *   ---
 *   name: Icons
 *   use: auto                  always | auto | manual
 *   kinds: [icon]              picture types it is matched to without the AI (@studio/core CONTEXT_KINDS)
 *   when: inventory and skill icons, emblems     what the AI reads to pick it
 *   links:                     docs kept elsewhere, added to its text: a file on this computer or a web page
 *     - https://docs.google.com/document/d/…
 *   refs:                      reference pictures, relative to the file (Add selected cards copies them into
 *     - refs/icons/sword.png     refs/<module>/); up to 4 of the picked modules' go with a new picture
 *   ---
 *   …the guide…
 *
 *   <project>/context/*.md   the project's own modules (project.md: always on)
 *   linked folders           (meta 'context'.folders, shared) a folder of modules kept elsewhere, such as the art guides
 *                            in a Unity repo: read where they are, never copied. Shared as a path relative to the project
 *                            folder when it can be; where it isn't found, this computer's own answer (where.json) wins.
 *                            A project module hides a linked one with the same file name.
 *   .artex/context/          this computer's copies of linked pages, and where.json
 *
 * What a picture gets (pickContext): the always modules, then the ones picked in the prompt bar, the ones tied to the
 * frame the card is in, and the auto ones whose kinds match the picture; when those add nothing, the chat model picks
 * from the auto modules by their name and `when`. Chats, plans and Detect read every module. Edits of a picture,
 * variations and Restyle use none: the picture (or the style asked for) sets the look there.
 *
 * Files are read again when they change; pages are fetched again when 10 minutes old before a job, and on Refresh.
 * An older project's context.md becomes context/project.md on first use; its brief and style notes (from before
 * context.md) are its project module until that is saved.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { CONTEXT_TEMPLATES, type ContextFolder, type ContextLink, type ContextModule, type ContextUse, type ContextUsed, type ProjectContext } from '@studio/core'
import type { Project } from './project.ts'
import { CACHE } from './store.ts'
import { askJson, askText } from './ai/index.ts'

export const CONTEXT_DIR = 'context'
const LEGACY_FILE = 'context.md'
const CACHE_DIR = `${CACHE}/context`
/** A page is fetched again before a job when its copy is older than this. */
const STALE_MS = 10 * 60_000
const FETCH_MS = 10_000
/** Longest text kept of a module and of each link; what one prompt gets is cut at MAX_TOTAL. */
const MAX_DOC = 40_000
const MAX_TOTAL = 60_000
const USES: ContextUse[] = ['always', 'auto', 'manual']

const sha = (s: string) => createHash('sha1').update(s).digest('hex')

/** A text file's contents (null when there is none), read again only when it changed. */
const fileCache = new Map<string, { mtime: number; text: string }>()
function readText(file: string) {
  const st = fs.statSync(file, { throwIfNoEntry: false })
  if (!st?.isFile()) return null
  const hit = fileCache.get(file)
  if (hit && hit.mtime === st.mtimeMs) return hit.text
  const raw = fs.readFileSync(file, 'utf8')
  const text = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n/g, '\n')
  fileCache.set(file, { mtime: st.mtimeMs, text })
  return text
}

function writeText(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(3).toString('hex')}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

// ---------------------------------------------------------------------------
// Module files: front matter (a small YAML subset) and the guide
// ---------------------------------------------------------------------------

interface Parsed {
  fields: Record<string, string | string[]>
  /** Front matter lines of keys Artex doesn't use, kept as written. */
  extra: string[]
  body: string
}

const unquote = (v: string) => {
  const t = v.trim()
  if (/^".*"$/.test(t)) {
    try {
      return JSON.parse(t) as string
    } catch {
      return t.slice(1, -1)
    }
  }
  return /^'.*'$/.test(t) ? t.slice(1, -1).replace(/''/g, "'") : t
}

export function parseModule(raw: string): Parsed {
  const m = raw.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/)
  if (!m) return { fields: {}, extra: [], body: raw.trim() }
  const fields: Parsed['fields'] = {}
  const extra: string[] = []
  const lines = m[1].split('\n')
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z][\w-]*):\s*(.*)$/)
    if (!kv) continue
    const [, key, value] = kv
    const known = ['name', 'use', 'kinds', 'when', 'links', 'refs', 'source'].includes(key)
    const block = [lines[i]]
    let v: string | string[]
    if (!value.trim()) {
      const items: string[] = []
      while (i + 1 < lines.length && /^\s+-\s*/.test(lines[i + 1])) block.push(lines[++i]), items.push(unquote(lines[i].replace(/^\s+-\s*/, '')))
      v = items
    } else if (/^\[.*\]$/.test(value.trim())) {
      v = value.trim().slice(1, -1).split(',').map(unquote).filter(Boolean)
    } else v = unquote(value)
    if (known) fields[key] = v
    else extra.push(...block)
  }
  return { fields, extra, body: raw.slice(m[0].length).trim() }
}

const scalar = (v: string) => (/^[\w./ -][^:#]*$/.test(v) && v === v.trim() ? v : JSON.stringify(v))

interface ModuleFile { name: string; use: ContextUse; kinds: string[]; when: string; links: string[]; refs: string[]; source?: string; body: string; extra?: string[] }

export function writeModule(m: ModuleFile) {
  const out = ['---', `name: ${scalar(m.name)}`, `use: ${m.use}`]
  if (m.kinds.length) out.push(`kinds: [${m.kinds.join(', ')}]`)
  if (m.when.trim()) out.push(`when: ${scalar(m.when.trim())}`)
  if (m.links.length) out.push('links:', ...m.links.map((l) => `  - ${l}`))
  if (m.refs.length) out.push('refs:', ...m.refs.map((r) => `  - ${r}`))
  if (m.source) out.push(`source: ${scalar(m.source)}`)
  out.push(...(m.extra ?? []), '---', '', m.body.trim(), '')
  return out.join('\n')
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v] : []).map((s) => s.trim()).filter(Boolean)

export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 48) || 'module'

/** A module as its file says (without its links' state). */
function readModule(file: string, folder: string): (Omit<ContextModule, 'links'> & { linkUrls: string[]; extra: string[]; source?: string }) | null {
  const raw = readText(file)
  if (raw == null) return null
  const { fields, extra, body } = parseModule(raw)
  const id = path.basename(file, path.extname(file))
  const use = USES.includes(fields.use as ContextUse) ? (fields.use as ContextUse) : id === 'project' ? 'always' : 'auto'
  return {
    id, folder, file, use, extra,
    name: (typeof fields.name === 'string' && fields.name.trim()) || id.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
    kinds: list(fields.kinds).map((k) => k.toLowerCase()),
    when: typeof fields.when === 'string' ? fields.when : '',
    linkUrls: list(fields.links),
    refs: list(fields.refs),
    body: body.slice(0, MAX_DOC),
    ...(typeof fields.source === 'string' && fields.source ? { source: fields.source } : {}),
  }
}

const mdFiles = (dir: string) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && /\.md$/i.test(d.name) && !/^readme\.md$/i.test(d.name)).map((d) => path.join(dir, d.name)).sort()
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// The project's settings for it (meta 'context', shared) and this computer's folder answers
// ---------------------------------------------------------------------------

interface Meta {
  use: boolean
  autoPick: boolean
  folders: { id: string; path: string }[]
  frames: Record<string, string[]>
  /** Links of the single context.md from before modules (moved into context/project.md). */
  links?: { url: string }[]
}
const metaOf = (p: Project): Meta => {
  const m = p.meta<Partial<Meta>>('context', {})
  return {
    use: m.use !== false,
    autoPick: m.autoPick !== false,
    folders: Array.isArray(m.folders) ? m.folders.filter((f) => f && typeof f.path === 'string' && typeof f.id === 'string') : [],
    frames: m.frames && typeof m.frames === 'object' ? m.frames : {},
    ...(Array.isArray(m.links) && m.links.length ? { links: m.links } : {}),
  }
}
const setMeta = (p: Project, m: Meta) => {
  p.setMeta('context', m)
  p.touch()
}

const whereFile = (p: Project) => path.join(p.folder, CACHE_DIR, 'where.json')
function where(p: Project): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(whereFile(p), 'utf8'))
  } catch {
    return {}
  }
}

/** A linked folder on this computer: its shared path from the project folder, or this computer's answer. */
function folderAbs(p: Project, f: { id: string; path: string }) {
  const shared = path.resolve(p.folder, f.path)
  if (fs.existsSync(shared)) return shared
  return where(p)[f.id] ?? shared
}

/** How a folder is shared: relative to the project folder when both are on one drive, so it works on every computer
 *  that keeps them side by side. */
function sharedPath(p: Project, abs: string) {
  const rel = path.relative(p.folder, abs)
  return (path.parse(abs).root.toLowerCase() === path.parse(p.folder).root.toLowerCase() && !path.isAbsolute(rel) ? rel : abs).replace(/\\/g, '/')
}

// ---------------------------------------------------------------------------
// Linked docs: files and pages
// ---------------------------------------------------------------------------

/** A link as a file path (absolute, or from the module's folder) or null for a web page. */
function linkFile(base: string, url: string) {
  if (/^https?:\/\//i.test(url)) return null
  return path.resolve(base, url.replace(/^file:\/\/\/?/i, ''))
}

/** The address to fetch for a page: a Google Doc as Markdown, a GitHub file as its raw text. */
export function fetchUrl(url: string) {
  const doc = url.match(/^https:\/\/docs\.google\.com\/document\/d\/([\w-]+)/)
  if (doc) return `https://docs.google.com/document/d/${doc[1]}/export?format=md`
  const gh = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+)$/)
  if (gh) return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}`
  return url
}

/** A web page's text without its markup (a .md or .txt comes as it is). */
export function pageText(body: string, type: string) {
  if (!/html/i.test(type) && !/^\s*<(!doctype|html)/i.test(body)) return body
  return body
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** This computer's copies of the linked pages: their text, when they were fetched and the last error. */
interface Copy { text: string; fetched: number; error: string }
const copies = new Map<string, Copy>()
const copyFile = (p: Project, url: string) => path.join(p.folder, CACHE_DIR, `${sha(url).slice(0, 16)}.json`)
function copyOf(p: Project, url: string): Copy | null {
  const key = `${p.id}\0${url}`
  let c = copies.get(key)
  if (!c) {
    try {
      c = JSON.parse(fs.readFileSync(copyFile(p, url), 'utf8')) as Copy
      copies.set(key, c)
    } catch {
      return null
    }
  }
  return c
}
function keepCopy(p: Project, url: string, c: Copy) {
  copies.set(`${p.id}\0${url}`, c)
  fs.mkdirSync(path.join(p.folder, CACHE_DIR), { recursive: true })
  fs.writeFileSync(copyFile(p, url), JSON.stringify(c))
}

async function fetchPage(p: Project, url: string) {
  const old = copyOf(p, url)
  try {
    const res = await fetch(fetchUrl(url), { signal: AbortSignal.timeout(FETCH_MS), redirect: 'follow', headers: { accept: 'text/markdown, text/plain, text/html;q=0.9, */*;q=0.5' } })
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'Not shared publicly (anyone with the link must be able to view it)' : `HTTP ${res.status}`)
    const type = res.headers.get('content-type') ?? ''
    if (/^(image|video|audio)\/|pdf|zip|octet-stream/i.test(type)) throw new Error(`Not a text page (${type.split(';')[0]})`)
    const body = await res.text()
    // A Google sign-in page instead of the doc: the doc isn't shared.
    if (/accounts\.google\.com\/(ServiceLogin|v3\/signin)/.test(res.url)) throw new Error('Not shared publicly (anyone with the link must be able to view it)')
    keepCopy(p, url, { text: pageText(body, type).slice(0, MAX_DOC), fetched: Date.now(), error: '' })
  } catch (e) {
    const msg = (e as Error).name === 'TimeoutError' ? 'No answer in 10 s' : (e as Error).message
    keepCopy(p, url, { text: old?.text ?? '', fetched: old?.fetched ?? 0, error: msg })
  }
}

/** A link's text now and how it stands. */
function linkState(p: Project, base: string, url: string): ContextLink & { text: string } {
  const file = linkFile(base, url)
  if (file) {
    try {
      const text = readText(file)
      if (text == null) return { url, text: '', chars: 0, error: 'File not found', fetched: 0 }
      return { url, text: text.slice(0, MAX_DOC), chars: text.length, error: '', fetched: fileCache.get(file)!.mtime }
    } catch (e) {
      return { url, text: '', chars: 0, error: (e as Error).message, fetched: 0 }
    }
  }
  const c = copyOf(p, url)
  return { url, text: c?.text ?? '', chars: c?.text.length ?? 0, error: c?.error ?? '', fetched: c?.fetched ?? 0 }
}

// ---------------------------------------------------------------------------
// The modules
// ---------------------------------------------------------------------------

type Module = NonNullable<ReturnType<typeof readModule>>

const projectDir = (p: Project) => path.join(p.folder, CONTEXT_DIR)

/** Before modules the project had one context.md (and its links in the meta): it becomes context/project.md. */
function migrate(p: Project) {
  const old = path.join(p.folder, LEGACY_FILE)
  const target = path.join(projectDir(p), 'project.md')
  if (!fs.existsSync(old) || fs.existsSync(target)) return
  const m = metaOf(p)
  const text = readText(old) ?? ''
  // File links were from the project folder; in the module they are from context/.
  const links = (m.links ?? []).map((l) => l.url).map((u) => {
    const file = linkFile(p.folder, u)
    return file && !path.isAbsolute(u.replace(/^file:\/\/\/?/i, '')) ? path.relative(projectDir(p), file).replace(/\\/g, '/') : u
  })
  writeText(target, writeModule({ name: 'Project', use: 'always', kinds: [], when: 'the whole project', links, refs: [], body: text }))
  fs.rmSync(old, { force: true })
  delete m.links
  setMeta(p, m)
}

/** Every module: the project's, then each linked folder's (hidden when the project has one of the same id), and an
 *  older project's brief and style notes as its project module while it has none. */
function modules(p: Project): Module[] {
  migrate(p)
  const out: Module[] = mdFiles(projectDir(p)).map((f) => readModule(f, '')).filter((m): m is Module => !!m)
  const seen = new Set(out.map((m) => m.id))
  for (const f of metaOf(p).folders) {
    for (const file of mdFiles(folderAbs(p, f))) {
      const m = readModule(file, f.id)
      if (!m) continue
      if (seen.has(m.id)) m.hidden = true
      seen.add(m.id)
      out.push(m)
    }
  }
  if (!out.some((m) => m.folder === '' && m.id === 'project')) {
    const s = p.settings()
    const body = [s.concept_text.trim() && `## Brief\n\n${s.concept_text.trim()}`, s.style.trim() && `## Art style\n\n${s.style.trim()}`].filter(Boolean).join('\n\n')
    if (body) out.unshift({ id: 'project', folder: '', file: '', name: 'Project', use: 'always', kinds: [], when: 'the whole project', linkUrls: [], refs: [], body, extra: [] })
  }
  const rank = (m: Module) => (m.folder === '' ? 0 : 1) * 10 + (m.id === 'project' ? 0 : m.use === 'always' ? 1 : 2)
  return out.sort((a, b) => rank(a) - rank(b) || (a.folder === b.folder ? a.name.localeCompare(b.name) : 0))
}

const active = (p: Project) => modules(p).filter((m) => !m.hidden)

/** A module's text for a prompt: its guide, then each linked doc. */
function moduleText(p: Project, m: Module) {
  const base = m.file ? path.dirname(m.file) : p.folder
  const docs = m.linkUrls
    .map((u) => ({ u, t: linkState(p, base, u).text.trim() }))
    .filter((d) => d.t)
    .map((d) => `### Linked doc: ${d.u}\n\n${d.t}`)
  return [m.body.trim(), ...docs].filter(Boolean).join('\n\n')
}

function joined(p: Project, mods: Module[]) {
  const all = mods
    .map((m) => ({ m, t: moduleText(p, m) }))
    .filter((x) => x.t)
    .map((x) => `# ${x.m.name}${x.m.use === 'always' ? '' : ` (for ${x.m.when || x.m.kinds.join(', ') || 'when asked'})`}\n\n${x.t}`)
    .join('\n\n---\n\n')
  return all.length > MAX_TOTAL ? `${all.slice(0, MAX_TOTAL)}\n\n[The rest of the context is cut off.]` : all
}

const used = (p: Project, mods: Module[]): ContextUsed[] => mods.map((m) => ({ id: m.id, name: m.name, v: sha(moduleText(p, m)).slice(0, 8) }))

/** Fetch the linked pages again: the stale ones, or all of them (force). Runs before every job (queue.ts). */
const inFlight = new Map<string, Promise<void>>()
export async function refreshContext(p: Project, force = false) {
  const urls = new Set(modules(p).flatMap((m) => m.linkUrls.filter((u) => /^https?:\/\//i.test(u))))
  await Promise.all(
    [...urls]
      .filter((u) => force || Date.now() - (copyOf(p, u)?.fetched ?? 0) > STALE_MS)
      .map((u) => {
        const key = `${p.id}\0${u}`
        let run = inFlight.get(key)
        if (!run) {
          run = fetchPage(p, u).finally(() => inFlight.delete(key))
          inFlight.set(key, run)
        }
        return run
      }),
  )
}

/** Files changed and not committed in a folder's git repository (null when it isn't in one). */
function uncommitted(dir: string) {
  return new Promise<number | null>((resolve) =>
    execFile('git', ['status', '--porcelain', '--', '.'], { cwd: dir, timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? null : out.split('\n').filter(Boolean).length)),
  )
}

/** The context as the dialog shows and edits it. */
export async function getContext(p: Project): Promise<ProjectContext> {
  const m = metaOf(p)
  const folders: ContextFolder[] = await Promise.all(
    m.folders.map(async (f) => {
      const abs = folderAbs(p, f)
      const found = fs.existsSync(abs) && fs.statSync(abs).isDirectory()
      return { id: f.id, path: f.path, abs, found, changed: found ? await uncommitted(abs) : null }
    }),
  )
  return {
    use: m.use,
    autoPick: m.autoPick,
    dir: projectDir(p),
    frames: m.frames,
    folders,
    modules: modules(p).map(({ linkUrls, extra: _e, source: _s, ...rest }) => ({
      ...rest,
      links: linkUrls.map((u) => {
        const { text: _t, ...l } = linkState(p, rest.file ? path.dirname(rest.file) : p.folder, u)
        return l
      }),
    })),
  }
}

/** Whether new pictures use it, whether the AI picks modules, and which modules each frame's pictures use. */
export function setContext(p: Project, patch: { use?: boolean; autoPick?: boolean; frames?: Record<string, string[]> }) {
  const m = metaOf(p)
  if (typeof patch.use === 'boolean') m.use = patch.use
  if (typeof patch.autoPick === 'boolean') m.autoPick = patch.autoPick
  if (patch.frames && typeof patch.frames === 'object') {
    m.frames = Object.fromEntries(Object.entries(patch.frames).map(([k, v]) => [k, list(v)] as const).filter(([, v]) => v.length))
  }
  setMeta(p, m)
}

export interface ModuleInput {
  /** The module to change ('' or missing: a new one). */
  id?: string
  /** '' the project's folder, else a linked folder's id. */
  folder: string
  name: string
  use: ContextUse
  kinds: string[]
  when: string
  links: string[]
  refs?: string[]
  body: string
  /** Where it came from (an imported guide). */
  source?: string
}

/** Write a module's file (a new one gets a file named after it). Returns its id. */
export function saveModule(p: Project, input: ModuleInput) {
  const dir = input.folder ? folderOf(p, input.folder) : projectDir(p)
  const old = input.id ? modules(p).find((m) => m.id === input.id && m.folder === input.folder && m.file) : undefined
  let file = old?.file
  if (!file) {
    const base = slug(input.id || input.name)
    file = path.join(dir, `${base}.md`)
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${base}-${i}.md`)
  }
  const name = String(input.name ?? '').trim().slice(0, 80) || 'Module'
  writeText(file, writeModule({
    name,
    use: USES.includes(input.use) ? input.use : 'auto',
    kinds: [...new Set(list(input.kinds).map((k) => k.toLowerCase()))],
    when: String(input.when ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    links: [...new Set(list(input.links))],
    refs: list(input.refs ?? old?.refs ?? []),
    source: input.source ?? old?.source,
    extra: old?.extra,
    body: String(input.body ?? ''),
  }))
  // The brief and style notes from before context.md now live in project.md.
  if (!input.folder && path.basename(file) === 'project.md') {
    const s = p.settings()
    if (s.concept_text || s.style) p.setSettings({ concept_text: '', style: '' })
  }
  p.touch()
  return path.basename(file, '.md')
}

export function deleteModule(p: Project, folder: string, id: string) {
  const m = modules(p).find((x) => x.id === id && x.folder === folder)
  if (!m?.file) throw new Error('No such module')
  fs.rmSync(m.file, { force: true })
  const meta = metaOf(p)
  for (const k of Object.keys(meta.frames)) meta.frames[k] = meta.frames[k].filter((x) => x !== id)
  setMeta(p, meta)
}

function folderOf(p: Project, id: string) {
  const f = metaOf(p).folders.find((x) => x.id === id)
  if (!f) throw new Error('No such linked folder')
  const abs = folderAbs(p, f)
  if (!fs.existsSync(abs)) throw new Error(`The linked folder isn't on this computer: ${abs}`)
  return abs
}

/** Link a folder of modules kept elsewhere (made when `create`). Returns its id. */
export function addFolder(p: Project, dir: string, create = false) {
  const abs = path.resolve(p.folder, dir.trim().replace(/^["']|["']$/g, ''))
  if (create) fs.mkdirSync(abs, { recursive: true })
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`Not a folder: ${abs}`)
  if (path.resolve(abs) === path.resolve(projectDir(p))) throw new Error("That is the project's own context folder")
  const m = metaOf(p)
  const have = m.folders.find((f) => path.resolve(folderAbs(p, f)) === path.resolve(abs))
  if (have) return have.id
  const id = randomBytes(4).toString('hex')
  m.folders.push({ id, path: sharedPath(p, abs) })
  setMeta(p, m)
  return id
}

export function removeFolder(p: Project, id: string) {
  const m = metaOf(p)
  m.folders = m.folders.filter((f) => f.id !== id)
  setMeta(p, m)
}

/** Where a linked folder is on this computer, when its shared path doesn't lead to it (kept on this computer only). */
export function locateFolder(p: Project, id: string, dir: string) {
  const abs = path.resolve(dir.trim().replace(/^["']|["']$/g, ''))
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`Not a folder: ${abs}`)
  if (!metaOf(p).folders.some((f) => f.id === id)) throw new Error('No such linked folder')
  const w = where(p)
  w[id] = abs
  fs.mkdirSync(path.dirname(whereFile(p)), { recursive: true })
  fs.writeFileSync(whereFile(p), JSON.stringify(w, null, 2))
}

/** A new project made from another one starts with its modules and linked folders (not its frames). */
export function copyContext(from: Project, to: Project) {
  migrate(from)
  const src = projectDir(from)
  if (fs.existsSync(src)) fs.cpSync(src, projectDir(to), { recursive: true })
  const m = metaOf(from)
  const folders = m.folders.map((f) => ({ id: f.id, path: sharedPath(to, folderAbs(from, f)) }))
  setMeta(to, { use: m.use, autoPick: m.autoPick, folders, frames: {} })
}

// ---------------------------------------------------------------------------
// What a prompt gets
// ---------------------------------------------------------------------------

/** Every module as text, for the chat model (chats, plans, Detect): '' when there is none. */
export function contextText(p: Project) {
  return joined(p, active(p))
}

export const hasModule = (p: Project, folder: string, id: string) => !!id && active(p).some((m) => m.id === id && m.folder === folder && m.file)
export const hasFolder = (p: Project, id: string) => metaOf(p).folders.some((f) => f.id === id)

/** The modules as a list (id, name, folder, when it applies), for an agent that proposes changes to them. */
export function moduleIndex(p: Project) {
  const folders = metaOf(p).folders
  return active(p)
    .filter((m) => m.file)
    .map((m) => `- "${m.id}": ${m.name} (${m.folder ? `linked folder ${folders.find((f) => f.id === m.folder)?.path ?? m.folder}, folder id "${m.folder}"` : 'this project'}; ${m.use}${m.kinds.length ? `, kinds ${m.kinds.join(', ')}` : ''}${m.when ? `, for ${m.when}` : ''})`)
    .join('\n')
}

/** The context as a block for a chat model's prompt ('' when there is none). */
export function contextBlock(p: Project) {
  const t = contextText(p)
  return t ? `Project context (the team's guides: brief, art style and rules; follow the parts that apply):\n"""\n${t}\n"""\n` : ''
}

/** The AI's pick of auto modules for a request, kept for the same request and modules. */
const picks = new Map<string, string[]>()
async function aiPick(prompt: string, mods: Module[]) {
  const index = mods.map((m) => `- ${m.id}: ${m.name}${m.when ? ` (for ${m.when})` : ''}`).join('\n')
  const key = sha(`${prompt}\0${index}`)
  const hit = picks.get(key)
  if (hit) return hit
  const { data } = await askJson<{ ids?: unknown }>(
    'A game artist asks for a picture. Which of these guides of the project apply to it? Pick only the ones clearly about ' +
      `this kind of picture; none is fine.\nThe guides:\n${index}\nThe request: "${prompt.slice(0, 1500)}"\n` +
      'Return ONLY JSON: {"ids": ["id", …]}',
    [],
  )
  const ids = list(data.ids).filter((id) => mods.some((m) => m.id === id))
  if (picks.size > 200) picks.delete(picks.keys().next().value!)
  picks.set(key, ids)
  return ids
}

export interface PickInput {
  /** What the picture is (CONTEXT_KINDS values). */
  kinds?: string[]
  /** Modules picked in the prompt bar. */
  picked?: string[]
  /** The card it is for: the modules tied to its frame apply. */
  stack?: string
  /** The request, for the AI's pick. */
  prompt?: string
  /** How many reference pictures of the modules may go with it (4 when left out). */
  refRoom?: number
}

/** The modules a new picture uses, as the guide for generateImage and the list for its params.context. */
export async function pickContext(p: Project, o: PickInput): Promise<{ guide: string; used: ContextUsed[]; refs: { data: Buffer }[] }> {
  const m = metaOf(p)
  if (!m.use) return { guide: '', used: [], refs: [] }
  const mods = active(p)
  if (!mods.length) return { guide: '', used: [], refs: [] }
  const chosen = new Set(mods.filter((x) => x.use === 'always').map((x) => x.id))
  const frame = o.stack ? p.stack(o.stack)?.frame : null
  const named = new Set([...(o.picked ?? []), ...(frame ? m.frames[frame] ?? [] : [])])
  const kinds = new Set((o.kinds ?? []).map((k) => k.toLowerCase()))
  const extra = mods.filter((x) => named.has(x.id) || (x.use !== 'manual' && x.kinds.some((k) => kinds.has(k))))
  extra.forEach((x) => chosen.add(x.id))
  if (!extra.length && m.autoPick && o.prompt?.trim()) {
    const auto = mods.filter((x) => x.use === 'auto' && (x.when || x.name))
    if (auto.length) {
      try {
        for (const id of await aiPick(o.prompt, auto)) chosen.add(id)
      } catch (e) {
        console.log(`[context] ${p.id}: couldn't pick modules: ${(e as Error).message}`)
      }
    }
  }
  const picked = mods.filter((x) => chosen.has(x.id))
  const refs = await refImages(picked, o.refRoom ?? MAX_REF_IMAGES)
  const guide = joined(p, picked)
  const note = refs.length
    ? `\n\n[The last ${refs.length === 1 ? 'attached image is' : `${refs.length} attached images are`} reference art from these guides ` +
      `(${[...new Set(refs.map((r) => r.module))].join(', ')}): match their art style, rendering, palette and level of detail. ` +
      'They are not what to draw: the subject comes from the request.]'
    : ''
  return { guide: guide + note, used: used(p, picked), refs: refs.map((r) => ({ data: r.data })) }
}

/** The modules' reference pictures for a prompt (taking turns between modules, `room` at most), made small. */
const MAX_REF_IMAGES = 4
async function refImages(mods: Module[], room: number) {
  const lists = mods.map((m) => refFiles(m).map((file) => ({ file, module: m.name })))
  const out: { file: string; module: string }[] = []
  for (let i = 0; out.length < room && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && out.length < room) out.push(l[i])
  const read = await Promise.all(
    out.map(async (r) => {
      try {
        return { ...r, data: await sharp(r.file).flatten({ background: '#808080' }).resize(768, 768, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() }
      } catch {
        return null
      }
    }),
  )
  return read.filter((r) => !!r)
}

/** A module's reference pictures that are there, as full paths. */
function refFiles(m: Pick<Module, 'file' | 'refs'>) {
  if (!m.file) return []
  return m.refs.map((r) => path.resolve(path.dirname(m.file), r)).filter((f) => fs.existsSync(f))
}

// ---------------------------------------------------------------------------
// Reference pictures: files next to the module (refs/<module>/…), listed in its front matter
// ---------------------------------------------------------------------------

function savedModule(p: Project, folder: string, id: string) {
  const m = modules(p).find((x) => x.id === id && x.folder === folder && x.file)
  if (!m) throw new Error('Save the module first')
  return m
}

/** Rewrite a module's file with other refs (everything else as it is in the file). */
function setRefs(m: Module, refs: string[]) {
  writeText(m.file, writeModule({ name: m.name, use: m.use, kinds: m.kinds, when: m.when, links: m.linkUrls, refs, source: m.source, extra: m.extra, body: m.body }))
}

/** A reference picture's file (for its thumbnail in the dialog). */
export function refFile(p: Project, folder: string, id: string, ref: string) {
  const m = modules(p).find((x) => x.id === id && x.folder === folder)
  if (!m?.file || !m.refs.includes(ref)) return null
  const f = path.resolve(path.dirname(m.file), ref)
  return fs.existsSync(f) ? f : null
}

/** Cards' current pictures become a module's reference pictures: copied into refs/<module>/ next to its file, so they
 *  travel with it (into the game repo, for a linked folder). */
export function addRefs(p: Project, folder: string, id: string, cards: string[]) {
  const m = savedModule(p, folder, id)
  const dir = path.join(path.dirname(m.file), 'refs', m.id)
  const refs = [...m.refs]
  for (const cid of cards) {
    const s = p.stack(cid)
    const src = s?.active_image ? p.imagePath(s.active_image) : ''
    if (!s || !src || !fs.existsSync(src)) continue
    const base = slug(s.label || s.id)
    let file = path.join(dir, `${base}${path.extname(src).toLowerCase() || '.png'}`)
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${base}-${i}${path.extname(file)}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(src, file)
    refs.push(path.relative(path.dirname(m.file), file).replace(/\\/g, '/'))
  }
  if (refs.length === m.refs.length) throw new Error('Select cards with a picture to add')
  setRefs(m, refs)
}

/** Write a module an agent proposed (a new one, or a change to one), with the cards it named as reference pictures
 *  (the ones not there yet). Returns its id. */
export function createProposed(p: Project, o: ModuleInput & { cards: string[] }) {
  const id = saveModule(p, { ...o, id: o.id || undefined })
  const m = modules(p).find((x) => x.id === id && x.folder === o.folder)
  const have = new Set(m?.refs.map((r) => path.basename(r, path.extname(r))) ?? [])
  const cards = o.cards.filter((c) => p.stack(c)?.active_image && !have.has(slug(p.stack(c)!.label || c)))
  if (cards.length) addRefs(p, o.folder, id, cards)
  return id
}

/** Pictures (an imported guide's) become a module's reference pictures, written into refs/<module>/. */
export function addRefData(p: Project, folder: string, id: string, images: { name: string; data: Buffer }[]) {
  const m = savedModule(p, folder, id)
  const dir = path.join(path.dirname(m.file), 'refs', m.id)
  const refs = [...m.refs]
  for (const img of images) {
    const ext = path.extname(img.name).toLowerCase() || '.png'
    const base = slug(path.basename(img.name, ext))
    let file = path.join(dir, `${base}${ext}`)
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${base}-${i}${ext}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, img.data)
    refs.push(path.relative(path.dirname(m.file), file).replace(/\\/g, '/'))
  }
  setRefs(m, refs)
}

/** Take a reference picture off a module; a file Artex put in its refs/ folder is deleted too. */
export function removeRef(p: Project, folder: string, id: string, ref: string) {
  const m = savedModule(p, folder, id)
  setRefs(m, m.refs.filter((r) => r !== ref))
  const f = path.resolve(path.dirname(m.file), ref)
  if (f.startsWith(path.join(path.dirname(m.file), 'refs', m.id) + path.sep)) fs.rmSync(f, { force: true })
}

/** What a generation is, for pickContext: from the style presets on and how it is made. */
export function kindsOf(o: { styles?: string[]; seamless?: boolean; vector?: string; animation?: boolean; sheet?: boolean }) {
  const k: string[] = []
  const st = o.styles ?? []
  if (st.includes('style-concept')) k.push('concept')
  if (st.includes('style-asset')) k.push('3d')
  if (st.includes('style-sheet') || o.sheet) k.push('sheet')
  if (o.seamless) k.push('texture')
  if (o.vector) k.push('vector', o.vector)
  if (o.animation) k.push('animation')
  return k
}

// ---------------------------------------------------------------------------
// Write a module from reference cards
// ---------------------------------------------------------------------------

const MAX_REFS = 8

/** The chat model looks at reference pictures and writes a module's guide (or brings its current text up to date with
 *  them, keeping what the team wrote), shaped by its template. Returns the Markdown; nothing is saved. */
export async function draftContext(p: Project, o: { cards: string[]; text?: string; template?: string; name?: string; when?: string; notes?: string }) {
  const cards = o.cards.map((id) => p.stack(id)).filter((s) => s?.active_image && p.imagePath(s.active_image)).slice(0, MAX_REFS)
  if (!cards.length) throw new Error('Select one or more cards with a picture to write the module from')
  // As edit.ts visionImage (not imported: queue.ts imports this module, and edit.ts registers jobs on the queue).
  const images = await Promise.all(cards.map(async (s) => ({ data: await sharp(p.imagePath(s!.active_image)!).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() })))
  const names = cards.map((s, i) => `${i + 1}. ${s!.label || 'Untitled'}${s!.description ? `: ${s!.description}` : ''}`).join('\n')
  const t = CONTEXT_TEMPLATES.find((x) => x.id === o.template) ?? CONTEXT_TEMPLATES.find((x) => x.id === 'blank')!
  const name = o.name?.trim() || t.name
  const project = active(p).find((m) => m.id === 'project')
  const cur = (o.text ?? '').trim()
  const { text } = await askText(
    'You are the art director of a game project. Write one module of the project context: a guide the image model and ' +
      `the team follow so new pictures match the project. This module is "${name}", for ${o.when?.trim() || t.when || 'what the references show'}; ` +
      `it is about ${t.focus}. The attached images are its reference art, in this order:\n${names}\n` +
      'Study them closely first. Then write the guide in Markdown under these headings (leave one out only if the ' +
      `references say nothing about it): ${t.sections.map((s) => `## ${s}`).join(', ')}. Give colours as names with hex codes. ` +
      'Be concrete and visual (what you see, not praise), 200-500 words, no title line, no talk around the guide and no ' +
      'code fences.\n' +
      (project && t.id !== 'project' ? `The project module (always added) already says this; don't repeat it, only add what is particular to ${name}:\n"""\n${moduleText(p, project).slice(0, 6000)}\n"""\n` : '') +
      (cur
        ? 'The module already says this. Bring it up to date with what the references show: keep its structure and every ' +
          'rule, name, link and note the team wrote (change one only when the references clearly contradict it), and fill in ' +
          `what is missing. Return the whole updated guide.\n"""\n${cur}\n"""\n`
        : '') +
      (o.notes?.trim() ? `The artist adds: ${o.notes.trim()}\n` : ''),
    images,
    { effort: 'medium' },
  )
  return text.replace(/^\s*```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim()
}

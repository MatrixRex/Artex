/** Import guide: a style guide made outside Artex becomes project context modules (context.ts), once.
 *
 * The guide is read (a .md / .txt / .html file, a Word .docx, a .zip export of Markdown and pictures such as Notion's or
 * Confluence's, or a link: a Google Doc, a GitHub file, any page), with the pictures in it. The chat model splits it
 * into proposed modules (a Project one with what every picture shares, then one per kind of picture the guide covers),
 * rewrites each as a short concrete guide, leaves out what doesn't change pictures, and says which pictures illustrate
 * which module. Nothing is written until the artist accepts: the accepted modules go into the chosen folder (the
 * project's, a linked one, or a new folder that is then linked, such as one in the game repo), with their pictures as
 * reference pictures and `source:` naming the guide.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { CONTEXT_KINDS, CONTEXT_TEMPLATES, type ContextImport, type ContextProposal, type ContextUse } from '@studio/core'
import type { Project } from './project.ts'
import { readZip } from './zipfile.ts'
import { askJson } from './ai/index.ts'
import { addFolder, addRefData, fetchUrl, pageText, saveModule, slug } from './context.ts'

/** Most text the chat model reads of a guide, and most pictures it looks at. */
const MAX_TEXT = 80_000
const MAX_IMAGES = 16
const IMAGE = /\.(png|jpe?g|webp|gif)$/i

interface Guide {
  title: string
  text: string
  images: { name: string; data: Buffer }[]
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** A Word document: its paragraphs as Markdown (headings, list items), each picture as [image N] where it sits. */
function readDocx(file: string): Guide {
  const zip = readZip(file)
  try {
    const get = (name: string) => zip.entries.find((e) => e.name === name)?.read()
    const doc = get('word/document.xml')?.toString('utf8')
    if (!doc) throw new Error('Not a Word document')
    const rels = new Map<string, string>()
    for (const m of (get('word/_rels/document.xml.rels')?.toString('utf8') ?? '').matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2])
    const images: Guide['images'] = []
    const lines: string[] = []
    for (const para of doc.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []) {
      const style = para.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? ''
      const level = /^(Heading|heading)(\d)$/.exec(style)?.[2] ?? (/^Title$/i.test(style) ? '1' : '')
      let line = ''
      for (const part of para.match(/<w:t[^>]*>[^<]*<\/w:t>|<w:tab\/>|<w:br\/>|<a:blip [^>]*r:embed="[^"]+"/g) ?? []) {
        if (part.startsWith('<w:t')) line += decode(part.replace(/<[^>]+>/g, ''))
        else if (part === '<w:tab/>') line += ' '
        else if (part === '<w:br/>') line += '\n'
        else {
          const target = rels.get(part.match(/r:embed="([^"]+)"/)![1])
          const data = target && get(`word/${target.replace(/^\.?\//, '')}`)
          if (data && IMAGE.test(target!)) {
            images.push({ name: path.basename(target!), data })
            line += ` [image ${images.length}] `
          }
        }
      }
      line = line.trim()
      if (!line) continue
      lines.push(level ? `${'#'.repeat(Number(level))} ${line}` : /<w:numPr>/.test(para) ? `- ${line}` : line)
    }
    return { title: path.basename(file, path.extname(file)), text: lines.join('\n\n'), images }
  } finally {
    zip.close()
  }
}

/** Markdown with its pictures: ![…](path) next to the file (or in the zip) and data: pictures (a Google Doc's export)
 *  become [image N]. */
function withImages(md: string, find: (ref: string) => Buffer | null): Pick<Guide, 'text' | 'images'> {
  const images: Guide['images'] = []
  const take = (ref: string, alt: string) => {
    const data = ref.startsWith('data:image/') ? Buffer.from(ref.slice(ref.indexOf(',') + 1), 'base64') : find(decodeURIComponent(ref.split(/[?#]/)[0]))
    if (!data) return alt ? `[picture: ${alt}]` : ''
    const ext = ref.startsWith('data:image/') ? `.${ref.slice(11, ref.indexOf(';')).replace('jpeg', 'jpg')}` : path.extname(ref.split(/[?#]/)[0]) || '.png'
    images.push({ name: `${slug(alt || `picture-${images.length + 1}`)}${ext}`, data })
    return ` [image ${images.length}] `
  }
  // Reference-style data pictures: ![][image1] … [image1]: <data:image/png;base64,…>
  const defs = new Map<string, string>()
  md = md.replace(/^\[([^\]]+)\]:\s*<?(data:image\/[^>\s]+)>?\s*$/gm, (_, k, v) => (defs.set(k.toLowerCase(), v), ''))
  md = md.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (all, alt, k) => (defs.has(k.toLowerCase()) ? take(defs.get(k.toLowerCase())!, alt) : all))
  md = md.replace(/!\[([^\]]*)\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g, (_, alt, ref) => take(ref, alt))
  return { text: md, images }
}

async function readGuide(src: { file?: string; url?: string }): Promise<Guide> {
  if (src.url) {
    const res = await fetch(fetchUrl(src.url), { signal: AbortSignal.timeout(30_000), redirect: 'follow' })
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'The page is not shared publicly' : `Couldn't read the page (HTTP ${res.status})`)
    const type = res.headers.get('content-type') ?? ''
    const body = await res.text()
    if (/accounts\.google\.com/.test(res.url)) throw new Error('The doc is not shared publicly (anyone with the link must be able to view it)')
    const md = /html/i.test(type) ? pageText(body, type) : body
    return { title: src.url.replace(/^https?:\/\//, '').slice(0, 80), ...withImages(md, () => null) }
  }
  const file = path.resolve(String(src.file ?? ''))
  if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
  const ext = path.extname(file).toLowerCase()
  const title = path.basename(file, ext)
  if (ext === '.docx') return readDocx(file)
  if (ext === '.zip') {
    const zip = readZip(file)
    try {
      const docs = zip.entries.filter((e) => /\.(md|markdown|txt)$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))
      if (!docs.length) throw new Error('No Markdown files in the zip')
      const byName = new Map(zip.entries.map((e) => [e.name, e]))
      const images: Guide['images'] = []
      const texts: string[] = []
      for (const d of docs) {
        const g = withImages(d.read().toString('utf8'), (ref) => byName.get(path.posix.normalize(path.posix.join(path.posix.dirname(d.name), ref)))?.read() ?? null)
        // Number this doc's pictures after the ones before it.
        texts.push(`# ${path.posix.basename(d.name).replace(/\.\w+$/, '').replace(/\s+[0-9a-f]{32}$/i, '')}\n\n${g.text.replace(/\[image (\d+)\]/g, (_, n) => `[image ${Number(n) + images.length}]`)}`)
        images.push(...g.images)
      }
      return { title, text: texts.join('\n\n'), images }
    } finally {
      zip.close()
    }
  }
  if (!/^\.(md|markdown|txt|html?)$/.test(ext)) throw new Error('Import reads .md, .txt, .html, .docx and .zip (Markdown with pictures) files, and links')
  const raw = fs.readFileSync(file, 'utf8')
  const md = /^\.html?$/.test(ext) ? pageText(raw, 'text/html') : raw
  return { title, ...withImages(md, (ref) => (/^https?:/.test(ref) ? null : fs.existsSync(path.resolve(path.dirname(file), ref)) ? fs.readFileSync(path.resolve(path.dirname(file), ref)) : null)) }
}

export type Proposal = ContextProposal

/** Read guides waiting for the artist's review, by import id (their pictures are kept for the create step). */
const pending = new Map<string, { guide: Guide; source: string; at: number }>()

export async function importGuide(src: { file?: string; url?: string }) {
  const guide = await readGuide(src)
  if (!guide.text.trim()) throw new Error('The guide has no text to read')
  const shown = guide.images.slice(0, MAX_IMAGES)
  const pics = await Promise.all(
    shown.map(async (img) => {
      try {
        return { data: await sharp(img.data).flatten({ background: '#808080' }).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() }
      } catch {
        return null
      }
    }),
  )
  const kinds = CONTEXT_KINDS.map((k) => `${k.value} (${k.label})`).join(', ')
  const starts = CONTEXT_TEMPLATES.filter((t) => t.id !== 'blank').map((t) => `${t.name}: ${t.when}`).join('; ')
  const { data } = await askJson<{ modules?: Partial<Proposal & { images: unknown }>[]; left_out?: string }>(
    "You are the art director of a game studio, turning the team's style guide into context modules for an AI image tool. " +
      'The guide is below; [image N] marks where its pictures sit' +
      (pics.length ? `, and the attached images are pictures 1-${pics.length} in that order` : '') +
      '.\nSplit it into modules: one "project" module (use "always") with what every picture of the project shares (what ' +
      'the project is, the overall art style, palette, global rules), then one module per kind of picture the guide ' +
      `covers, for example ${starts}. Make a module only for what the guide really covers.\n` +
      'For each module write the guide anew in Markdown: ## headings, short concrete rules and bullet lists an image model ' +
      "can follow; keep every name, hex code, number and do/don't of the original; leave out what doesn't change how " +
      'pictures look (story, schedules, credits, file naming, engine settings). Set use "auto" for kinds of picture; ' +
      `kinds from: ${kinds} (only the ones that clearly fit, [] when none does); when: a few words on what it is for.\n` +
      'images: the pictures that show what the module asks for (not ones the guide shows as mistakes). A picture goes to ' +
      'one module at most.\n' +
      'Return ONLY JSON: {"modules": [{"id": "kebab-case", "name": "…", "use": "always|auto|manual", "kinds": [], "when": "…", ' +
      '"body": "Markdown", "images": [1, 2]}], "left_out": "one sentence on what you left out"}\n' +
      `The guide ("${guide.title}"):\n"""\n${guide.text.slice(0, MAX_TEXT)}\n"""`,
    pics,
  )
  const valid = new Set(CONTEXT_KINDS.map((k) => k.value))
  const seen = new Set<string>()
  const proposals: Proposal[] = (data.modules ?? [])
    .filter((m) => m && String(m.body ?? '').trim())
    .map((m) => {
      let id = slug(String(m.id || m.name || 'module'))
      for (let i = 2; seen.has(id); i++) id = `${slug(String(m.id || m.name))}-${i}`
      seen.add(id)
      return {
        id,
        name: String(m.name || id).slice(0, 80),
        use: (['always', 'auto', 'manual'] as const).includes(m.use as ContextUse) ? (m.use as ContextUse) : 'auto',
        kinds: (Array.isArray(m.kinds) ? m.kinds : []).map((k) => String(k).toLowerCase()).filter((k) => valid.has(k)),
        when: String(m.when ?? '').slice(0, 300),
        body: String(m.body).trim(),
        images: (Array.isArray(m.images) ? m.images : []).map(Number).filter((n) => n >= 1 && n <= guide.images.length),
      }
    })
  if (!proposals.length) throw new Error('The model proposed no modules')
  // A picture goes to the first module that asked for it.
  const taken = new Set<number>()
  for (const m of proposals) m.images = [...new Set(m.images)].filter((n) => !taken.has(n) && taken.add(n))
  const id = randomBytes(6).toString('hex')
  for (const [k, v] of pending) if (Date.now() - v.at > 3_600_000) pending.delete(k)
  const source = src.url ?? path.basename(String(src.file))
  pending.set(id, { guide, source, at: Date.now() })
  return { id, title: guide.title, source, proposals, pictures: guide.images.length, leftOut: String(data.left_out ?? '') } satisfies ContextImport
}

/** A picture of a guide waiting for review (its thumbnail). */
export function importImage(id: string, n: number) {
  return pending.get(id)?.guide.images[n - 1]?.data ?? null
}

/** Write the accepted modules into the project's folder, a linked one, or a new folder (then linked). */
export function createImported(p: Project, id: string, o: { folder?: string; newFolder?: string; modules: Proposal[] }) {
  const job = pending.get(id)
  if (!job) throw new Error('This import is too old: import the guide again')
  const folder = o.newFolder ? addFolder(p, o.newFolder, true) : o.folder ?? ''
  const day = new Date().toISOString().slice(0, 10)
  const made: string[] = []
  for (const m of o.modules) {
    const mid = saveModule(p, { folder, name: m.name, use: m.use, kinds: m.kinds, when: m.when, links: [], body: m.body, source: `${job.source} (imported ${day})` })
    const pics = m.images.map((n) => job.guide.images[n - 1]).filter(Boolean)
    if (pics.length) addRefData(p, folder, mid, pics)
    made.push(mid)
  }
  pending.delete(id)
  return { folder, made }
}

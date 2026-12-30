/** The canvas view of a project and the edits the canvas sends back. */
import { boxStr, hasImageEffects, normalizeImageEffects, parseBox, type Board, type BoardImage, type BoardPatch, type BoardStack, type CardProps, type ChatMessage, type ChatRef, type HistoryImage } from '@studio/core'
import { cardSize, ensureLayout, placeLoose, stackCardSize } from './layout.ts'
import { Project, isTldrawRecord, type ImageRow, type StackData, type StackRow } from './project.ts'
import { SIDES, viewsOf } from './views.ts'
import { paintLayers } from './paint.ts'
import { cropAt, cropOfImage } from './versionCrop.ts'
import { fillKind, isEmpty, resizedPx, setEmptyPx } from './emptyCard.ts'
import { importGif, isAnimatedGif } from './animation.ts'

export function boardImage(img: ImageRow | null): BoardImage | null {
  if (!img) return null
  const out: BoardImage = { id: img.id, file: img.file, thumb: Project.thumbFile(img), w: img.w, h: img.h, op: img.op, prompt: img.prompt, created: img.created }
  if (img.media) {
    out.media = img.media
    if (img.media.type === 'vector') {
      if (img.media.files.doc) out.doc = img.media.files.doc
      if (img.media.files.svg) out.svg = img.media.files.svg
    }
  }
  const crop = cropOfImage(img.params)
  if (crop) out.crop = { file: crop.file, w: crop.w, h: crop.h, box: crop.box, at: cropAt(crop) }
  return out
}

export function toBoard(p: Project): Board {
  if (ensureLayout(p)) p.touch()
  const versionIds = new Map<string, string[]>()
  for (const r of p.db.prepare('SELECT id, stack FROM images WHERE stack IS NOT NULL ORDER BY created, rowid').all() as { id: string; stack: string }[]) {
    if (!versionIds.has(r.stack)) versionIds.set(r.stack, [])
    versionIds.get(r.stack)!.push(r.id)
  }
  const stacks: BoardStack[] = p.stacks().map((s) => {
    const img = s.active_image ? p.image(s.active_image) : null
    const size = s.w && s.h ? { w: s.w, h: s.h } : stackCardSize(p, s)
    const out: BoardStack = {
      id: s.id, kind: s.kind, label: s.label, description: s.description, x: s.x ?? 0, y: s.y ?? 0, ...size,
      frame: s.frame, busy: s.busy, error: s.error, status: s.status, origin: s.origin, image: boardImage(img),
      versions: versionIds.get(s.id)?.length ?? 0, versionIds: versionIds.get(s.id) ?? [], created: s.created,
      final: !!s.data.final, tags: s.data.tags ?? [], rating: s.data.rating ?? 0, props: s.data.props ?? {},
      // Statuses left by the removed send link are not shown.
      model_status: /Blender|^Queued in /i.test(s.data.model_status ?? '') ? '' : (s.data.model_status ?? ''),
      marks: img ? p.marks(img.id) : null,
      paint: img ? paintLayers(p, img.id) : null,
      ...boardViews(p, s),
    }
    if (s.data.size) out.size = s.data.size
    const u = s.data.unity
    if (u?.path) out.unity = { path: u.path, root: u.root, auto: !!u.auto, review: !!u.review, rounds: u.rounds ?? 0, hold: !!u.anchor, status: s.data.unity_status ?? '', capture: u.capture ?? '' }
    if (hasImageEffects(s.data.effects)) out.effects = s.data.effects
    if (s.kind === 'chat' && s.data.brief) out.brief = true
    if (s.kind === 'chat') out.thread = (s.data.thread ?? []).map((m) => (m.cards?.length ? { ...m, refs: chatRefs(p, m) } : m))
    const src = s.data.box && p.image(s.data.box.image)
    if (src) out.box = { image: src.id, file: src.file, w: src.w, h: src.h, rect: s.data.box!.rect }
    return out
  })
  return { id: p.id, name: p.name, rev: p.rev, coverImage: p.meta('cover_image', ''), stacks, frames: p.frames(), extra: p.meta<unknown[]>('canvas_extra', []) }
}

/** The cards a chat message is about: the picture each showed then (old messages: what it shows now); a chat attached
 *  to a reply: its title and latest answer. */
function chatRefs(p: Project, m: ChatMessage): ChatRef[] {
  return (m.cards ?? []).map((card, i) => {
    const s = p.stack(card)
    if (s?.kind === 'chat') return { card, label: s.label, image: null, onBoard: !s.hidden, kind: 'chat', text: s.description.slice(0, 240) }
    const img = p.image(m.images?.[i] || s?.active_image || '')
    return { card, label: s?.label ?? '', image: boardImage(img), onBoard: !!s && !s.hidden, ...(s ? { kind: s.kind } : {}) }
  })
}

function boardViews(p: Project, s: StackRow) {
  const v = viewsOf(p, s.id)
  const views = SIDES.flatMap((side) => {
    const img = v.images[side] ? boardImage(p.image(v.images[side]!)) : null
    return img ? [{ side, image: img, stale: v.from[side] !== s.active_image }] : []
  })
  return { views, viewsBusy: v.busy, viewsError: v.error }
}

/** Every image of a stack, oldest first, with the prompts and parameters that made it, and the card it came from when
 *  a parent is another card's image (an extract from a box, a sheet, a branch). */
export function history(p: Project, stack: string): HistoryImage[] {
  const marked = p.markedImages(stack)
  return p.stackImages(stack).map((i) => {
    const out: HistoryImage = { ...boardImage(i)!, parents: i.parents, resolved: i.resolved, params: i.params, marks: marked.has(i.id) }
    for (const id of i.parents) {
      const other = p.image(id)?.stack
      const card = other && other !== stack ? p.stack(other) : null
      if (card && !card.hidden) {
        out.from = { stack: card.id, label: card.label || card.id }
        break
      }
    }
    return out
  })
}

export function setActive(p: Project, stack: string, image: string) {
  const img = p.image(image)
  if (!p.stack(stack) || !img || img.stack !== stack) throw new Error('That version is not in this stack')
  p.updateStack(stack, { active_image: image })
  p.touch()
}

/** Properties as the patch sends them: names trimmed, values a number or a short text, empty ones dropped. */
function cleanProps(props: CardProps): CardProps {
  const out: CardProps = {}
  for (const [k, v] of Object.entries(props).slice(0, 40)) {
    const name = String(k).trim().slice(0, 40)
    if (!name) continue
    if (typeof v === 'number' && Number.isFinite(v)) out[name] = v
    else if (typeof v === 'string' && v.trim()) out[name] = v.trim().slice(0, 200)
  }
  return out
}

export function applyBoardPatch(p: Project, b: BoardPatch) {
  for (const f of b.frames ?? []) if (f.id) p.upsertFrame(f)
  for (const u of b.stacks ?? []) {
    const s = p.stack(u.id)
    if (!s) continue
    const fields: Partial<StackRow> = {}
    for (const k of ['x', 'y', 'w', 'h'] as const) if (typeof u[k] === 'number' && Number.isFinite(u[k])) fields[k] = u[k]
    if (u.frame !== undefined) fields.frame = u.frame && p.frame(u.frame) ? u.frame : null
    if (typeof u.label === 'string') fields.label = u.label
    if (typeof u.hidden === 'boolean') fields.hidden = u.hidden
    const data: StackData = {}
    if (typeof u.final === 'boolean') data.final = u.final
    if (u.box === null) data.box = undefined
    else if (u.box && parseBox(String(u.box.rect))) {
      const image = u.box.image ?? s.data.box?.image
      if (image && p.image(image)) data.box = { image, rect: boxStr(parseBox(String(u.box.rect))!) }
    }
    if (u.props === null) data.props = undefined
    else if (u.props && typeof u.props === 'object') data.props = cleanProps(u.props)
    if (u.effects === null) data.effects = undefined
    else if (u.effects && typeof u.effects === 'object') data.effects = normalizeImageEffects(u.effects)
    if (Array.isArray(u.tags)) data.tags = u.tags.map(String).slice(0, 30)
    if (typeof u.rating === 'number') data.rating = Math.max(0, Math.min(5, Math.round(u.rating)))
    // Deleted cards go to the Archive, by the day they were deleted.
    if (fields.hidden !== undefined && fields.hidden !== s.hidden) data.deleted = fields.hidden ? Date.now() : undefined
    // An empty card: its pixel size follows a resize, or is set (then the card takes its aspect).
    if (isEmpty(s)) {
      const px = resizedPx(s, fields.w ?? undefined, fields.h ?? undefined)
      if (px) data.size = px
    }
    p.updateStack(u.id, { ...fields, data })
    const after = p.stack(u.id)
    if (isEmpty(after) && u.size && typeof u.size.w === 'number' && typeof u.size.h === 'number') setEmptyPx(p, after, u.size)
  }
  for (const m of b.marks ?? []) {
    // Only an image of that card, and records with an id (tldraw records, or Leafer JSON from the Leafer canvas).
    if (p.image(m.image)?.stack !== m.stack || !Array.isArray(m.records)) continue
    const records = m.records.filter((r) => r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string')
    if (!records.some(isTldrawRecord)) p.backupTldrawMarks(m.image)
    p.setMarks(m.image, m.stack, { w: Number(m.w) || 1, stamp: Number(m.stamp) || Date.now(), records })
  }
  for (const id of b.deleteFrames ?? []) p.deleteFrame(id)
  if (Array.isArray(b.extra)) {
    // The tldraw free shapes are kept once when the Leafer canvas first saves its own.
    const old = p.meta<unknown[]>('canvas_extra', [])
    if (old.some(isTldrawRecord) && !b.extra.some(isTldrawRecord) && !p.meta('canvas_extra_tldraw', null)) p.setMeta('canvas_extra_tldraw', old)
    p.setMeta('canvas_extra', b.extra)
  }
  p.touch()
}

/** Images dropped or pasted on the canvas: one new card each, centred on the drop point. Dropped on an empty card
 *  (`into`), the first one becomes its content, centred where the card was. */
export async function importImages(p: Project, files: { data: Buffer; name?: string }[], at?: { x: number; y: number }, into?: string) {
  const created: string[] = []
  const sizes: { id: string; w: number; h: number }[] = []
  let empty = into ? p.stack(into) : null
  // Animated GIFs become animation cards (animation.ts), the first one into the empty card dropped on.
  const rest: typeof files = []
  for (const f of files) {
    if (!(await isAnimatedGif(f.data))) {
      rest.push(f)
      continue
    }
    created.push(await importGif(p, f, { into: isEmpty(empty) ? empty : undefined, at }))
    if (isEmpty(empty)) empty = null
  }
  files = rest
  if (isEmpty(empty) && files.length) {
    const f = files.shift()!
    const img = await p.addImage({ data: f.data, op: 'import', stack: empty.id, params: { name: f.name } })
    fillKind(p, empty, 'image')
    const size = cardSize(img.w, img.h)
    const cx = (empty.x ?? 0) + (empty.w ?? size.w) / 2
    const cy = (empty.y ?? 0) + (empty.h ?? size.h) / 2
    const name = f.name?.replace(/\.[^.]+$/, '')
    p.updateStack(empty.id, { active_image: img.id, ...size, x: Math.round(cx - size.w / 2), y: Math.round(cy - size.h / 2), ...((empty.label && empty.label !== 'Card') || !name ? {} : { label: name }) })
    created.push(empty.id)
  }
  for (const f of files) {
    const s = p.insertStack(f.name?.replace(/\.[^.]+$/, '') || 'image', { kind: 'image', label: f.name?.replace(/\.[^.]+$/, '') ?? '' })
    const img = await p.addImage({ data: f.data, op: 'import', stack: s.id, params: { name: f.name } })
    p.updateStack(s.id, { active_image: img.id })
    sizes.push({ id: s.id, ...cardSize(img.w, img.h) })
    created.push(s.id)
  }
  const start = at && sizes.length ? { x: at.x - sizes[0].w / 2, y: at.y - sizes[0].h / 2 } : undefined
  if (sizes.length) placeLoose(p, sizes, start)
  p.touch()
  return created
}


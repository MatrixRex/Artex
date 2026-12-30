/** Vector AI (docs/leafer-migration.md, phase 2 step 10).
 *
 *   vectorize   an image card (or one of its versions) traced into a new vector card with vtracer, optionally redrawn
 *               as flat colour art by the image model first
 *   generate    from a prompt: icons and logos as SVG written by the chat model (from the references, or from a design
 *               the image model draws first), checked against its own render and fixed; illustrations drawn as flat art
 *               by the image model and traced
 *
 * vtracer comes from @neplex/vectorizer, a napi-rs build of it with a prebuilt binary per platform (win32-x64 among
 * them), loaded like sharp: kept out of the server bundle and resolved from apps/server/node_modules.
 *
 * A version made here has the SVG but no Leafer document (that needs the browser's SVG importer): its media is
 * { type: 'vector', files: { svg } } and its PNG is drawn from the SVG by sharp. The web app builds the document from
 * the SVG when the card is first opened, and saving it writes an ordinary vector version.
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { vectorizeRaw, type Config } from '@neplex/vectorizer'
import { aspectRatio, assemblePrompt, caps, type Aspect } from '@studio/core'
import { fitAspect, isTransparent } from './imaging.ts'
import { cardSize, placeBeside } from './layout.ts'
import { getPresets, getSettings } from './library.ts'
import { newId, type Project } from './project.ts'
import { queue } from './queue.ts'
import { askText, generateImage, type Usage, roleRef } from './ai/index.ts'
import { kindsOf, pickContext } from './context.ts'

// -- tracing ------------------------------------------------------------------------------------------------------------

export type Detail = 'low' | 'medium' | 'high'

export interface TraceOptions {
  /** Colours to reduce the picture to before tracing (2-64); 0: vtracer clusters the colours itself. */
  colors: number
  detail: Detail
}

/** Long side the picture is traced at: vtracer's time grows with the area, and finer than this only adds specks. */
const TRACE_SIDE = 1024

const DETAIL: Record<Detail, { median: number; speckle: number; precision: number; layer: number; corner: number; length: number; splice: number }> = {
  low: { median: 7, speckle: 40, precision: 5, layer: 32, corner: 60, length: 6, splice: 45 },
  medium: { median: 5, speckle: 16, precision: 6, layer: 16, corner: 60, length: 4, splice: 45 },
  high: { median: 0, speckle: 6, precision: 7, layer: 8, corner: 45, length: 3.5, splice: 30 },
}

const clampColors = (n: unknown) => {
  const v = Math.round(Number(n) || 0)
  return v <= 0 ? 0 : Math.max(2, Math.min(64, v))
}
const readDetail = (d: unknown): Detail => (d === 'low' || d === 'high' ? d : 'medium')

/** Trace a picture: an SVG the picture's traced size (long side TRACE_SIDE at most), with a viewBox. */
export async function trace(input: string | Buffer, o: TraceOptions) {
  const { data, info } = await sharp(input).ensureAlpha().resize(TRACE_SIDE, TRACE_SIDE, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  // Soft edges would trace as rings of half-transparent colour: each pixel is in or out.
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= 128) data[i] = 255
    else data[i - 3] = data[i - 2] = data[i - 1] = data[i] = 0
  }
  const d = DETAIL[o.detail]
  let pixels = data
  // Painted texture would trace as thousands of specks: a median filter first gives coherent areas (not on high).
  if (d.median) pixels = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).median(d.median).raw().toBuffer()
  const colors = clampColors(o.colors)
  const palette = new Set<number>()
  if (colors) {
    // libimagequant (through sharp) picks the palette; no dithering, so flat areas stay flat.
    const q = await sharp(pixels, { raw: { width: w, height: h, channels: 4 } }).png({ palette: true, colours: colors, dither: 0 }).toBuffer()
    pixels = (await sharp(q).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3]) palette.add((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2])
  }
  // Sizes are for a 1024 px picture; a smaller one gets proportionally smaller specks.
  const k = Math.max(w, h) / TRACE_SIDE
  const config: Config = {
    colorMode: 0, // colour
    hierarchical: 0, // stacked: each shape whole, the ones above drawn over it (imports as plain filled paths)
    filterSpeckle: Math.max(1, Math.round(d.speckle * k)),
    // A reduced palette is traced exactly: every colour its own layer.
    colorPrecision: colors ? 8 : d.precision,
    layerDifference: colors ? 1 : d.layer,
    mode: 2, // splines
    cornerThreshold: d.corner,
    lengthThreshold: d.length,
    maxIterations: 10,
    spliceThreshold: d.splice,
    pathPrecision: 1,
  }
  let raw = await vectorizeRaw(pixels, { width: w, height: h }, config)
  // vtracer fills each shape with the mean colour of what it merged into it: back to the palette's colours.
  const pal = [...palette]
  if (pal.length) raw = raw.replace(/fill="#([0-9a-f]{6})"/gi, (_, hex: string) => `fill="${nearest(parseInt(hex, 16), pal)}"`)
  return { svg: tidySVG(raw, w, h), w, h }
}

function nearest(c: number, palette: number[]) {
  let best = palette[0]
  let bd = Infinity
  for (const p of palette) {
    const dr = ((c >> 16) & 255) - ((p >> 16) & 255)
    const dg = ((c >> 8) & 255) - ((p >> 8) & 255)
    const db = (c & 255) - (p & 255)
    const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db
    if (d < bd) (bd = d), (best = p)
  }
  return `#${best.toString(16).padStart(6, '0')}`
}

// -- SVG text -----------------------------------------------------------------------------------------------------------

/** The size an SVG is drawn at: width and height, else the viewBox's. */
export function svgSize(svg: string): { w: number; h: number } {
  const tag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? ''
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
  const vb = (attr('viewBox') ?? '').split(/[\s,]+/).map(parseFloat)
  const hasVB = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0
  const len = (v?: string) => (v && !v.trim().endsWith('%') ? parseFloat(v) : NaN)
  let w = len(attr('width'))
  let h = len(attr('height'))
  if (!(w > 0) && !(h > 0)) return hasVB ? { w: vb[2], h: vb[3] } : { w: 300, h: 150 }
  if (!(w > 0)) w = hasVB ? (h * vb[2]) / vb[3] : h
  if (!(h > 0)) h = hasVB ? (w * vb[3]) / vb[2] : w
  return { w, h }
}

/** vtracer's output as a standalone SVG: no XML prolog or comment, a viewBox. */
function tidySVG(raw: string, w: number, h: number) {
  const body = raw.replace(/<\?xml[^>]*\?>/i, '').replace(/<!--[\s\S]*?-->/g, '').trim()
  return body.replace(/<svg\b[^>]*>/i, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`)
}

/** An SVG the chat model wrote, made safe and drawable: the <svg> element alone, no scripts, event handlers, foreign
 *  content or outside links; given a size when it has only a viewBox; small icons drawn at 512 on the long side (the
 *  viewBox keeps the drawing). */
export function cleanSVG(text: string) {
  const m = /<svg\b[\s\S]*<\/svg>/i.exec(text)
  if (!m) throw new Error('The model wrote no SVG')
  let svg = m[0]
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|foreignObject|iframe|object|embed|audio|video)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|audio|video)\b[^>]*\/>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    // Links stay inside the file (#id) or are embedded pictures (data:image/...).
    .replace(/\s(xlink:)?href\s*=\s*("([^"]*)"|'([^']*)')/gi, (all, _x, _q, a, b) => (/^\s*(#|data:image\/)/i.test(a ?? b ?? '') ? all : ''))
  if (!/\sxmlns\s*=/.test(/<svg\b[^>]*>/i.exec(svg)![0])) svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  const { w, h } = svgSize(svg)
  const tag = /<svg\b[^>]*>/i.exec(svg)![0]
  const hasVB = /\sviewBox\s*=/i.test(tag)
  const k = Math.max(w, h) < 256 ? 512 / Math.max(w, h) : 1
  let next = tag.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '')
  next = next.replace(/<svg\b/i, `<svg width="${+(w * k).toFixed(3)}" height="${+(h * k).toFixed(3)}"${hasVB ? '' : ` viewBox="0 0 ${+w.toFixed(3)} ${+h.toFixed(3)}"`}`)
  return svg.replace(tag, next)
}

/** The SVG drawn to a PNG by sharp (librsvg), about 1024 px on the long side (at most 2048). */
export async function svgPNG(svg: string) {
  const { w, h } = svgSize(svg)
  const density = Math.max(1, Math.min(2048 / Math.max(w, h), Math.max(1, 1024 / Math.max(w, h))) * 72)
  return sharp(Buffer.from(svg), { density }).png().toBuffer()
}

/** A vector version from an SVG alone (see the top of the file). Returns the image row. */
export async function addSvgVersion(p: Project, o: { stack: string; svg: string; parents?: string[]; prompt?: string; resolved?: string; params?: Record<string, unknown> }) {
  const file = `images/${newId()}.svg`
  fs.writeFileSync(path.join(p.folder, file), o.svg)
  return p.addImage({
    data: await svgPNG(o.svg), op: 'vector', stack: o.stack, parents: o.parents ?? [], prompt: o.prompt, resolved: o.resolved, ext: '.png',
    params: o.params, media: { type: 'vector', files: { svg: file } },
  })
}

/** Show a finished vector version on its card, sized to the drawing with its centre kept. */
function finish(p: Project, stack: string, img: { id: string; w: number; h: number }) {
  const size = cardSize(img.w, img.h)
  const cur = p.stack(stack)
  const x = cur?.x != null && cur.w ? cur.x + (cur.w - size.w) / 2 : cur?.x
  p.updateStack(stack, { active_image: img.id, busy: false, status: '', error: '', ...size, x })
  p.touch()
}

const fail = (p: Project, { stack }: { stack: string }, error: string) => {
  p.updateStack(stack, { busy: false, status: '', error })
  p.touch()
}

// -- vector as reference ----------------------------------------------------------------------------------------------

/** Longest SVG source given to a chat step (characters); a longer one is cut (the picture is attached anyway). */
const SVG_NOTE_MAX = 24_000

/** For chat steps: the SVG source of every vector version among `images` (attached in that order, the first as image
 *  `firstIndex`), so the model can read the shapes and colours exactly; '' when there are none. */
export function svgNotes(p: Project, images: string[], firstIndex = 1) {
  const parts: string[] = []
  images.forEach((id, i) => {
    const img = p.image(id)
    const file = img?.media?.type === 'vector' ? img.media.files.svg ?? '' : ''
    if (!file) return
    let src = ''
    try {
      src = fs.readFileSync(path.join(p.folder, file), 'utf8')
    } catch {
      return
    }
    const cut = src.length > SVG_NOTE_MAX ? `${src.slice(0, SVG_NOTE_MAX)}\n<!-- cut: ${src.length - SVG_NOTE_MAX} more characters -->` : src
    parts.push(`Image ${firstIndex + i} is a vector drawing; its SVG source:\n${cut}`)
  })
  return parts.length ? `\n${parts.join('\n\n')}\n` : ''
}

// -- vectorize ----------------------------------------------------------------------------------------------------------

/** Asks the image model for the picture as flat colour art, ready to trace. */
const flatRedraw = (colors: number, transparent: boolean) =>
  'Redraw the attached image as clean flat vector art, ready to be traced into shapes: keep the subject, composition, ' +
  'framing, proportions and colours exactly, but draw it with crisp hard-edged flat shapes, ' +
  `${colors ? `a limited palette of at most ${colors} flat colours` : 'a limited palette of flat colours'}, clear outlines where ` +
  'shapes meet, and no gradients, texture, noise, blur, soft shading or tiny details. ' +
  (transparent ? 'Keep the background transparent.' : 'Keep the background plain and flat.')

interface VectorizePayload {
  stack: string
  /** The picture traced (image id). */
  source: string
  colors: number
  detail: Detail
  /** Redraw as flat colour art with the image model before tracing. */
  redraw: boolean
  quality: string
  model?: string
}

queue.register<VectorizePayload>('vectorize', {
  async run(p, v) {
    if (!p.stack(v.stack)) return
    const src = p.image(v.source)
    if (!src) throw new Error('The picture is gone')
    let input: string | Buffer = p.imagePath(src)
    let resolved = ''
    if (v.redraw) {
      p.updateStack(v.stack, { status: 'Redrawing flat…' })
      p.touch()
      resolved = flatRedraw(v.colors, await isTransparent(input))
      const out = await generateImage({ prompt: resolved, images: [input], model: roleRef('image', v.model), quality: v.quality, transparent: await isTransparent(input) })
      // Back to the source's proportions (the model draws on its own canvas sizes).
      input = await fitAspect(out.png, src.w / src.h, 'crop')
    }
    p.updateStack(v.stack, { status: 'Tracing…' })
    p.touch()
    const t = await trace(input, { colors: v.colors, detail: v.detail })
    const img = await addSvgVersion(p, {
      stack: v.stack, svg: t.svg, parents: [src.id], prompt: v.redraw ? 'Vectorized (flat redraw)' : 'Vectorized', resolved,
      params: { vectorize: { colors: v.colors, detail: v.detail, redraw: v.redraw, source: src.id } },
    })
    finish(p, v.stack, img)
  },
  fail,
})

export interface VectorizeRequest {
  /** Cards to vectorize (each its current picture, or `image` for a single card). */
  stacks: string[]
  /** A particular version of the one card. */
  image?: string
  colors?: number
  detail?: Detail
  redraw?: boolean
  quality?: string
  model?: string
}

export function runVectorize(p: Project, r: VectorizeRequest) {
  const settings = getSettings()
  const ids: string[] = []
  const jobs: { type: string; payload: VectorizePayload }[] = []
  for (const sid of r.stacks ?? []) {
    const s = p.stack(sid)
    const image = (r.stacks.length === 1 && r.image) || s?.active_image
    const img = image ? p.image(image) : null
    if (!s || !img || !caps(s.kind).trace) continue
    const card = p.insertStack(`${s.id}_vec`, { kind: 'vector', label: `${s.label || 'Image'} · vector`, busy: true, status: 'Queued', origin: s.id })
    placeBeside(p, s.id, [{ id: card.id, ...cardSize(img.w, img.h) }])
    ids.push(card.id)
    jobs.push({
      type: 'vectorize',
      payload: { stack: card.id, source: img.id, colors: clampColors(r.colors ?? 16), detail: readDetail(r.detail), redraw: !!r.redraw, quality: r.quality || settings.quality, model: r.model },
    })
  }
  if (!jobs.length) throw new Error('Select image cards to vectorize')
  p.touch()
  queue.enqueue(p, 'Vectorize', '{ok}/{total} vector cards ready', jobs)
  return ids
}

// -- generate -----------------------------------------------------------------------------------------------------------

export type VectorKind = 'icon' | 'illustration'

/** Asks the image model for art that traces well. */
export const FLAT_ART =
  'Flat vector illustration: crisp hard-edged shapes in a limited palette of flat colours, bold clear silhouettes and ' +
  'clean outlines, no gradients, texture, noise, blur, soft shading, photographic detail or tiny specks, on a plain flat background.'

/** Asks the image model for a concept of an icon, which the chat model then draws as SVG: writing coordinates blind it
 *  gets proportions and shapes wrong even for simple things, copying a picture it does well. */
const ICON_ART =
  'Flat vector icon or logo design: a few simple bold shapes, a small palette of flat colours, clean geometric forms and ' +
  'smooth curves, clear silhouette readable at small sizes, centred with a margin, no gradients, texture, noise, soft ' +
  'shading, photographic detail or tiny specks, on a plain flat background.'

/** What SVG drawing may use (also for edits). */
const SVG_RULES =
  'Use only path, rect, circle, ellipse, polygon, polyline, line, g, defs, linearGradient, radialGradient and clipPath, ' +
  'with fill and stroke attributes (no CSS <style>, filters, masks, images, scripts or <text>: draw any letters as paths). ' +
  'Build parts from primitives where they fit (circle, ellipse, rect with rx) and paths with few smooth curves (C, Q, A) ' +
  'otherwise; mirror the coordinates of symmetric parts exactly; draw back to front; close every shape; group parts in ' +
  '<g> with ids that name them (e.g. id="handle"); whole numbers or one decimal.'

/** How the chat model answers with an SVG: no JSON (escaping a long SVG inside a JSON string costs it accuracy). */
const SVG_ANSWER = 'Answer with the SVG alone in one ```svg code block'

function iconPrompt(text: string, style: string, aspect: Aspect, refs: number, concept: boolean, notes: string) {
  const r = aspectRatio(aspect)
  const vw = r >= 1 ? 512 : Math.round(512 * r)
  const vh = r >= 1 ? Math.round(512 / r) : 512
  return (
    'You are a senior vector designer. Draw this as an SVG icon or logo: ' + `${text}\n` +
    (style ? `Art direction: ${style}\n` : '') +
    (concept
      ? 'The attached image is the approved design: reproduce it faithfully as vector shapes (the same parts, silhouette, ' +
        'proportions, positions and colours), cleaned up: crisp, balanced and simplified where it is noisy. Ignore its ' +
        'background unless it is part of the design.\n'
      : refs ? `The attached image${refs > 1 ? 's are references' : ' is a reference'} for it.${notes}\n` : '') +
    'Work it out before you write: the parts, where each sits on the viewBox grid (its box in coordinates), its shape and ' +
    'colour, and which overlap which.\n' +
    `Rules: one <svg> element with xmlns, viewBox="0 0 ${vw} ${vh}", width="${vw}" height="${vh}". ${SVG_RULES} Clean, ` +
    'balanced, readable at small sizes, centred with a little margin, a small palette. Transparent background unless a ' +
    'background is asked for.\n' +
    `${SVG_ANSWER}, after one line "TITLE: <2-4 word name>".`
  )
}

/** The SVG in a chat answer (made safe by cleanSVG), or '' when it wrote none. */
const svgIn = (text: string) => (/<svg\b[\s\S]*<\/svg>/i.test(text) ? cleanSVG(text) : '')

/** Rounds of looking at the render and fixing it, after the first drawing. */
const CHECK_ROUNDS = 2

/** The chat model looks at how its SVG renders next to what it was drawing and fixes what is off, up to CHECK_ROUNDS
 *  times (it says OK when it matches). `images` are the pictures it worked from; the render is attached after them. */
async function checkSVG(o: { svg: string; task: string; images: Buffer[]; stack: string; p: Project; usage: Usage[] }) {
  let svg = o.svg
  for (let round = 1; round <= CHECK_ROUNDS; round++) {
    o.p.updateStack(o.stack, { status: `Checking the drawing (${round}/${CHECK_ROUNDS})…` })
    o.p.touch()
    const render = await sharp(await svgPNG(svg)).flatten({ background: GREY }).resize(1024, 1024, { fit: 'inside' }).png().toBuffer()
    const n = o.images.length
    const prompt =
      'You are a senior vector designer checking your own SVG.\n' + `${o.task}\n` +
      (n ? `Image${n > 1 ? `s 1-${n} are` : ' 1 is'} what you worked from; image ${n + 1} is how your SVG renders now.\n` : 'The attached image is how your SVG renders now.\n') +
      'Transparent areas show as plain mid grey in every image.\n' +
      `Your SVG:\n${svg}\n` +
      'Compare carefully, part by part: missing or extra parts, wrong shapes, proportions, positions or overlaps, broken or ' +
      'stray paths, wrong colours, lopsided symmetry, poor centring or margins. If it is right, answer with the single word ' +
      `OK. Otherwise fix every problem you found and answer with the whole corrected SVG (same viewBox, width and height). ${SVG_RULES}\n` +
      `${SVG_ANSWER}.`
    const { text, usage } = await askText(prompt, [...o.images.map((data) => ({ data })), { data: render }], { effort: 'high' })
    if (usage) o.usage.push(usage)
    const next = svgIn(text)
    if (!next) break
    svg = next
  }
  return svg
}

/** What transparency is shown on to the chat model: on white or black, white or dark parts at the edges vanish. */
const GREY = '#8a8a8a'

/** A picture for the chat model: 1024 at most, transparency on GREY. */
const shrink = async (file: string) => sharp(file).flatten({ background: GREY }).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()

interface VectorGenPayload {
  stack: string
  kind: VectorKind
  text: string
  display: string
  styles: string[]
  /** Reference image ids (selected and pasted cards). */
  refs: string[]
  aspect: Aspect
  quality: string
  model?: string
  transparent: boolean
  /** Project context modules picked in the prompt bar. */
  context?: string[]
}

queue.register<VectorGenPayload>('vector_generate', {
  async run(p, g) {
    if (!p.stack(g.stack)) return
    const styles = getPresets(g.styles)
    const ctx = await pickContext(p, { kinds: kindsOf({ styles: g.styles, vector: g.kind }), picked: g.context, stack: g.stack, prompt: g.display || g.text })
    const context = ctx.used.length ? ctx.used : undefined
    if (g.kind === 'icon') {
      const style = styles.map((s) => s.prompt).join('; ')
      let parents = g.refs
      let pics = await Promise.all(g.refs.map((id) => shrink(p.imagePath(id))))
      // No reference: the image model draws the design first (kept off the board, as the version's parent).
      if (!g.refs.length) {
        p.updateStack(g.stack, { status: 'Designing…' })
        p.touch()
        const model = roleRef('image', g.model)
        const resolved = assemblePrompt({ template: ICON_ART, text: g.text, styles, aspect: g.aspect, transparent: g.transparent, refs: 0 })
        const out = await generateImage({ prompt: resolved, images: ctx.refs, model: model, quality: g.quality, transparent: g.transparent, guide: ctx.guide })
        const png = await fitAspect(out.png, aspectRatio(g.aspect), g.transparent ? 'pad' : 'crop')
        const concept = await p.addImage({ data: png, op: 'generate', stack: null, parents: [], prompt: g.display, resolved, params: { image_model: model, vectorGenerate: 'icon concept', usage: out.usage, approximate: out.approximate } })
        parents = [concept.id]
        pics = [await shrink(p.imagePath(concept))]
      }
      p.updateStack(g.stack, { status: 'Drawing SVG…' })
      p.touch()
      const prompt =
        (ctx.guide ? `Project art guide (follow it where it applies to this icon):\n"""\n${ctx.guide}\n"""\n` : '') +
        iconPrompt(g.text, style, g.aspect, g.refs.length, !g.refs.length, svgNotes(p, g.refs))
      const usage: Usage[] = []
      const first = await askText(prompt, pics.map((data) => ({ data })), { effort: 'high' })
      if (first.usage) usage.push(first.usage)
      let svg = svgIn(first.text)
      if (!svg) throw new Error('The model wrote no SVG')
      const title = (/^\s*TITLE:\s*(.+)$/im.exec(first.text)?.[1] ?? '').replace(/[*`"]/g, '').trim().slice(0, 60)
      if (title) p.updateStack(g.stack, { label: title })
      svg = await checkSVG({ svg, task: `The SVG is an icon or logo: ${g.text}${style ? ` (art direction: ${style})` : ''}`, images: pics, stack: g.stack, p, usage })
      const img = await addSvgVersion(p, { stack: g.stack, svg, parents, prompt: g.display, resolved: prompt, params: { vectorGenerate: 'icon', chat_model: roleRef('text'), context, usage } })
      return finish(p, g.stack, img)
    }
    p.updateStack(g.stack, { status: 'Drawing…' })
    p.touch()
    const model = roleRef('image', g.model)
    const resolved = assemblePrompt({ template: FLAT_ART, text: g.text, styles, aspect: g.aspect, transparent: g.transparent, refs: g.refs.length })
    const out = await generateImage({ prompt: resolved, images: [...g.refs.map((id) => p.imagePath(id)), ...ctx.refs], model: model, quality: g.quality, transparent: g.transparent, guide: ctx.guide })
    const png = await fitAspect(out.png, aspectRatio(g.aspect), g.transparent ? 'pad' : 'crop')
    // The flat picture is kept off the board, as the traced version's parent.
    const flat = await p.addImage({ data: png, op: 'generate', stack: null, parents: g.refs, prompt: g.display, resolved, params: { image_model: model, vectorGenerate: 'illustration', context, usage: out.usage, approximate: out.approximate } })
    p.updateStack(g.stack, { status: 'Tracing…' })
    p.touch()
    const t = await trace(png, { colors: 16, detail: 'medium' })
    const img = await addSvgVersion(p, { stack: g.stack, svg: t.svg, parents: [flat.id], prompt: g.display, params: { vectorize: { colors: 16, detail: 'medium', redraw: false, source: flat.id } } })
    finish(p, g.stack, img)
  },
  fail,
})

// -- edit ---------------------------------------------------------------------------------------------------------------

/** A text edit on a vector card makes a new vector version of it (never a flat picture). A drawing written as SVG (an
 *  icon, a logo, a small hand-made drawing) is rewritten by the chat model; a traced one (an illustration, a long SVG,
 *  or a version with no SVG) is edited by the image model as flat art and traced again. */
export interface VectorEditPayload {
  stack: string
  /** The version edited (image id). */
  source: string
  /** The instruction, presets and notes expanded. */
  text: string
  display: string
  input: string
  /** Reference image ids. */
  refs: string[]
  styles: string[]
  quality: string
  model?: string
}

function svgOf(p: Project, id: string) {
  const img = p.image(id)
  const file = img?.media?.type === 'vector' ? img.media.files.svg ?? '' : ''
  if (!file) return ''
  try {
    return fs.readFileSync(path.join(p.folder, file), 'utf8')
  } catch {
    return ''
  }
}

function svgEditPrompt(text: string, style: string, svg: string, refs: number) {
  const { w, h } = svgSize(svg)
  return (
    'You are a senior vector designer. Edit this SVG drawing as asked and change nothing else: keep every other shape, ' +
    'colour, id, position, the viewBox and the overall style exactly as they are.\n' +
    `Edit: ${text}\n` +
    (style ? `Art direction: ${style}\n` : '') +
    `Attached: image 1 is the drawing as it renders now${refs ? `; the other image${refs > 1 ? 's are references' : ' is a reference'} named in the edit` : ''}.\n` +
    `The SVG (${Math.round(w)}x${Math.round(h)}):\n${svg}\n` +
    'Work out first which shapes change and where they go on the viewBox grid.\n' +
    `Rules: one <svg> element with xmlns and the same viewBox, width and height. ${SVG_RULES}\n` +
    `${SVG_ANSWER}.`
  )
}

const flatEdit = (text: string, transparent: boolean, refs: number) =>
  `Edit the attached image (image 1${refs ? `; the other image${refs > 1 ? 's are references' : ' is a reference'}` : ''}): ${text}\n` +
  'Change only what the edit asks and keep everything else (subject, composition, framing, proportions, colours) exactly. ' +
  'It is flat vector art that will be traced into shapes again: keep it crisp hard-edged flat shapes in a limited palette ' +
  'of flat colours with clear outlines where shapes meet, and no gradients, texture, noise, blur, soft shading or tiny details. ' +
  (transparent ? 'Keep the background transparent.' : 'Keep the background plain and flat.')

queue.register<VectorEditPayload>('vector_edit', {
  async run(p, e) {
    if (!p.stack(e.stack)) return
    const src = p.image(e.source)
    if (!src) throw new Error('The version is gone')
    const style = getPresets(e.styles).map((s) => s.prompt).join('; ')
    const poster = p.imagePath(src)
    const svg = svgOf(p, src.id)
    const traced = !svg || svg.length > SVG_NOTE_MAX || !!(src.params as { vectorize?: unknown } | null)?.vectorize
    if (!traced) {
      p.updateStack(e.stack, { status: 'Editing SVG…' })
      p.touch()
      const prompt = svgEditPrompt(e.text, style, svg, e.refs.length)
      const pics = await Promise.all([src.id, ...e.refs].map((id) => p.imagePath(id)).filter(Boolean).map(shrink))
      const usage: Usage[] = []
      const first = await askText(prompt, pics.map((data) => ({ data })), { effort: 'high' })
      if (first.usage) usage.push(first.usage)
      const drawn = svgIn(first.text)
      if (!drawn) throw new Error('The model wrote no SVG')
      const out = await checkSVG({
        svg: drawn, task: `The SVG is image 1 edited as asked: ${e.text}${style ? ` (art direction: ${style})` : ''}. Everything the edit does not ask for stays as in image 1.`,
        images: pics, stack: e.stack, p, usage,
      })
      const img = await addSvgVersion(p, { stack: e.stack, svg: out, parents: [src.id, ...e.refs], prompt: e.display, resolved: prompt, params: { input: e.input, vectorEdit: 'svg', chat_model: roleRef('text'), usage } })
      return finish(p, e.stack, img)
    }
    p.updateStack(e.stack, { status: 'Editing…' })
    p.touch()
    const transparent = await isTransparent(poster)
    const model = roleRef('image', e.model)
    const resolved = [flatEdit(e.text, transparent, e.refs.length), style && `Art direction: ${style}.`].filter(Boolean).join(' ')
    const out = await generateImage({ prompt: resolved, images: [poster, ...e.refs.map((id) => p.imagePath(id))], model: model, quality: e.quality, transparent })
    const png = await fitAspect(out.png, src.w / src.h, transparent ? 'pad' : 'crop')
    // The flat picture is kept off the board, as the traced version's parent.
    const flat = await p.addImage({ data: png, op: 'edit', stack: null, parents: [src.id, ...e.refs], prompt: e.display, resolved, params: { input: e.input, image_model: model, vectorEdit: 'trace', usage: out.usage, approximate: out.approximate } })
    p.updateStack(e.stack, { status: 'Tracing…' })
    p.touch()
    const before = (src.params as { vectorize?: { colors?: number; detail?: Detail } } | null)?.vectorize
    const colors = clampColors(before?.colors ?? 16), detail = readDetail(before?.detail)
    const t = await trace(png, { colors, detail })
    const img = await addSvgVersion(p, { stack: e.stack, svg: t.svg, parents: [flat.id], prompt: e.display, resolved, params: { input: e.input, vectorize: { colors, detail, redraw: false, source: flat.id } } })
    finish(p, e.stack, img)
  },
  fail,
})

// -- repaint ------------------------------------------------------------------------------------------------------------

/** Repaint on a vector card: the brushed edit's picture (edit.ts, `png`, the poster's size) changes only the shapes of
 *  what it changed in the painted part. What changed (pixels that moved from the drawing, inside the paint) is traced on
 *  its own and laid over the drawing as a patch clipped to it, so what the model only redrew stays the drawing's own;
 *  old root shapes wholly inside the change are dropped (they were replaced); every other shape stays exactly as it
 *  was. The patch's colours snap to the drawing's own where they are close, so a repainted part keeps its palette. */
export const REPAINT_FLAT =
  'This is flat vector art that will be traced into shapes: draw the change as crisp hard-edged flat shapes in the ' +
  "picture's own colours, with clear outlines like the rest, and no gradients, texture, noise, blur or soft shading."

/** Colours closer than this (the weighted RGB distance of `nearest`, about 20 per channel) snap to the drawing's. */
const SNAP = 3600

function viewBoxOf(svg: string): [number, number, number, number] {
  const tag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? ''
  const vb = (/\sviewBox\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '').split(/[\s,]+/).map(parseFloat)
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return vb as [number, number, number, number]
  const { w, h } = svgSize(svg)
  return [0, 0, w, h]
}

/** The root's child elements, each as its source text. */
function rootChildren(body: string) {
  const out: string[] = []
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:.-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g
  let depth = 0
  let start = 0
  for (let m; (m = re.exec(body)); ) {
    if (!m[2]) continue // a comment
    if (m[1]) {
      if (--depth === 0) out.push(body.slice(start, re.lastIndex))
      continue
    }
    if (depth === 0) start = m.index
    if (m[3]) {
      if (depth === 0) out.push(body.slice(start, re.lastIndex))
    } else depth++
  }
  return out
}

type Matrix = [number, number, number, number, number, number]
const NUM = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g

/** A transform attribute as a matrix: none, a translate or a matrix (what vtracer and the vector editor write). */
function matrixOf(el: string): Matrix | null {
  const t = /^<\w+\b(?:[^>"']|"[^"]*"|'[^']*')*?\stransform\s*=\s*"([^"]*)"/i.exec(el)?.[1]?.trim() ?? ''
  if (!t) return [1, 0, 0, 1, 0, 0]
  const n = (t.match(NUM) ?? []).map(Number)
  if (/^translate\(/.test(t) && (n.length === 1 || n.length === 2)) return [1, 0, 0, 1, n[0], n[1] ?? 0]
  if (/^matrix\(/.test(t) && n.length === 6) return n as Matrix
  return null
}

/** A path element's points (through its own transform), when its outline is absolute M L C Q Z only. */
function pathPoints(el: string) {
  const d = /\sd\s*=\s*"([^"]*)"/i.exec(el)?.[1] ?? ''
  const m = matrixOf(el)
  if (!d || !m || !/^[MLCQZz\d\s.,eE+-]+$/.test(d)) return null
  const n = (d.match(NUM) ?? []).map(Number)
  if (n.length < 2 || n.length % 2) return null
  const pts: [number, number][] = []
  for (let i = 0; i < n.length; i += 2) pts.push([m[0] * n[i] + m[2] * n[i + 1] + m[4], m[1] * n[i] + m[3] * n[i + 1] + m[5]])
  return pts
}

/** A root shape's points in the drawing's units, when it is simple enough to read: a path (vtracer's shapes), or a
 *  group of plain paths under one transform (the vector editor's). Null otherwise (it is kept as it is). */
function shapePoints(el: string) {
  if (/^<path\b/i.test(el)) return /\/>$/.test(el) ? pathPoints(el) : null
  if (!/^<g\b/i.test(el) || /clip-path|mask=|filter=/i.test(el)) return null
  const g = matrixOf(el)
  const paths = el.slice(el.indexOf('>') + 1, el.lastIndexOf('</')).match(/<path\b(?:[^>"']|"[^"]*"|'[^']*')*\/>/g) ?? []
  const rest = el.slice(el.indexOf('>') + 1, el.lastIndexOf('</')).replace(/<path\b(?:[^>"']|"[^"]*"|'[^']*')*\/>/g, '').trim()
  if (!g || !paths.length || rest) return null
  const pts: [number, number][] = []
  for (const p of paths) {
    const q = pathPoints(p)
    if (!q) return null
    for (const [x, y] of q) pts.push([g[0] * x + g[2] * y + g[4], g[1] * x + g[3] * y + g[5]])
  }
  return pts
}

/** A 0/1 mask grown by about `r` pixels. */
async function grow(m: Uint8Array, w: number, h: number, r: number) {
  const a = await sharp(Buffer.from(m.map((v) => v * 255)), { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.5, r)).extractChannel(0).raw().toBuffer()
  return Uint8Array.from(a, (v) => (v > 20 ? 1 : 0))
}

/** How far a pixel must move (largest channel difference) to count as changed by a repaint. */
const CHANGED = 40

const inner = (svg: string) => svg.slice((/<svg\b[^>]*>/i.exec(svg)?.index ?? 0) + (/<svg\b[^>]*>/i.exec(svg)?.[0].length ?? 0), svg.lastIndexOf('</svg>'))

export async function vectorPatch(p: Project, o: { stack: string; source: string; png: Buffer; mask: string; prompt: string; resolved?: string; parents: string[]; params: Record<string, unknown> }) {
  const src = p.image(o.source)
  if (!src) throw new Error('The version is gone')
  const before = (src.params as { vectorize?: { colors?: number; detail?: Detail } } | null)?.vectorize
  const colors = clampColors(before?.colors ?? 16), detail = readDetail(before?.detail)
  const svg = svgOf(p, src.id)
  // A version with no SVG (a picture from before vector edits): the whole result is traced.
  if (!svg) {
    const t = await trace(o.png, { colors, detail })
    return addSvgVersion(p, { stack: o.stack, svg: t.svg, parents: o.parents, prompt: o.prompt, resolved: o.resolved, params: { ...o.params, vectorize: { colors, detail, redraw: false, source: src.id } } })
  }
  const W = src.w, H = src.h
  // The painted part, a little wider: the edit blends its result into the picture through a feathered mask.
  const feather = Math.max(2, Math.round(Math.max(W, H) * 0.006))
  const a = await sharp(o.mask).resize(W, H, { fit: 'fill' }).ensureAlpha().extractChannel(3).blur(feather).raw().toBuffer()
  // Only what the repaint changed becomes the patch: in the painted part, pixels the model left (about) as they were, or
  // left clear, keep the drawing's own shapes there (fish added to the water bring no new water with them).
  const [O, N] = await Promise.all([p.imagePath(src), o.png].map((f) => sharp(f).resize(W, H, { fit: 'fill' }).ensureAlpha().raw().toBuffer()))
  let changed = new Uint8Array(W * H)
  for (let i = 0; i < W * H; i++) {
    if (a[i] <= 24 || N[i * 4 + 3] < 128) continue
    const d = Math.max(Math.abs(O[i * 4] - N[i * 4]), Math.abs(O[i * 4 + 1] - N[i * 4 + 1]), Math.abs(O[i * 4 + 2] - N[i * 4 + 2]))
    if (O[i * 4 + 3] < 128 || d > CHANGED) changed[i] = 1
  }
  // Specks of model noise out, then a little wider so a changed part's outline and antialiasing come along.
  const clean = await sharp(Buffer.from(changed.map((v) => v * 255)), { raw: { width: W, height: H, channels: 1 } }).median(5).extractChannel(0).raw().toBuffer()
  changed = await grow(Uint8Array.from(clean, (v, i) => (v > 127 && a[i] > 24 ? 1 : 0)), W, H, feather)
  const inside = changed
  let x0 = W, y0 = H, x1 = -1, y1 = -1
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (inside[y * W + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) throw new Error('The repaint changed nothing in the painted part')
  const m = Math.round(Math.max(W, H) * 0.04)
  const left = Math.max(0, x0 - m), top = Math.max(0, y0 - m)
  const R = { left, top, width: Math.min(W, x1 + m + 1) - left, height: Math.min(H, y1 + m + 1) - top }

  // The part traced; and the painted outline traced too, as the patch's clip.
  const crop = await sharp(o.png).resize(W, H, { fit: 'fill' }).extract(R).png().toBuffer()
  const cut = Buffer.alloc(R.width * R.height * 4)
  for (let y = 0; y < R.height; y++)
    for (let x = 0; x < R.width; x++)
      if (inside[(y + R.top) * W + x + R.left]) cut.fill(255, (y * R.width + x) * 4, (y * R.width + x) * 4 + 4)
  const [t, outline] = await Promise.all([
    trace(crop, { colors, detail }),
    trace(await sharp(cut, { raw: { width: R.width, height: R.height, channels: 4 } }).png().toBuffer(), { colors: 2, detail: 'medium' }),
  ])

  // Colours: the drawing's own where close.
  const own = [...new Set([...svg.matchAll(/fill\s*=\s*["']#([0-9a-f]{6})["']/gi)].map((x) => parseInt(x[1], 16)))]
  const snap = (hex: string) => {
    const c = parseInt(hex, 16)
    if (!own.length) return `#${hex}`
    const n = nearest(c, own)
    const q = parseInt(n.slice(1), 16)
    const dr = ((c >> 16) & 255) - ((q >> 16) & 255), dg = ((c >> 8) & 255) - ((q >> 8) & 255), db = (c & 255) - (q & 255)
    return 2 * dr * dr + 4 * dg * dg + 3 * db * db < SNAP ? n : `#${hex}`
  }
  // The patch's own shapes that do not reach into the changed part are hidden by its clip anyway: left out.
  const tk = R.width / t.w
  const reaches = (el: string) => {
    const pts = pathPoints(el)
    return !pts || pts.some(([px, py]) => {
      const x = Math.round(R.left + px * tk), y = Math.round(R.top + py * tk)
      return x >= 0 && y >= 0 && x < W && y < H && inside[y * W + x] === 1
    })
  }
  const body = rootChildren(inner(t.svg)).filter(reaches).join('\n').replace(/fill="#([0-9a-f]{6})"/gi, (_, hex: string) => `fill="${snap(hex)}"`)
  const clip = inner(outline.svg).replace(/\sfill="[^"]*"/gi, '').trim()

  // Old root shapes wholly inside the changed part are what the repaint replaced: dropped. The rest is kept as written.
  const [vx, vy, vw, vh] = viewBoxOf(svg)
  const sx = W / vw, sy = H / vh
  const open = /<svg\b[^>]*>/i.exec(svg)!
  const kept = rootChildren(inner(svg)).filter((el) => {
    const pts = shapePoints(el)
    if (!pts) return true
    return !pts.every(([ux, uy]) => {
      const x = Math.round((ux - vx) * sx), y = Math.round((uy - vy) * sy)
      return x >= 0 && y >= 0 && x < W && y < H && inside[y * W + x] === 1
    })
  })
  const n = (svg.match(/id="patch_\d+"/g) ?? []).length + 1
  const k = (q: number) => +q.toFixed(4)
  const patch =
    `<g id="patch_${n}" transform="translate(${k(vx + R.left / sx)} ${k(vy + R.top / sy)}) scale(${k(R.width / t.w / sx)} ${k(R.height / t.h / sy)})">` +
    `<defs><clipPath id="patch_${n}_clip">${clip}</clipPath></defs><g clip-path="url(#patch_${n}_clip)">${body}</g></g>`
  const out = `${open[0]}\n${kept.join('\n')}\n${patch}\n</svg>`
  return addSvgVersion(p, {
    stack: o.stack, svg: out, parents: o.parents, prompt: o.prompt, resolved: o.resolved,
    params: { ...o.params, vectorize: { colors, detail, redraw: false, source: src.id }, repaint: { box: R, dropped: rootChildren(inner(svg)).length - kept.length } },
  })
}

/** Placeholder vector cards for a generate request with `vector` set (from runGenerate, which places them). */
export function vectorJobs(ids: string[], o: Omit<VectorGenPayload, 'stack'>) {
  return ids.map((stack) => ({ type: 'vector_generate', payload: { stack, ...o } satisfies VectorGenPayload }))
}

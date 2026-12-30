/** A vector card's document: a Leafer group of paths on an artboard (data.w × data.h), saved as Leafer JSON. Each
 *  version also keeps the SVG written from it and a PNG rendered from that SVG (so the picture matches the SVG exactly;
 *  the server treats the PNG as the version's image). */
import { Group, Path, PathConvert, UI, type IUI } from 'leafer-editor'
import { api, fileUrl } from '../../lib/api'
import { styleProps, type VectorStyle } from './nextStyle'
import { isBoolGroup, prepareGroup, resultOf } from './booleans'
import * as G from './geometry'
import { effectSVG, hasEffects, outerBox, usesBackdrop } from './effects'
import { Defs, blendOf, kindOf, svgPaint, usesBlend, type SvgPaint } from './paint'
import { SHAPE_DEFAULTS, pathString, render, type Shape, type ShapeKind } from './shapes'
import { isPlainGroup, maskOf, preparePlain, type MaskType } from './structure'
import { copiesOf, drawnOf, guideOf as guideOfRepeat, isRepeat, prepareRepeat, sourceOf } from './repeat'
import { glyphsSVG, isTextPath, prepareTextPath } from './textPath'
import { parseColor, hex6 } from './paint'
import { brushOf, brushReach } from './brushes'
import { drawnAsOutline, widthOutline, widthsOf } from './widths'
import { filledArea } from './areas'

export const isVectorPath = (ui: IUI | null | undefined): ui is Path => !!ui && ui.tag === 'Path' && !!ui.data?.vector && !ui.data?.boolResult
/** A path, a boolean group, a plain group, a repeat or text on a path: what a doc holds. */
export const isVectorItem = (ui: IUI | null | undefined): ui is Path | Group => isVectorPath(ui) || isBoolGroup(ui) || isPlainGroup(ui) || isRepeat(ui) || isTextPath(ui)
export const isDoc = (ui: IUI | null | undefined): ui is Group => !!ui && !!ui.data?.vectorDoc

/** The artboard size of a doc. */
export const docSize = (doc: Group) => ({ w: (doc.data?.w as number) || 1, h: (doc.data?.h as number) || 1 })

export function newDoc(w: number, h: number, children: IUI[] = []) {
  const g = new Group({ data: { vectorDoc: 1, w, h } })
  if (children.length) g.add(children)
  return g
}

/** A vector path as the pen and pencil make it, in the vector tools' style (nextStyle.ts). */
export function vectorPath(d: string, style: VectorStyle, extra: Record<string, unknown> = {}) {
  return new Path({ path: d, ...styleProps(style), editable: true, editInner: 'ArtexNone', data: { vector: 1 }, ...extra } as never)
}

/** A new live shape (rectangle, ellipse, polygon, star, line; an arrow is a line with an end cap) in the tool style.
 *  A line has no fill. */
export function shapePath(kind: ShapeKind | 'arrow', box: { x: number; y: number; w: number; h: number }, style: VectorStyle) {
  const k: ShapeKind = kind === 'arrow' ? 'line' : kind
  const shape: Shape = { kind: k, ...box, ...SHAPE_DEFAULTS[k] }
  const p = vectorPath('', style, {
    ...(k === 'line' ? { fill: undefined } : {}), data: { vector: 1, shape },
    ...(kind === 'arrow' ? { endArrow: 'angle' } : {}),
  })
  render(p)
  return p
}

/** Board settings of a doc's items: paths stay editable and keep Leafer's own double-click editor off (the point
 *  editor is ours); groups get theirs. */
export function prepareDoc(g: Group, top = true) {
  for (const c of g.children) {
    if (isVectorPath(c)) c.set({ editable: true, editInner: 'ArtexNone' } as never)
    else if (isBoolGroup(c)) prepareGroup(c)
    else if (isPlainGroup(c)) {
      preparePlain(c)
      prepareDoc(c, false)
    } else if (isRepeat(c)) {
      prepareRepeat(c)
      const src = sourceOf(c)
      if (src) prepareDoc({ children: [src] } as unknown as Group, false)
      const guide = guideOfRepeat(c)
      if (guide) prepareDoc({ children: [guide] } as unknown as Group, false)
    } else if (isTextPath(c)) prepareTextPath(c)
  }
  if (top) isolate(g)
}

/** A doc with blend modes is drawn on its own layer, so they blend with the doc's paths only (as in its SVG and PNG),
 *  not with the board under the card. */
export function isolate(g: Group) {
  const want = usesBlend(g) || usesBackdrop(g) ? 'normal' : undefined
  if (g.blendMode !== (want ?? 'pass-through')) g.blendMode = want as never
}

export async function loadDoc(file: string): Promise<Group> {
  const res = await fetch(fileUrl(file))
  if (!res.ok) throw new Error(`Could not load the vector document (${res.status})`)
  const g = UI.one((await res.json()) as never) as Group
  // Docs saved while closing kept the closing card's hittable: false, which left nothing in them clickable.
  g.hittable = true
  prepareDoc(g)
  return g
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const num = (v: number) => +v.toFixed(4)
const IMAGE_KINDS = ['diamond', 'image', 'pattern']

/** One path's SVG parts in its own units: the fill as drawn and the stroke with its arrowheads, and its shape for
 *  effects as Leafer draws it for them (fill and stroke in opaque black, or their own pixels for image paints). Fill and
 *  stroke go through paint.ts (gradients and patterns into `defs`). SVG has no stroke alignment: an inside stroke is
 *  drawn twice as wide and clipped to the shape, an outside one masked off it, as Leafer draws them. A fill's blend
 *  mode is mix-blend-mode on the fill alone (Leafer blends the fill paint, not the stroke). A variable width stroke is
 *  the outline Leafer draws it as (widths.ts), filled with the stroke's paint; so is a brushed one (brushes.ts).
 *  `opacity` goes on each element. */
function pathParts(c: Path, opacity: number, defs: Defs): { fill: string[]; stroke: string[]; shape: string[]; under: boolean } | null {
  const arrows = (c.startArrow && c.startArrow !== 'none') || (c.endArrow && c.endArrow !== 'none')
  // With arrowheads, the outline Leafer draws: the ends pulled back for the heads, and the stroked heads added.
  const d = c.getPathString(true, !!arrows)
  if (!d) return null
  const box = c.__layout.boxBounds
  const width = (c.strokeWidth as number) || 0
  const align = c.strokeAlign ?? 'center'
  // A variable width stroke's outline (alignment, joins, caps and dash included; no arrowheads).
  const vw = width > 0 && drawnAsOutline(c) ? (widthOutline(c)?.d ?? '') : null
  const brush = brushOf(c)
  const spread = (brush ? width / 2 : align === 'center' ? width / 2 : align === 'outside' ? width : 0) * (vw !== null ? G.widestOf(widthsOf(c) ?? []) * (brush ? brushReach(brush) : 1) : 1)
  const fill = svgPaint(c.fill, 'fill', box, 0, defs)
  const stroke = width > 0 ? svgPaint(c.stroke, 'stroke', box, spread, defs) : null
  const blend = fill && blendOf(c.fill)
  const evenOdd = c.windingRule === 'evenodd'
  const rule = evenOdd ? ' fill-rule="evenodd"' : ''
  const black: SvgPaint = { value: '#000', opacity: 1 }
  const asShape = (v: unknown, p: SvgPaint | null) => p && (IMAGE_KINDS.includes(kindOf(v)) ? p : black)

  const fillAttrs = (p: SvgPaint | null) => (p ? [`fill="${esc(p.value)}"`, ...(p.opacity < 1 ? [`fill-opacity="${num(p.opacity)}"`] : [])] : ['fill="none"'])
  const strokeAttrs = (p: SvgPaint, w: number, main: boolean) => {
    const a = [`stroke="${esc(p.value)}"`, `stroke-width="${num(w)}"`]
    if (p.opacity < 1) a.push(`stroke-opacity="${num(p.opacity)}"`)
    if (c.strokeCap && c.strokeCap !== 'none') a.push(`stroke-linecap="${c.strokeCap === 'square' ? 'square' : 'round'}"`)
    if (c.strokeJoin) a.push(`stroke-linejoin="${c.strokeJoin}"`)
    // Leafer (the canvas) cuts miters off at 10 by default, SVG at 4.
    if ((c.strokeJoin ?? 'miter') === 'miter') a.push(`stroke-miterlimit="${num((c.miterLimit as number | undefined) ?? 10)}"`)
    const dash = c.dashPattern as number[] | undefined
    if (dash?.length && main) {
      a.push(`stroke-dasharray="${dash.map(num).join(' ')}"`)
      if (c.dashOffset) a.push(`stroke-dashoffset="${num(c.dashOffset as number)}"`)
    }
    return a
  }
  const el = (pd: string, a: string[], o = opacity) => `<path d="${esc(pd)}"${rule} ${a.join(' ')}${o !== 1 ? ` opacity="${num(o)}"` : ''}/>`
  // Filled areas (areas.ts): the fill is those, not the whole outline.
  const area = filledArea(c)
  const fillEl = (a: string[], o = opacity) => (area ? (area.d ? [`<path d="${esc(area.d)}" ${a.join(' ')}${o !== 1 ? ` opacity="${num(o)}"` : ''}/>`] : []) : [el(d, a, o)])

  // The stroke (and its heads) in a paint.
  let clip = ''
  // Leafer draws an outside stroke under an opaque fill, twice as wide and unmasked (it shows through a see-through path).
  const under = align === 'outside' && !!(c as unknown as { __: { __fillAfterStroke?: boolean } }).__.__fillAfterStroke
  const strokeEls = (p: SvgPaint, o: number) => {
    if (vw !== null) return vw ? [`<path d="${esc(vw)}" ${fillAttrs(p).join(' ')}${o !== 1 ? ` opacity="${num(o)}"` : ''}/>`] : []
    const out: string[] = []
    const a = ['fill="none"', ...strokeAttrs(p, align === 'center' ? width : width * 2, true)]
    if (align === 'inside') {
      if (!clip) {
        clip = defs.id('c')
        defs.list.push(`<clipPath id="${clip}"><path d="${esc(d)}"${evenOdd ? ' clip-rule="evenodd"' : ''}/></clipPath>`)
      }
      a.push(`clip-path="url(#${clip})"`)
    } else if (align === 'outside' && !under) {
      if (!clip) {
        clip = defs.id('m')
        const r = { x: box.x - width * 2, y: box.y - width * 2, w: box.width + width * 4, h: box.height + width * 4 }
        const rect = `x="${num(r.x)}" y="${num(r.y)}" width="${num(r.w)}" height="${num(r.h)}"`
        defs.list.push(`<mask id="${clip}" maskUnits="userSpaceOnUse" ${rect}><rect ${rect} fill="#fff"/><path d="${esc(d)}"${rule} fill="#000"/></mask>`)
      }
      a.push(`mask="url(#${clip})"`)
    }
    out.push(el(d, a, o))
    // Filled heads (and every head on a dashed line) are drawn on their own, filled with the stroke paint.
    const priv = (c as unknown as { __: Record<string, { data: number[]; fill?: boolean } | undefined> }).__
    for (const head of [priv.__startArrowPath, priv.__endArrowPath]) {
      if (!head?.data) continue
      const hd = PathConvert.stringify(PathConvert.toCanvasData(head.data, true))
      if (hd) out.push(el(hd, [...fillAttrs(head.fill ? p : null), ...strokeAttrs(p, width, false)], o))
    }
    return out
  }

  const out = { fill: [] as string[], stroke: [] as string[], shape: [] as string[], under }
  const heads = !!(arrows && stroke)
  if (!blend && align === 'center' && !heads && !hasEffects(c) && vw === null && !area) {
    out.fill.push(el(d, [...fillAttrs(fill), ...(stroke ? strokeAttrs(stroke, width, true) : [])]))
    return out
  }
  if (fill) out.fill.push(...fillEl([...fillAttrs(fill), ...(blend ? [`style="mix-blend-mode:${blend}"`] : [])]))
  if (stroke) out.stroke.push(...strokeEls(stroke, opacity))
  if (hasEffects(c)) {
    const f = asShape(c.fill, fill)
    if (f) out.shape.push(...fillEl(fillAttrs(f), 1))
    const s = asShape(c.stroke, stroke)
    if (s) out.shape.push(...strokeEls(s, 1))
  }
  return out
}

const placed = (m: G.Matrix, els: string[]) => (G.isIdentity(m) ? els : [`<g transform="matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(num).join(' ')})">`, ...els.map((s) => `  ${s}`), '</g>'])

/** One path in the doc (matrix `m`, opacity `opacity`), with its effects (effects.ts). Leafer draws a see-through path
 *  with a fill and a stroke (or effects) as one layer, so the opacity goes on the whole; otherwise on its one part. */
function pathSVG(c: Path, m: G.Matrix, opacity: number, defs: Defs, below: string[]): string[] {
  if (!hasEffects(c)) {
    const layer = opacity < 1 && !!c.fill && !!(c as unknown as { __: { __useStroke?: boolean } }).__.__useStroke
    const p = pathParts(c, layer ? 1 : opacity, defs)
    if (!p) return []
    const els = placed(m, p.under ? [...p.stroke, ...p.fill] : [...p.fill, ...p.stroke])
    return layer ? [`<g opacity="${num(opacity)}">`, ...els.map((s) => `  ${s}`), '</g>'] : els
  }
  const p = pathParts(c, 1, defs)
  if (!p) return []
  return effectSVG({ ui: c, m, opacity, fill: p.fill, shape: p.shape, stroke: p.stroke, strokeFirst: p.under, render: outerBox(c.__layout.renderBounds, m), below }, defs)
}

interface Ctx {
  defs: Defs
  /** Ids of the paths drawn so far, for background blur; null when nothing has one. */
  below: string[] | null
  /** The artboard, grown by what sticks out (mask regions). */
  area: G.Rect
}

const indent = (els: string[]) => els.map((s) => `  ${s}`)

/** One item placed in the doc by `m` (its parent's matrix): a path, a boolean group's result, or a group's items. */
function itemSVG(c: IUI, m: G.Matrix, ctx: Ctx): string[] {
  const mc = G.multiply(m, c.localTransform)
  const op = c.opacity ?? 1
  const repeat = isRepeat(c) ? c : null
  const text = isTextPath(c) ? c : null
  if (isPlainGroup(c) || repeat || text) {
    // A repeat: its source and copies; text on a path: its glyphs.
    const copies = repeat && copiesOf(repeat)
    const els = text
      ? glyphsSVG(text, mc, esc, num, textFill)
      : repeat
        ? drawnOf(repeat).flatMap((k) => itemSVG(k, k.parent === copies && copies ? G.multiply(mc, copies.localTransform) : mc, ctx))
        : itemsSVG((c as Group).children, mc, ctx)
    // Leafer draws a see-through or blended group as one layer.
    const blend = c.blendMode && c.blendMode !== 'pass-through' && c.blendMode !== 'normal' ? c.blendMode : null
    if (!els.length || (op >= 1 && !blend)) return els
    return [`<g${op < 1 ? ` opacity="${num(op)}"` : ''}${blend ? ` style="mix-blend-mode:${blend}"` : ''}>`, ...indent(els), '</g>']
  }
  let els: string[] = []
  const below = ctx.below ? [...ctx.below] : []
  if (isVectorPath(c)) els = pathSVG(c, mc, op, ctx.defs, below)
  else if (isBoolGroup(c)) {
    const r = resultOf(c)
    if (r) els = pathSVG(r, G.multiply(mc, r.localTransform), op * (r.opacity ?? 1), ctx.defs, below)
  }
  if (!els.length || !ctx.below) return els
  const id = ctx.defs.id('i')
  ctx.below.push(id)
  return [`<g id="${id}">`, ...indent(els), '</g>']
}

/** A mask's outline for a clip path: its paths (a boolean group's result, a group's paths) placed in the doc. */
function clipPaths(c: IUI, m: G.Matrix): string[] {
  const mc = G.multiply(m, c.localTransform)
  const one = (p: Path, pm: G.Matrix) => {
    const d = pathString(p)
    if (!d) return []
    const t = G.isIdentity(pm) ? '' : ` transform="matrix(${[pm.a, pm.b, pm.c, pm.d, pm.e, pm.f].map(num).join(' ')})"`
    return [`<path d="${esc(d)}"${p.windingRule === 'evenodd' ? ' clip-rule="evenodd"' : ''}${t}/>`]
  }
  if (isVectorPath(c)) return one(c, mc)
  if (isBoolGroup(c)) {
    const r = resultOf(c)
    return r ? one(r, G.multiply(mc, r.localTransform)) : []
  }
  if (isPlainGroup(c)) return c.children.filter((k) => k.visible !== false).flatMap((k) => clipPaths(k, mc))
  if (isRepeat(c)) {
    const copies = copiesOf(c)
    return drawnOf(c).flatMap((k) => clipPaths(k, k.parent === copies && copies ? G.multiply(mc, copies.localTransform) : mc))
  }
  return []
}

/** A text colour as SVG fill attributes. */
function textFill(color: string): string {
  const c = parseColor(color)
  return c ? `fill="${hex6(c)}"${c.a < 1 ? ` fill-opacity="${num(c.a)}"` : ''}` : `fill="${esc(color)}"`
}

/** The attribute that masks the items above a mask (Leafer's: by outline, alpha, or brightness as it computes it). */
function maskAttr(c: IUI, m: G.Matrix, type: MaskType, ctx: Ctx): string {
  const { defs } = ctx
  const r = ctx.area
  const rect = `x="${num(r.x)}" y="${num(r.y)}" width="${num(r.width)}" height="${num(r.height)}"`
  if (type === 'path') {
    const id = defs.id('k')
    defs.list.push(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse">${clipPaths(c, m).join('')}</clipPath>`)
    const op = c.opacity ?? 1
    return `clip-path="url(#${id})"${op < 1 ? ` opacity="${num(op)}"` : ''}`
  }
  let els = itemSVG(c, m, { ...ctx, below: null })
  if (type === 'grayscale') {
    const f = defs.id('f')
    defs.list.push(
      `<filter id="${f}" filterUnits="userSpaceOnUse" ${rect} color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.299 0.587 0.114 0 0" result="l"/><feComposite in="l" in2="SourceAlpha" operator="arithmetic" k1="1"/></filter>`,
    )
    els = [`<g filter="url(#${f})">`, ...indent(els), '</g>']
  }
  const id = defs.id('k')
  defs.list.push(`<mask id="${id}" mask-type="alpha" maskUnits="userSpaceOnUse" ${rect}>${els.join('')}</mask>`)
  return `mask="url(#${id})"`
}

/** A group's items in order (bottom first). A mask hides the items above it, up to the next mask; a hidden mask hides
 *  them all, as in Leafer. */
function itemsSVG(kids: IUI[], m: G.Matrix, ctx: Ctx): string[] {
  const out: string[] = []
  let mask: string | null = null
  let seg: string[] = []
  const flush = () => {
    if (mask === 'hide') seg = []
    if (mask && seg.length) out.push(`<g ${mask}>`, ...indent(seg), '</g>')
    else out.push(...seg)
    seg = []
  }
  for (const c of kids) {
    const t = maskOf(c)
    if (t) {
      flush()
      mask = c.visible === false ? 'hide' : maskAttr(c, m, t, ctx)
      continue
    }
    if (c.visible === false) continue
    seg.push(...itemSVG(c, m, ctx))
  }
  flush()
  return out
}

/** The doc as SVG, artboard size, items in order (a boolean group is its result, a group its items). Every path is
 *  placed in doc units (effects work there). When something has a background blur, each path gets an id so it can be
 *  drawn again under it. */
export function toSVG(doc: Group): string {
  const { w, h } = docSize(doc)
  const defs = new Defs()
  const r = doc.__layout.renderBounds
  const x0 = Math.min(0, r.x)
  const y0 = Math.min(0, r.y)
  const area = { x: x0 - 10, y: y0 - 10, width: Math.max(w, r.x + r.width) - x0 + 20, height: Math.max(h, r.y + r.height) - y0 + 20 }
  const parts = indent(itemsSVG(doc.children, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, { defs, below: usesBackdrop(doc) ? [] : null, area }))
  const head = defs.list.length ? `  <defs>\n${defs.list.map((s) => `    ${s}`).join('\n')}\n  </defs>\n` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="0 0 ${num(w)} ${num(h)}">\n${head}${parts.join('\n')}\n</svg>\n`
}

/** The SVG drawn on a canvas `scale` times its size (transparent background). */
export async function rasterize(svg: string, w: number, h: number, scale: number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * scale))
    c.height = Math.max(1, Math.round(h * scale))
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    return c
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The SVG drawn to a PNG (transparent background), up to 2048 px on the long side and at least 2x small artboards. */
export async function renderPNG(svg: string, w: number, h: number): Promise<string> {
  const scale = Math.max(0.05, Math.min(2, 2048 / Math.max(w, h)))
  return (await rasterize(svg, w, h, scale)).toDataURL('image/png')
}

/** Save the doc as a new version of a card, or as a new card (`at`: page position and card size). */
export async function saveDoc(doc: Group, target: { stack: string } | { x: number; y: number; w: number; h: number; label?: string }) {
  const { w, h } = docSize(doc)
  const svg = toSVG(doc)
  const png = await renderPNG(svg, w, h)
  const json = doc.toJSON()
  // A closing card's doc is made unclickable while it saves; that isn't part of the document.
  delete json.hittable
  return api.saveVector({ ...target, svg, png, doc: json })
}

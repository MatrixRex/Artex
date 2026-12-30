/** Painting one layer at a time on the GPU. The layer being painted is uploaded from its board copy when painting on it
 *  starts (or after something else changed the copy), and every stroke's rectangle is put back into the copy as it
 *  goes. A stroke keeps the layer as it was when it began (the start) and a stroke buffer (see gl.ts). */
import { fileUrl } from '../../lib/api'
import { clampRect, getEngine, unionRect, type Dab, type DabKind, type Engine, type Rect, type Target } from './gl'
import type { CardPaint, Layer } from './layers'
import type { Brush } from './brush'
import { grainTexture, shapeTexture } from './brushTextures'

interface Session {
  cp: CardPaint
  layer: Layer
  gl: Target
  start: Target
  stroke: Target
  ceil: Target
  /** The picture and the visible layers under this one (clone, healing, smudge). */
  below: Target | null
  /** `below` with this layer over it, mipmapped (the clone and healing source). */
  sample: Target | null
  /** The card's selection, and which change of it was uploaded. */
  sel: Target | null
  selRev: number
}

/** Undo keeps the 256² tiles a change touched (premultiplied pixels, rows from the top). */
export const TILE = 256

export interface Tile {
  x: number
  y: number
  w: number
  h: number
  data: Uint8Array
}

/** The tiles a change touched, as they were and as they are now. */
export interface TileChange {
  before: Tile[]
  after: Tile[]
  rect: Rect
}

export interface StrokeStyle {
  kind: DabKind
  erase: boolean
  color: [number, number, number]
  /** Its shape and grain. */
  brush: Pick<Brush, 'shape' | 'shapeInvert' | 'grain' | 'grainInvert' | 'grainBrightness' | 'grainContrast'>
  /** Build the picture-and-layers source even for a colour stroke (fill reads it). */
  sources?: boolean
}

const pictures = new Map<string, Promise<ImageBitmap>>()

/** The picture at full size (decoded once per image while painting on it). */
function pictureOf(file: string) {
  let p = pictures.get(file)
  if (!p) {
    p = fetch(fileUrl(file))
      .then((r) => r.blob())
      .then((b) => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
    pictures.set(file, p)
    p.catch(() => pictures.delete(file))
    // Only the last few pictures stay decoded.
    if (pictures.size > 3) {
      const [first] = pictures.keys()
      void pictures.get(first)?.then((b) => b.close())
      pictures.delete(first)
    }
  }
  return p
}

export class Painter {
  private s: Session | null = null
  private engine: Engine | null = null
  /** The stroke being painted. */
  private stroke: { style: StrokeStyle; tip: WebGLTexture | null; grain: WebGLTexture | null; dirty: Rect | null; tiles: Set<string>; sel: Target | null } | null = null

  get gl() {
    return (this.engine ??= getEngine())
  }

  /** The GPU copy of a layer is stale (reloaded, removed, put back by undo outside a stroke): drop it. */
  invalidate(cp: CardPaint, layer?: Layer) {
    if (this.s && this.s.cp === cp && (!layer || this.s.layer === layer)) this.close()
  }

  close() {
    const s = this.s
    if (!s) return
    for (const t of [s.gl, s.start, s.stroke, s.ceil, s.below, s.sample, s.sel]) this.gl.drop(t)
    this.s = null
  }

  /** The session for painting on this layer (the layer must be loaded). */
  open(cp: CardPaint, layer: Layer): Session {
    if (this.s && this.s.cp === cp && this.s.layer === layer) return this.s
    this.close()
    const e = this.gl
    if (cp.w > e.maxSize || cp.h > e.maxSize) throw new Error(`This picture is too large to paint on here (${cp.w}×${cp.h}, the limit is ${e.maxSize})`)
    const gl = e.target(cp.w, cp.h)
    e.upload(gl, layer.el.canvas!.view as HTMLCanvasElement)
    this.s = { cp, layer, gl, start: e.target(cp.w, cp.h), stroke: e.target(cp.w, cp.h), ceil: e.target(cp.w, cp.h), below: null, sample: null, sel: null, selRev: -1 }
    return this.s
  }

  /** Build the picture-and-layers-below source for clone, healing and smudge. */
  private async buildSources(s: Session) {
    const e = this.gl
    const img = s.cp.card.stack.image
    if (!img) return
    // The uncropped picture (the layers are at its size).
    const pic = await pictureOf(img.crop?.file ?? img.file)
    const c = document.createElement('canvas')
    c.width = s.cp.w
    c.height = s.cp.h
    const ctx = c.getContext('2d')!
    ctx.drawImage(pic, 0, 0, c.width, c.height)
    for (const l of s.cp.layers) {
      if (l === s.layer) break
      if (!l.visible || l.opacity <= 0) continue
      ctx.globalAlpha = l.opacity
      ctx.globalCompositeOperation = l.blend === 'normal' ? 'source-over' : l.blend
      ctx.drawImage(l.el.canvas!.view as HTMLCanvasElement, 0, 0)
    }
    if (!s.below) s.below = e.target(s.cp.w, s.cp.h)
    e.upload(s.below, c)
    if (!s.sample) s.sample = e.target(s.cp.w, s.cp.h, Math.floor(Math.log2(Math.max(s.cp.w, s.cp.h))) + 1)
  }

  /** Start a stroke on a layer (after its pixels have loaded). */
  async begin(cp: CardPaint, layer: Layer, style: StrokeStyle) {
    const s = this.open(cp, layer)
    const e = this.gl
    const sources = style.kind !== 'color' || !!style.sources
    if (sources) {
      await this.buildSources(s)
      if (this.s !== s) throw new Error('The layer changed')
    }
    e.copyInto(s.start, s.gl)
    e.clear(s.stroke)
    e.clear(s.ceil)
    // The selection limits every dab while there is one.
    const sel = cp.selection
    if (sel && !sel.empty && s.selRev !== sel.rev) {
      s.sel ??= e.target(cp.w, cp.h)
      e.upload(s.sel, sel.mask)
      s.selRev = sel.rev
    }
    if (s.sample && s.below && sources) {
      e.copyInto(s.sample, s.below)
      e.drawOver(s.sample, s.start)
      e.mipmap(s.sample)
    }
    const [tip, grain] = await Promise.all([shapeTexture(e, style.brush), grainTexture(e, style.brush)])
    if (this.s !== s) throw new Error('The layer changed')
    this.stroke = { style, tip, grain, dirty: null, tiles: new Set(), sel: sel && !sel.empty ? s.sel : null }
  }

  get painting() {
    return !!this.stroke
  }

  /** Paint dabs and show them. */
  dabs(list: Dab[]) {
    const s = this.s
    const st = this.stroke
    if (!s || !st || !list.length) return
    const e = this.gl
    const o = { color: st.style.color, sample: s.sample, below: s.below, layer: s.start, tip: st.tip, grain: st.grain, selection: st.sel }
    // Smudge picks up what the layer is now, so each dab is composed before the next one samples it.
    if (st.style.kind === 'smudge') {
      for (const d of list) {
        const rect = clampRect(e.stamp(s.stroke, s.ceil, d, 'smudge', { ...o, layer: s.gl }), s.cp.w, s.cp.h)
        if (rect) this.show(rect)
      }
      return
    }
    let r: Rect | null = null
    for (const d of list) r = unionRect(r, e.stamp(s.stroke, s.ceil, d, st.style.kind, o))
    const rect = r && clampRect(r, s.cp.w, s.cp.h)
    if (rect) this.show(rect)
  }

  /** Paint the whole stroke again from these dabs (the end taper, once the stroke's length is known). Not for smudge,
   *  which reads what earlier dabs left. */
  replay(list: Dab[]) {
    const s = this.s
    const st = this.stroke
    if (!s || !st || st.style.kind === 'smudge') return
    const e = this.gl
    e.clear(s.stroke)
    e.clear(s.ceil)
    const o = { color: st.style.color, sample: s.sample, below: s.below, layer: s.start, tip: st.tip, grain: st.grain, selection: st.sel }
    let r: Rect | null = st.dirty
    for (const d of list) r = unionRect(r, e.stamp(s.stroke, s.ceil, d, st.style.kind, o))
    const rect = r && clampRect(r, s.cp.w, s.cp.h)
    if (rect) this.show(rect)
  }

  /** Compose a rectangle of the stroke into the layer, show it, and note its tiles. */
  private show(rect: Rect) {
    const s = this.s!
    const st = this.stroke!
    const e = this.gl
    e.composeStroke(s.gl, s.start, s.stroke, s.ceil, rect, st.style.erase)
    e.present(s.gl, rect, s.cp.ctx(s.layer))
    s.layer.el.paint()
    st.dirty = unionRect(st.dirty, rect)
    for (let ty = Math.floor(rect.y / TILE); ty * TILE < rect.y + rect.h; ty++)
      for (let tx = Math.floor(rect.x / TILE); tx * TILE < rect.x + rect.w; tx++) st.tiles.add(`${tx},${ty}`)
  }

  /** The picture with the layers up to this one, as the stroke began (premultiplied; for fill). */
  readSample(): Uint8Array | null {
    const s = this.s
    if (!s?.sample) return null
    return this.gl.read(s.sample, { x: 0, y: 0, w: s.cp.w, h: s.cp.h })
  }

  /** Paint premultiplied pixels (already at their opacity) over a rectangle of the layer, like one dab (fill). */
  region(r: Rect, rgba: Uint8Array) {
    const s = this.s
    if (!s || !this.stroke) return
    const e = this.gl
    e.write(s.stroke, r, rgba)
    const full = new Uint8Array(r.w * r.h * 4).fill(255)
    e.write(s.ceil, r, full)
    this.show(r)
  }

  /** End the stroke: the tiles it touched, before and after (null: it changed nothing). */
  end(): TileChange | null {
    const st = this.stroke
    const s = this.s
    this.stroke = null
    if (!st?.dirty || !s) return null
    const rects = [...st.tiles].map((k) => {
      const [tx, ty] = k.split(',').map(Number)
      return clampRect({ x: tx * TILE, y: ty * TILE, w: TILE, h: TILE }, s.cp.w, s.cp.h)!
    })
    const e = this.gl
    return { rect: st.dirty, before: rects.map((r) => ({ ...r, data: e.read(s.start, r) })), after: rects.map((r) => ({ ...r, data: e.read(s.gl, r) })) }
  }

  /** Put tiles back into a layer (undo and redo) and show them. */
  restore(cp: CardPaint, layer: Layer, tiles: Tile[]) {
    const s = this.open(cp, layer)
    const e = this.gl
    let r: Rect | null = null
    for (const t of tiles) {
      e.write(s.gl, t, t.data)
      r = unionRect(r, t)
    }
    if (!r) return
    e.present(s.gl, r, cp.ctx(layer))
    layer.el.paint()
  }
}

/** One card on the Leafer board. The card element draws the shared parts (frame, block far out, busy dim, error strip)
 *  and its kind's content (kinds/, KindView.draw; default the poster in tiers by screen size, see pictures.ts), and
 *  holds the drawing layer of the version it shows: a box over the picture that
 *  clips the marks group (marks.ts). The name, status badges and version stepper sit in a fixed-size row above the
 *  card, and live controls (Stop, the note's text) over it: React overlays (overlay.tsx), only for cards big enough on
 *  screen to use them. */
import { Box, Group, registerUI, type ILeaferCanvas, type IRenderOptions } from 'leafer-editor'
import { caps, hasPoster, kindSpec, parseBox, type BoardStack } from '../lib/types'
import { kindView, type DrawInfo } from '../kinds'
import { blockColor, cached, failed, miniOf, picture, tierFor, type Tier } from './pictures'
import { withImageEffects } from '../lib/imageProcess'
import { AI, CANVAS, FONT } from '../lib/palette'

/** Stored card heights (the server's layout, every saved board) include a 30-unit label strip under the picture. The
 *  board no longer draws it: a card element is the picture only (its name is a fixed-size label above it), and the
 *  strip is added back when its size is saved. Kinds without it (KindSpec.strip: notes) have none. */
export const STRIP = 30
/** A card element's height for a stored card. */
export const cardH = (s: Pick<BoardStack, 'kind' | 'h'>) => (kindSpec(s.kind).strip ? Math.max(1, s.h - STRIP) : s.h)
/** The stored height for a card element's height. */
export const storedH = (kind: BoardStack['kind'], h: number) => (kindSpec(kind).strip ? h + STRIP : h)
/** Cards at least this wide on screen (CSS px) get the React overlay: version stepper, Busy with Stop, note text. */
export const OVERLAY_MIN = 150

/** Files for each tier of an image: [mini, thumb, full]. */
function files(thumb: string, file: string): Record<Exclude<Tier, 'block'>, string> {
  return { mini: miniOf(thumb), thumb, full: file }
}

/** The thumbnail of a source image known only by its file (images/<id>.<ext> → thumbs/<id>.webp). */
const thumbOfFile = (file: string) => file.replace(/^images\/([^/.]+)\.[a-z]+$/i, 'thumbs/$1.webp')

const ORDER: Exclude<Tier, 'block'>[] = ['mini', 'thumb', 'full']

/** The wanted tier, or the next one up while it cannot be had (an older server without minis, a missing thumbnail). */
function up(f: Record<Exclude<Tier, 'block'>, string>, want: Exclude<Tier, 'block'>) {
  let i = ORDER.indexOf(want)
  while (i < ORDER.length - 1 && failed(f[ORDER[i]])) i++
  return ORDER[i]
}

/** Picture URLs a card needs at `tier` (used for viewport pruning and delete/version eviction). */
export function cardPictureUrls(s: Pick<BoardStack, 'image' | 'box'>, tier: Tier): string[] {
  if (tier === 'block') return []
  if (s.image) {
    const f = files(s.image.thumb, s.image.file)
    if (tier === 'mini') return [f[up(f, 'mini')]]
    if (tier === 'thumb') return [f.mini, f[up(f, 'thumb')]]
    return [f.mini, f.thumb, f.full]
  }
  const a = s.box
  if (!a?.file || !parseBox(a.rect)) return []
  const f = files(thumbOfFile(a.file), a.file)
  return tier === 'mini' ? [f[up(f, 'thumb')]] : [f.thumb, f.full]
}

export class CardElement extends Box {
  override get __tag() {
    return 'ArtexCard'
  }

  /** The board's card this element shows. Set it, then call refresh(). */
  stack!: BoardStack
  /** The picture area: clips the marks drawn on the card. */
  clip!: Box
  /** The drawing layer: marks in the coordinates of a card `layer.w` wide (scaled to the card's width). */
  marks!: Group
  /** The paint layers of the version shown (paint/layers.ts): a group under the marks, placed over the picture. */
  paintGroup: Group | null = null
  /** A vector card open for editing: the live document is drawn (a child of `clip`), not the picture. */
  docOpen = false
  /** Playing (live.ts, within the live-draw budget): since when and the frame's time (ms); null shows the poster. */
  live: { since: number; now: number } | null = null
  /** Which version the marks belong to, the stamp of the copy loaded or saved, and the width they were drawn at. */
  layer = { image: '', stamp: 0, w: 0 }

  static make(s: BoardStack, x: number, y: number) {
    const c = new CardElement({ x, y, width: s.w, height: cardH(s), editable: true, hitFill: 'all', overflow: 'show' })
    c.stack = s
    c.editConfig = { lockRatio: !!caps(s.kind).lockRatio }
    // Double-click is ours (the crop editor), not Leafer's "enter the group".
    c.editInner = 'ArtexNone'
    c.clip = new Box({ overflow: 'hide', hitSelf: false })
    c.marks = new Group({ name: 'marks' })
    c.clip.add(c.marks)
    c.add(c.clip)
    c.layout()
    return c
  }

  /** Size the picture area and scale the marks to the card's current size. */
  layout() {
    const w = this.width ?? 0
    const ih = Math.max(1, this.height ?? 0)
    this.clip.set({ width: w, height: ih })
    const k = this.layer.w ? w / this.layer.w : 1
    this.marks.set({ scaleX: k, scaleY: k })
    const img = this.stack.image
    if (this.paintGroup && img) {
      // Contained and centred, as the picture is drawn; inside it, one unit is one image pixel.
      const s = Math.min(w / img.w, ih / img.h)
      this.paintGroup.set({ x: (w - img.w * s) / 2, y: (ih - img.h * s) / 2, scaleX: s, scaleY: s })
    }
  }

  /** Cards take marks only on an image. */
  get takesMarks() {
    return !!this.stack.image
  }

  /** A title fitted to the width (slot 'l'), cached until the title or width changes. */
  private fitted = { key: '', text: '' }

  refresh() {
    this.forceRender()
  }

  // The whole card is drawn here: Leafer has already set the canvas to this element's world transform.
  override __draw(canvas: ILeaferCanvas, _options: IRenderOptions) {
    const s = this.stack
    if (!s) return
    const ctx = canvas.context as unknown as CanvasRenderingContext2D
    const w = this.__.width ?? 0
    const h = this.__.height ?? 0
    const cssW = w * Math.abs(this.__nowWorld?.scaleX ?? 1)
    const screenW = cssW * canvas.pixelRatio
    const tier = tierFor(Math.max(w, h) * Math.abs(this.__nowWorld?.scaleX ?? 1) * canvas.pixelRatio)
    const overlaid = cssW >= OVERLAY_MIN
    const view = kindView(s.kind)

    // Far out: one rect in the picture's colour.
    if (tier === 'block') {
      ctx.fillStyle = view.look.block?.(s) ?? ((s.image && blockColor(s.image.id)) || CANVAS.block)
      ctx.fillRect(0, 0, w, h)
      if (s.busy) {
        ctx.fillStyle = AI
        ctx.fillRect(0, 0, w, Math.max(2, h * 0.08))
      }
      return
    }

    const r = Math.min(8, w / 12)
    if (view.look.fill) {
      ctx.beginPath()
      ctx.roundRect(0, 0, w, h, r)
      ctx.fillStyle = view.look.fill
      ctx.fill()
    }
    ctx.beginPath()
    ctx.roundRect(0, 0, w, h, r)
    ctx.lineWidth = 1 / Math.max(0.0001, Math.abs(this.__nowWorld?.scaleX ?? 1))
    ctx.strokeStyle = view.look.stroke
    ctx.stroke()

    const d: DrawInfo = { w, h, r, tier, cssW, overlaid }
    // A kind without a poster draws all of itself (a note: its title and text).
    if (!hasPoster(s.kind)) return view.draw?.(this, ctx, d)

    // The content (the poster), clipped to the card.
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(0, 0, w, h, r)
    ctx.clip()
    if (view.draw) view.draw(this, ctx, d)
    else this.drawPoster(ctx, tier, w, h)
    if (s.busy && !overlaid) {
      ctx.fillStyle = CANVAS.scrim
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = AI
      ctx.fillRect(0, 0, w, 3 / Math.abs(this.__nowWorld?.scaleX ?? 1))
    }
    if (s.error && !s.busy && screenW > 160) {
      ctx.fillStyle = CANVAS.dangerStrip
      ctx.fillRect(4, h - 22, w - 8, 18)
      ctx.fillStyle = CANVAS.dangerFg
      ctx.font = `10px ${FONT}`
      ctx.fillText(this.fit(ctx, s.error, w - 16, 'e'), 8, h - 9)
    }
    ctx.restore()
  }

  /** The version's poster (or a box not drawn yet, cropped out of its source), contained and centred. */
  drawPoster(ctx: CanvasRenderingContext2D, tier: Exclude<Tier, 'block'> | Tier, w: number, ih: number) {
    const s = this.stack
    const ready = () => this.forceRender()
    const wanted = tier === 'block' ? 'mini' : tier
    if (s.image) {
      const f = files(s.image.thumb, s.image.file)
      const want = up(f, wanted)
      const bmp = picture(f[want], want, s.image.id, ready) ?? this.fallback(f, want)
      if (!bmp) return this.placeholder(ctx, w, ih)
      // Contain, centred.
      const k = Math.min(w / s.image.w, ih / s.image.h)
      const dw = s.image.w * k
      const dh = s.image.h * k
      withImageEffects(ctx, s.effects, () => ctx.drawImage(bmp, (w - dw) / 2, (ih - dh) / 2, dw, dh))
      return
    }
    // A box with no picture yet: the box cropped out of the source.
    const a = s.box
    const box = a && parseBox(a.rect)
    if (!a?.file || !box) return this.placeholder(ctx, w, ih)
    const thumb = thumbOfFile(a.file)
    const f = files(thumb, a.file)
    // The crop is a small part of the source: one tier up keeps it sharp.
    const sharp = up(f, wanted === 'mini' ? 'thumb' : 'full')
    const bmp = picture(f[sharp], sharp, `src:${a.file}`, ready) ?? this.fallback(f, sharp)
    if (!bmp) return this.placeholder(ctx, w, ih)
    const sx = box[0] * bmp.width
    const sy = box[1] * bmp.height
    const sw = (box[2] - box[0]) * bmp.width
    const sh = (box[3] - box[1]) * bmp.height
    const k = Math.min(w / Math.max(1, sw), ih / Math.max(1, sh))
    withImageEffects(ctx, s.effects, () => ctx.drawImage(bmp, sx, sy, sw, sh, (w - sw * k) / 2, (ih - sh * k) / 2, sw * k, sh * k))
  }

  /** While the wanted tier loads: any tier already decoded, nearest first. */
  private fallback(f: Record<Exclude<Tier, 'block'>, string>, want: Exclude<Tier, 'block'>) {
    const i = ORDER.indexOf(want)
    for (const t of [...ORDER.slice(0, i).reverse(), ...ORDER.slice(i + 1)]) {
      const b = cached(f[t])
      if (b) return b
    }
    return null
  }

  private placeholder(ctx: CanvasRenderingContext2D, w: number, ih: number) {
    ctx.fillStyle = CANVAS.cardRaised
    ctx.fillRect(0, 0, w, ih)
  }

  /** Text cut to fit `max` with an ellipsis. */
  fit(ctx: CanvasRenderingContext2D, text: string, max: number, slot: string) {
    const key = `${slot}|${max | 0}|${ctx.font}|${text}`
    if (this.fitted.key === key) return this.fitted.text
    let t = text
    if (ctx.measureText(t).width > max) {
      let lo = 0
      let hi = t.length
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (ctx.measureText(t.slice(0, mid) + '…').width <= max) lo = mid
        else hi = mid - 1
      }
      t = t.slice(0, lo) + '…'
    }
    if (slot === 'l') this.fitted = { key, text: t }
    return t
  }
}

registerUI()(CardElement)

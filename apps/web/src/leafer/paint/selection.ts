/** A card's selection mask (docs/leafer-migration.md, phase 3, step 4): an alpha mask at the picture's size that
 *  limits every brush, the eraser and fill while it is there. Made with the lasso (a drag; Shift adds, Alt takes away)
 *  or painted with the brush as a mask (Alt rubs out). The board shows what is outside it tinted, quick-mask style. It
 *  lives in this window only. */
import { Canvas, Line } from 'leafer-editor'
import type { Dab, Rect } from './gl'
import { CANVAS, SEL } from '../../lib/palette'

export type SelectMode = 'replace' | 'add' | 'subtract'

const TINT = CANVAS.maskTint

export class Selection {
  /** Alpha = selected. */
  readonly mask = document.createElement('canvas')
  /** The tint over what is not selected. */
  readonly el: Canvas
  /** The lasso being drawn. */
  readonly outline: Line
  /** Bumped by every change (the painter uploads it again). */
  rev = 0
  empty = true

  constructor(
    readonly w: number,
    readonly h: number,
    /** The part the card shows (its crop): Select all and Invert work on it. */
    private view: () => Rect,
  ) {
    this.mask.width = w
    this.mask.height = h
    this.el = new Canvas({ width: w, height: h, pixelRatio: 1, hittable: false, visible: false })
    this.outline = new Line({ points: [], stroke: SEL, strokeWidth: 2, dashPattern: [6, 4], hittable: false, visible: false })
  }

  private get ctx() {
    return this.mask.getContext('2d', { willReadFrequently: false })!
  }

  /** The mask changed: update the tint and whether anything is selected. */
  changed() {
    this.rev++
    const d = this.ctx.getImageData(0, 0, this.w, this.h).data
    let any = false
    for (let i = 3; i < d.length; i += 64) if (d[i]) {
      any = true
      break
    }
    this.empty = !any
    const ctx = this.el.context as unknown as CanvasRenderingContext2D
    ctx.save()
    ctx.globalCompositeOperation = 'copy'
    ctx.fillStyle = TINT
    ctx.fillRect(0, 0, this.w, this.h)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.drawImage(this.mask, 0, 0)
    ctx.restore()
    this.el.visible = !this.empty
    this.el.paint()
  }

  /** Show the lasso as it is drawn (image pixels); `lineWidth` keeps it thin on screen. */
  preview(points: { x: number; y: number }[] | null, lineWidth = 2) {
    this.outline.set({ points: points ? points.flatMap((p) => [p.x, p.y]) : [], visible: !!points?.length, strokeWidth: lineWidth, dashPattern: [lineWidth * 3, lineWidth * 2] })
  }

  lasso(points: { x: number; y: number }[], mode: SelectMode) {
    const ctx = this.ctx
    if (mode === 'replace') ctx.clearRect(0, 0, this.w, this.h)
    if (points.length >= 3) {
      ctx.save()
      ctx.globalCompositeOperation = mode === 'subtract' ? 'destination-out' : 'source-over'
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.moveTo(points[0].x, points[0].y)
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y)
      ctx.closePath()
      ctx.fill()
      ctx.restore()
    }
    this.changed()
  }

  /** Brush dabs into the mask (or out of it), with the tint redrawn over them as they go. */
  paint(dabs: Dab[], subtract: boolean) {
    if (!dabs.length) return
    const ctx = this.ctx
    ctx.save()
    ctx.globalCompositeOperation = subtract ? 'destination-out' : 'source-over'
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const d of dabs) {
      x0 = Math.min(x0, d.x - d.radius)
      y0 = Math.min(y0, d.y - d.radius)
      x1 = Math.max(x1, d.x + d.radius)
      y1 = Math.max(y1, d.y + d.radius)
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.radius)
      const a = d.ceiling * d.flow
      g.addColorStop(0, `rgba(255,255,255,${a})`)
      g.addColorStop(Math.min(0.99, d.hardness * 0.98), `rgba(255,255,255,${a})`)
      g.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(d.x, d.y, d.radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
    // Only the part the dabs touched; changed() at the end of the stroke does the whole tint and `empty`.
    const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0))
    const w = Math.min(this.w, Math.ceil(x1)) - x, h = Math.min(this.h, Math.ceil(y1)) - y
    if (w <= 0 || h <= 0) return
    const tint = this.el.context as unknown as CanvasRenderingContext2D
    tint.save()
    tint.globalCompositeOperation = 'copy'
    tint.fillStyle = TINT
    tint.beginPath()
    tint.rect(x, y, w, h)
    tint.clip()
    tint.fillRect(x, y, w, h)
    tint.globalCompositeOperation = 'destination-out'
    tint.drawImage(this.mask, x, y, w, h, x, y, w, h)
    tint.restore()
    this.el.visible = true
    this.el.paint()
  }

  clear() {
    this.ctx.clearRect(0, 0, this.w, this.h)
    this.changed()
  }

  all() {
    const ctx = this.ctx
    const v = this.view()
    ctx.fillStyle = '#fff'
    ctx.fillRect(v.x, v.y, v.w, v.h)
    this.changed()
  }

  invert() {
    const ctx = this.ctx
    ctx.save()
    ctx.globalCompositeOperation = 'xor'
    ctx.fillStyle = '#fff'
    const v = this.view()
    ctx.fillRect(v.x, v.y, v.w, v.h)
    ctx.restore()
    this.changed()
  }

  dispose() {
    this.el.destroy()
    this.outline.destroy()
  }
}

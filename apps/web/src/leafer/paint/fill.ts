/** Fill (paint bucket): the area around a pixel whose colour is within a tolerance of it, judged on what the card shows
 *  (the picture with the layers up to the active one). */
import type { Rect } from './gl'

/** Pixels (premultiplied RGBA, rows from the top) connected to x, y and within `tolerance` (0..255 per channel), inside
 *  `bounds` (the part the card shows). Returns the mask (255 inside) and its bounding box. */
export function floodFill(px: Uint8Array, w: number, h: number, x: number, y: number, tolerance: number, bounds: Rect = { x: 0, y: 0, w, h }): { mask: Uint8Array; rect: Rect } | null {
  x = Math.floor(x)
  y = Math.floor(y)
  const bx0 = Math.max(0, bounds.x), by0 = Math.max(0, bounds.y)
  const bx1 = Math.min(w, bounds.x + bounds.w) - 1, by1 = Math.min(h, bounds.y + bounds.h) - 1
  if (x < bx0 || y < by0 || x > bx1 || y > by1) return null
  const mask = new Uint8Array(w * h)
  const i0 = (y * w + x) * 4
  const r0 = px[i0], g0 = px[i0 + 1], b0 = px[i0 + 2], a0 = px[i0 + 3]
  const near = (p: number) => {
    const i = p * 4
    return Math.abs(px[i] - r0) <= tolerance && Math.abs(px[i + 1] - g0) <= tolerance && Math.abs(px[i + 2] - b0) <= tolerance && Math.abs(px[i + 3] - a0) <= tolerance
  }
  let x0 = x, x1 = x, y0 = y, y1 = y
  // Scanline fill: each popped seed fills its run, and seeds the rows above and below.
  const stack = [y * w + x]
  while (stack.length) {
    const p = stack.pop()!
    if (mask[p]) continue
    const row = Math.floor(p / w)
    let l = p
    let r = p
    const start = row * w + bx0
    const end = row * w + bx1
    while (l > start && !mask[l - 1] && near(l - 1)) l--
    while (r < end && !mask[r + 1] && near(r + 1)) r++
    mask.fill(255, l, r + 1)
    x0 = Math.min(x0, l - row * w)
    x1 = Math.max(x1, r - row * w)
    y0 = Math.min(y0, row)
    y1 = Math.max(y1, row)
    for (const ny of [row - 1, row + 1]) {
      if (ny < by0 || ny > by1) continue
      let inRun = false
      for (let q = l - row * w; q <= r - row * w; q++) {
        const n = ny * w + q
        const ok = !mask[n] && near(n)
        if (ok && !inRun) stack.push(n)
        inRun = ok
      }
    }
  }
  return { mask, rect: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } }
}

/** The fill's pixels for its rectangle: the colour at `opacity` where the mask (and the selection, when given) is. */
export function fillPixels(mask: Uint8Array, w: number, r: Rect, color: [number, number, number], opacity: number, selection?: Uint8ClampedArray | null) {
  const out = new Uint8Array(r.w * r.h * 4)
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) {
      const m = mask[(r.y + y) * w + r.x + x]
      if (!m) continue
      const s = selection ? selection[(y * r.w + x) * 4 + 3] / 255 : 1
      const a = opacity * s
      const i = (y * r.w + x) * 4
      out[i] = Math.round(color[0] * a * 255)
      out[i + 1] = Math.round(color[1] * a * 255)
      out[i + 2] = Math.round(color[2] * a * 255)
      out[i + 3] = Math.round(a * 255)
    }
  return out
}

/** Lining the model's answer up with the picture it was given, before it is blended in.
 *
 * Image models redraw the whole picture, and their copy of the part that should stay is often a little scaled or
 * shifted. Blended as is, the seam shows the same edge twice. Here the scale and offset that best match the kept part
 * are found (on edges, so a changed background colour does not throw it off), the answer is moved to fit, and its
 * colours are matched to the original over the kept part.
 */
import sharp from 'sharp'

type Input = string | Buffer

async function gray(input: Input, w: number, h: number) {
  const d = await sharp(input).resize(w, h, { fit: 'fill' }).flatten({ background: '#808080' }).greyscale().raw().toBuffer()
  return Float32Array.from(d)
}

/** Edge strength (|dx| + |dy|). */
function edges(g: Float32Array, w: number, h: number) {
  const e = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      e[i] = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w])
    }
  return e
}

/** Kept pixels (mask clear), a little inside so the seam itself is not compared. */
async function keptPoints(mask: Input, w: number, h: number, want: number) {
  const a = await sharp(mask).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).blur(2).raw().toBuffer()
  const pts: number[] = []
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) if (a[y * w + x] < 20) pts.push(x, y)
  const n = pts.length / 2
  const step = Math.max(1, Math.floor(n / want))
  const out: number[] = []
  for (let i = 0; i < n; i += step) out.push(pts[i * 2], pts[i * 2 + 1])
  return out
}

/** Difference between the base's edges and the answer's edges when the answer is scaled by k and placed at (ox, oy). */
function cost(eb: Float32Array, ea: Float32Array, w: number, h: number, pts: number[], k: number, ox: number, oy: number) {
  let s = 0
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1]
    const u = Math.round((x - ox) / k), v = Math.round((y - oy) / k)
    const a = u >= 0 && v >= 0 && u < w && v < h ? ea[v * w + u] : 255
    s += Math.abs(a - eb[y * w + x])
  }
  return s / (pts.length / 2)
}

async function search(base: Input, answer: Input, mask: Input, W: number, H: number, size: number, around: { k: number; ox: number; oy: number } | null) {
  const S = size / Math.max(W, H)
  const w = Math.round(W * S), h = Math.round(H * S)
  const [gb, ga, pts] = await Promise.all([gray(base, w, h), gray(answer, w, h), keptPoints(mask, w, h, around ? 14000 : 5000)])
  if (pts.length < 200) return null
  const eb = edges(gb, w, h), ea = edges(ga, w, h)
  let best = { k: 1, ox: 0, oy: 0, c: cost(eb, ea, w, h, pts, 1, 0, 0) }
  const identity = best.c
  if (around) {
    // Refine: around the coarse result (given in full-size pixels).
    for (let k = around.k - 0.01; k <= around.k + 0.0101; k += 0.0025)
      for (let dx = -2; dx <= 2; dx += 0.5)
        for (let dy = -2; dy <= 2; dy += 0.5) {
          const ox = around.ox * S + dx, oy = around.oy * S + dy
          const c = cost(eb, ea, w, h, pts, k, ox, oy)
          if (c < best.c) best = { k, ox, oy, c }
        }
  } else {
    // Coarse: scale 0.85-1.15 about the centre, shifted up to ~6% either way.
    const r = Math.round(Math.max(w, h) * 0.06)
    for (let k = 0.85; k <= 1.1501; k += 0.01) {
      const cx = ((1 - k) * w) / 2, cy = ((1 - k) * h) / 2
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++) {
          const c = cost(eb, ea, w, h, pts, k, cx + dx, cy + dy)
          if (c < best.c) best = { k, ox: cx + dx, oy: cy + dy, c }
        }
    }
  }
  return { k: best.k, ox: best.ox / S, oy: best.oy / S, gain: 1 - best.c / Math.max(1e-6, identity) }
}

/** The answer scaled by k and placed at (ox, oy) on a W x H canvas; edges repeat where it no longer covers. */
async function warp(answer: Input, W: number, H: number, k: number, ox: number, oy: number) {
  const wk = Math.max(1, Math.round(W * k)), hk = Math.max(1, Math.round(H * k))
  const OX = Math.round(ox), OY = Math.round(oy)
  // Room for the shift plus whatever the scaled picture no longer covers.
  const m = Math.ceil(Math.max(Math.abs(OX), Math.abs(OY)) + Math.max(W - wk, H - hk, 0)) + 2
  const big = await sharp(answer).resize(wk, hk, { fit: 'fill' }).extend({ top: m, bottom: m, left: m, right: m, extendWith: 'copy' }).png().toBuffer()
  return sharp(big).extract({ left: m - OX, top: m - OY, width: W, height: H }).png().toBuffer()
}

/** Match the answer's colours to the base's over the kept part (per channel mean and contrast). */
async function matchColours(base: Input, answer: Buffer, mask: Input, W: number, H: number) {
  const size = 256 / Math.max(W, H)
  const w = Math.round(W * size), h = Math.round(H * size)
  const [b, a, k] = await Promise.all([
    sharp(base).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
    sharp(answer).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
    sharp(mask).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer(),
  ])
  const gain: number[] = [], off: number[] = []
  for (let c = 0; c < 3; c++) {
    let n = 0, mb = 0, ma = 0, vb = 0, va = 0
    for (let i = 0; i < w * h; i++) if (k[i] < 20 && b[i * 4 + 3] > 200) (n++, (mb += b[i * 4 + c]), (ma += a[i * 4 + c]))
    if (n < 100) return answer
    mb /= n
    ma /= n
    for (let i = 0; i < w * h; i++) if (k[i] < 20 && b[i * 4 + 3] > 200) ((vb += (b[i * 4 + c] - mb) ** 2), (va += (a[i * 4 + c] - ma) ** 2))
    const g = Math.min(1.25, Math.max(0.8, Math.sqrt(vb / Math.max(1, va))))
    gain.push(g)
    off.push(mb - g * ma)
  }
  // In two steps: sharp runs linear() before ensureAlpha(), so a picture without alpha would have one band too few.
  const rgba = await sharp(answer).ensureAlpha().png().toBuffer()
  return sharp(rgba).linear([...gain, 1], [...off, 0]).png().toBuffer()
}

/** The answer lined up with the base over the kept (unmasked) part, colours matched. Unchanged when moving it does not
 *  fit noticeably better. */
export async function alignAnswer(base: Input, answer: Buffer, mask: Input, W: number, H: number) {
  let out = answer
  try {
    const coarse = await search(base, answer, mask, W, H, 256, null)
    if (coarse && coarse.gain > 0.03 && (Math.abs(coarse.k - 1) > 0.004 || Math.hypot(coarse.ox, coarse.oy) > Math.max(W, H) * 0.002)) {
      const fine = (await search(base, answer, mask, W, H, 640, coarse)) ?? coarse
      out = await warp(answer, W, H, fine.k, fine.ox, fine.oy)
      console.log(`[align] answer scaled ${fine.k.toFixed(3)}, moved ${Math.round(fine.ox)}, ${Math.round(fine.oy)} px`)
    }
    out = await matchColours(base, out, mask, W, H)
  } catch (e) {
    console.log(`[align] skipped: ${(e as Error).message}`)
  }
  return out
}

type Side = 'left' | 'right' | 'top' | 'bottom'

/** Where to switch from the original to the model's picture (extend): inside a strip along each extended edge, the
 *  path along which the two look most alike (a minimum-error cut). Crossing there, the switch hides in places where
 *  they already agree (background, gaps) instead of fading across the whole strip, which shows both versions at once.
 *  Returns a mask, opaque where the model's picture is used, for blendThroughMask. */
export async function seamCutMask(base: Input, answer: Input, W: number, H: number, box: { left: number; top: number; width: number; height: number }, sides: Side[]) {
  const [b, a] = await Promise.all([
    sharp(base).resize(W, H, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
    sharp(answer).resize(W, H, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
  ])
  // Difference between the two (colours weighted by opacity, plus opacity), smoothed a little so the cut is not noisy.
  const diff = (i: number) => {
    const ab = b[i * 4 + 3] / 255, aa = a[i * 4 + 3] / 255
    let d = Math.abs(ab - aa) * 255
    for (let c = 0; c < 3; c++) d += Math.abs(b[i * 4 + c] * ab - a[i * 4 + c] * aa) / 3
    return d
  }
  const mask = Buffer.alloc(W * H, 0)
  const x0 = box.left, y0 = box.top, x1 = box.left + box.width, y1 = box.top + box.height
  // New space: the model's.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < x0 || x >= x1 || y < y0 || y >= y1) mask[y * W + x] = 255
  const inset = 2 // the original's outermost pixels are often soft: always replaced

  /** Cheapest path across a strip: `along` steps (columns for top/bottom), `depth` positions per step. */
  const cut = (along: number, depth: number, cost: (s: number, d: number) => number) => {
    const acc = new Float64Array(along * depth)
    const from = new Int8Array(along * depth)
    for (let d = 0; d < depth; d++) acc[d] = cost(0, d)
    // Moving costs a little, so the cut runs straight unless the pictures really agree better elsewhere (a wandering cut
    // hops between the two versions of an outline and leaves notches).
    const TURN = 6
    for (let s = 1; s < along; s++)
      for (let d = 0; d < depth; d++) {
        let best = acc[(s - 1) * depth + d], k = 0
        if (d > 0 && acc[(s - 1) * depth + d - 1] + TURN < best) (best = acc[(s - 1) * depth + d - 1] + TURN), (k = -1)
        if (d < depth - 1 && acc[(s - 1) * depth + d + 1] + TURN < best) (best = acc[(s - 1) * depth + d + 1] + TURN), (k = 1)
        acc[s * depth + d] = best + cost(s, d)
        from[s * depth + d] = k
      }
    const path = new Int32Array(along)
    let d = 0
    for (let k = 1; k < depth; k++) if (acc[(along - 1) * depth + k] < acc[(along - 1) * depth + d]) d = k
    for (let s = along - 1; s >= 0; s--) {
      path[s] = d
      d += from[s * depth + d]
    }
    return path
  }
  // Smoothed difference: average over a small window.
  const R = 3
  const sm = (x: number, y: number) => {
    let s = 0, n = 0
    for (let dy = -R; dy <= R; dy += R) for (let dx = -R; dx <= R; dx += R) {
      const xx = Math.min(W - 1, Math.max(0, x + dx)), yy = Math.min(H - 1, Math.max(0, y + dy))
      s += diff(yy * W + xx)
      n++
    }
    return s / n
  }
  if (sides.includes('top') || sides.includes('bottom')) {
    const depth = Math.max(8, Math.min(Math.round(box.height * 0.12), Math.round(box.height / 3)))
    if (sides.includes('top')) {
      const p = cut(box.width, depth, (s, d) => sm(x0 + s, y0 + inset + d))
      for (let s = 0; s < box.width; s++) for (let y = y0; y < y0 + inset + p[s]; y++) mask[y * W + x0 + s] = 255
    }
    if (sides.includes('bottom')) {
      const p = cut(box.width, depth, (s, d) => sm(x0 + s, y1 - 1 - inset - d))
      for (let s = 0; s < box.width; s++) for (let y = y1 - inset - p[s]; y < y1; y++) mask[y * W + x0 + s] = 255
    }
  }
  if (sides.includes('left') || sides.includes('right')) {
    const depth = Math.max(8, Math.min(Math.round(box.width * 0.12), Math.round(box.width / 3)))
    if (sides.includes('left')) {
      const p = cut(box.height, depth, (s, d) => sm(x0 + inset + d, y0 + s))
      for (let s = 0; s < box.height; s++) for (let x = x0; x < x0 + inset + p[s]; x++) mask[(y0 + s) * W + x] = 255
    }
    if (sides.includes('right')) {
      const p = cut(box.height, depth, (s, d) => sm(x1 - 1 - inset - d, y0 + s))
      for (let s = 0; s < box.height; s++) for (let x = x1 - inset - p[s]; x < x1; x++) mask[(y0 + s) * W + x] = 255
    }
  }
  // As a mask image: alpha = where the model's picture goes.
  const rgba = Buffer.alloc(W * H * 4, 255)
  for (let i = 0; i < W * H; i++) rgba[i * 4 + 3] = mask[i]
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
}

/** Isolated subjects: faint haze the model left in the new space (alpha below ~35%) becomes fully transparent. */
export async function clearHaze(png: Buffer, W: number, H: number, box: { left: number; top: number; width: number; height: number }) {
  const d = await sharp(png).ensureAlpha().raw().toBuffer()
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height) continue
      const i = (y * W + x) * 4 + 3
      if (d[i] < 90) d[i] = 0
    }
  return sharp(d, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
}

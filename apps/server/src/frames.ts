/** Sprite sheet maths for animation cards (animation.ts): finding the grid a sheet was drawn on, and lining its frames
 *  up so the subject stays put while it plays. Both work on "ink": how much of each pixel is subject (its alpha on a
 *  transparent sheet, its distance from the corner colour on an opaque one). No AI: the pixels are only moved. */
import sharp from 'sharp'
import { cleanGrid, frameRect, type AnimGrid } from '@studio/core'

interface Sheet {
  data: Buffer
  w: number
  h: number
  /** Subject weight per pixel, 0–1. */
  ink: Float32Array
  /** The background: transparent, or the corner colour of an opaque sheet. */
  opaque: boolean
  bg: [number, number, number, number]
}

async function readSheet(file: string | Buffer): Promise<Sheet> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height
  const bg: Sheet['bg'] = [data[0], data[1], data[2], data[3]]
  const opaque = bg[3] > 200
  const ink = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const p = i * 4
    if (opaque) {
      const d = Math.abs(data[p] - bg[0]) + Math.abs(data[p + 1] - bg[1]) + Math.abs(data[p + 2] - bg[2])
      ink[i] = d < 24 ? 0 : Math.min(1, (d - 24) / 60)
    } else ink[i] = data[p + 3] < 12 ? 0 : data[p + 3] / 255
  }
  return { data, w, h, ink, opaque, bg }
}

// -- the grid ---------------------------------------------------------------------------------------------------------

interface Axis {
  n: number
  /** Margin and gap as fractions of the axis. */
  m: number
  g: number
}

/** Pearson correlation of two equal-length runs of numbers. */
function correlate(a: Float32Array, b: Float32Array) {
  let ma = 0, mb = 0
  for (let i = 0; i < a.length; i++) ((ma += a[i]), (mb += b[i]))
  ma /= a.length
  mb /= b.length
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb
    ab += x * y
    aa += x * x
    bb += y * y
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}

/** For sprites with no empty line between them: the number of cells along one axis of a small ink map whose strips look
 *  most alike (each strip against the next, in 2D). Two cells of a four-frame row look alike too, so the most cells
 *  that score nearly the best win. Returns the pitch and where the first cell starts, in the map's pixels. */
function stripFit(m: Map, alongX: boolean, s: number, e: number): { n: number; pitch: number; start: number } | null {
  const len = alongX ? m.w : m.h
  const across = alongX ? m.h : m.w
  const at = (i: number, j: number) => (alongX ? m.v[j * m.w + i] : m.v[i * m.w + j])
  const strip = (start: number, p: number) => {
    const w = Math.floor(p)
    const out = new Float32Array(w * across)
    for (let i = 0; i < w; i++) {
      const x = Math.round(start + i)
      if (x < 0 || x >= len) continue
      for (let j = 0; j < across; j++) out[i * across + j] = at(x, j)
    }
    return out
  }
  const results: { n: number; pitch: number; start: number; score: number }[] = []
  for (let n = 2; n <= 16; n++) {
    const lo = (e - s) / n
    if (lo < 6) break
    // The ink spans (n − 1) pitches plus a sprite: the pitch lies between span / n and span / (n − 1).
    const hi = Math.min(len / n, (e - s) / (n - 1))
    let best = { n, pitch: lo, start: s, score: -1 }
    for (let p = lo; p <= Math.max(lo, hi); p += Math.max(0.5, (hi - lo) / 24)) {
      const start = s - (n * p - (e - s)) / 2
      const strips = Array.from({ length: n }, (_, i) => strip(start + i * p, p))
      let sum = 0
      for (let i = 0; i + 1 < n; i++) sum += correlate(strips[i], strips[i + 1])
      const score = sum / (n - 1)
      if (score > best.score) best = { n, pitch: p, start, score }
    }
    results.push(best)
  }
  const top = Math.max(...results.map((r) => r.score))
  if (!results.length || top < 0.5) return null
  return results.filter((r) => r.score >= top - 0.05).reduce((a, b) => (b.n > a.n ? b : a))
}

/** Where the cells of one axis are, from its ink profile (ink summed across the other axis). The pitch comes from the
 *  runs of ink between empty lines when they are evenly spaced, else from strips of the sheet that repeat (sprites that
 *  touch); the cells are then centred on the sprites, as wide as the pitch allows. */
function fitAxis(prof: Float64Array, small: Map, alongX: boolean): Axis {
  const L = prof.length
  const on = (x: number) => prof[x] > 0.5
  let s = 0
  while (s < L && !on(s)) s++
  let e = L
  while (e > s && !on(e - 1)) e--
  if (e - s < 2) return { n: 1, m: 0, g: 0 }

  // Runs of ink, joined across gaps under 2 % of the axis (a gap inside a sprite).
  const runs: [number, number][] = []
  for (let x = s, start = -1; x <= e; x++) {
    if (x < e && on(x)) {
      if (start < 0) start = x
    } else if (start >= 0) {
      const last = runs[runs.length - 1]
      if (last && start - last[1] < L * 0.02) last[1] = x
      else runs.push([start, x])
      start = -1
    }
  }

  let n = 0, pitch = 0, first = 0, widest = 0
  const centres = runs.map(([a, b]) => (a + b) / 2)
  if (runs.length >= 2) {
    // A line through the centres: its slope is the pitch; evenly spaced when no centre is far off it.
    const k = runs.length
    const mi = (k - 1) / 2
    const mc = centres.reduce((a, b) => a + b, 0) / k
    let num = 0, den = 0
    centres.forEach((c, i) => ((num += (i - mi) * (c - mc)), (den += (i - mi) ** 2)))
    const p = num / den
    const off = Math.max(...centres.map((c, i) => Math.abs(c - (mc + (i - mi) * p))))
    if (p > 0 && off < p * 0.2) {
      n = k
      pitch = p
      first = mc - mi * p
      widest = Math.max(...runs.map(([a, b]) => b - a))
    }
  }
  if (!n) {
    const k = L / (alongX ? small.w : small.h)
    const fit = stripFit(small, alongX, s / k, e / k)
    if (!fit) return { n: 1, m: 0, g: 0 }
    n = fit.n
    pitch = fit.pitch * k
    first = fit.start * k + pitch / 2
    widest = pitch
  }
  if (n === 1) return { n: 1, m: 0, g: 0 }

  // Cells centred on the sprites with one margin for both ends (the grid is symmetric): as wide as the pitch, or as
  // the room at the ends allows.
  const last = first + (n - 1) * pitch
  const edge = (first + (L - last)) / 2
  const cell = Math.max(widest * 0.5, Math.min(pitch, 2 * edge))
  const m = Math.max(0, edge - cell / 2)
  return { n, m: m / L, g: Math.max(0, pitch - cell) / L }
}

/** The grid a sheet was drawn on: cells and their count, with the margins and gaps that put each sprite in the middle
 *  of its cell. The frame count stops at the last cell with something in it. Falls back to one cell. */
export async function fitGrid(file: string | Buffer, keep: Pick<AnimGrid, 'fps' | 'loop'>): Promise<AnimGrid> {
  const sh = await readSheet(file)
  const { w: W, h: H, ink } = sh
  const cols = new Float64Array(W)
  const rows = new Float64Array(H)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = ink[y * W + x]
      cols[x] += v
      rows[y] += v
    }
  const small = shrink({ w: W, h: H, v: ink }, Math.max(1, Math.round(Math.max(W, H) / 256)))
  const ax = fitAxis(cols, small, true)
  const ay = fitAxis(rows, small, false)
  const g = cleanGrid({ cols: ax.n, rows: ay.n, count: ax.n * ay.n, ...keep, mx: ax.m, gx: ax.g, my: ay.m, gy: ay.g })
  let count = g.cols * g.rows
  while (count > 1) {
    const r = frameRect(g, W, H, count - 1)
    let filled = 0
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(H, r.y + r.h); y++) for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(W, r.x + r.w); x++) filled += ink[y * W + x]
    if (filled > 4) break
    count--
  }
  return { ...g, count }
}

// -- lining the frames up -----------------------------------------------------------------------------------------------

/** A frame's ink, w × h. */
interface Map {
  w: number
  h: number
  v: Float32Array
}

/** Box-average a map down by k. */
function shrink(m: Map, k: number): Map {
  const w = Math.max(1, Math.floor(m.w / k)), h = Math.max(1, Math.floor(m.h / k))
  const v = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += m.v[(y * k + j) * m.w + x * k + i]
      v[y * w + x] = s / (k * k)
    }
  return { w, h, v }
}

/** How well frame `f`, scaled by `s` about the centre and read at offset (dx, dy), covers `ref` (soft IoU). */
function overlap(f: Map, ref: Map, dx: number, dy: number, s: number) {
  const cx = f.w / 2, cy = f.h / 2
  let mn = 0, mx = 0
  for (let y = 0; y < ref.h; y++) {
    const sy = Math.round(cy + (y - cy) * s + dy)
    for (let x = 0; x < ref.w; x++) {
      const sx = Math.round(cx + (x - cx) * s + dx)
      const a = sx >= 0 && sy >= 0 && sx < f.w && sy < f.h ? f.v[sy * f.w + sx] : 0
      const b = ref.v[y * ref.w + x]
      mn += a < b ? a : b
      mx += a > b ? a : b
    }
  }
  return mx ? mn / mx : 0
}

interface Fit {
  dx: number
  dy: number
  s: number
  score: number
}

/** The offset (and scale, when it clearly helps) that best lays `f` over `ref`, searched within ±r. */
function bestFit(f: Map, ref: Map, r: number, scales: number[], around: Fit = { dx: 0, dy: 0, s: 1, score: 0 }): Fit {
  let best: Fit = { ...around, score: -1 }
  for (const s of scales)
    for (let dy = around.dy - r; dy <= around.dy + r; dy++)
      for (let dx = around.dx - r; dx <= around.dx + r; dx++) {
        // A scale other than 1 must earn its place: a small handicap keeps 1 on a tie.
        const score = overlap(f, ref, dx, dy, s) - (s === 1 ? 0 : 0.01)
        if (score > best.score) best = { dx, dy, s, score }
      }
  return best
}

/** The mean of frames, each read at its fit. */
function consensus(frames: Map[], fits: Fit[]): Map {
  const { w, h } = frames[0]
  const v = new Float32Array(w * h)
  frames.forEach((f, i) => {
    const { dx, dy, s } = fits[i]
    const cx = w / 2, cy = h / 2
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const sx = Math.round(cx + (x - cx) * s + dx), sy = Math.round(cy + (y - cy) * s + dy)
        if (sx >= 0 && sy >= 0 && sx < w && sy < h) v[y * w + x] += f.v[sy * w + sx] / frames.length
      }
  })
  return { w, h, v }
}

export interface Aligned {
  png: Buffer
  /** Per frame: how far it was moved (pixels) and scaled. */
  moves: { dx: number; dy: number; s: number }[]
  /** The largest move, in pixels. */
  most: number
}

/** Line the frames of a sheet up on what they share: each frame is moved (and scaled a little, when that fits clearly
 *  better) so its subject lies over the frames' consensus, found on a small copy and refined at full size. The group
 *  keeps its average place, so the sprites end up where they were on average. Only pixels inside each cell are used and
 *  what is uncovered becomes background; the sheet's size, grid and background stay as they were. */
export async function alignFrames(file: string | Buffer, g: AnimGrid, opts: { scale?: boolean } = {}): Promise<Aligned> {
  const sh = await readSheet(file)
  const { w: W, h: H } = sh
  const r0 = frameRect(g, W, H, 0)
  const fw = Math.max(1, Math.floor(r0.w)), fh = Math.max(1, Math.floor(r0.h))
  const cells = Array.from({ length: g.count }, (_, i) => {
    const r = frameRect(g, W, H, i)
    return { x: Math.min(W - fw, Math.max(0, Math.round(r.x))), y: Math.min(H - fh, Math.max(0, Math.round(r.y))) }
  })
  const full: Map[] = cells.map(({ x, y }) => {
    const v = new Float32Array(fw * fh)
    for (let j = 0; j < fh; j++) v.set(sh.ink.subarray((y + j) * W + x, (y + j) * W + x + fw), j * fw)
    return { w: fw, h: fh, v }
  })
  const empty = (m: Map) => m.v.every((v) => v === 0)
  if (g.count < 2) return { png: await sharp(file).png().toBuffer(), moves: [{ dx: 0, dy: 0, s: 1 }], most: 0 }

  // Coarse: on copies about 96 px across, twice (against the plain mean, then against the mean of the lined-up frames).
  const k = Math.max(1, Math.round(Math.max(fw, fh) / 96))
  const small = full.map((m) => shrink(m, k))
  const r = Math.max(2, Math.round(Math.max(small[0].w, small[0].h) * 0.15))
  const scales = opts.scale === false ? [1] : [1, 0.94, 0.97, 1.03, 1.06]
  let fits: Fit[] = small.map(() => ({ dx: 0, dy: 0, s: 1, score: 0 }))
  for (let pass = 0; pass < 2; pass++) {
    const ref = consensus(small, fits)
    fits = small.map((f) => {
      if (empty(f)) return { dx: 0, dy: 0, s: 1, score: 0 }
      const shift = bestFit(f, ref, r, [1])
      // Scale only in the last pass, near the best shift.
      return pass && scales.length > 1 ? bestFit(f, ref, 2, scales, shift) : shift
    })
  }
  // Fine: at full size within one coarse step, against the full-size consensus.
  let fine = fits.map((f) => ({ dx: f.dx * k, dy: f.dy * k, s: f.s, score: 0 }))
  if (k > 1) {
    const ref = consensus(full, fine)
    fine = full.map((f, i) => (empty(f) ? fine[i] : bestFit(f, ref, k, [fine[i].s], fine[i])))
  }
  // Keep the group where it was on average.
  const mdx = fine.reduce((a, f) => a + f.dx, 0) / fine.length
  const mdy = fine.reduce((a, f) => a + f.dy, 0) / fine.length
  const moves = fine.map((f) => ({ dx: Math.round(f.dx - mdx), dy: Math.round(f.dy - mdy), s: f.s }))
  const most = Math.max(...moves.map((m) => Math.max(Math.abs(m.dx), Math.abs(m.dy), Math.abs(m.s - 1) * Math.max(fw, fh) / 2)))

  // Redraw each cell from its own pixels (bilinear when scaled), the uncovered part as background.
  const out = Buffer.from(sh.data)
  const bg = sh.opaque ? sh.bg : [0, 0, 0, 0]
  cells.forEach(({ x: ox, y: oy }, i) => {
    const { dx, dy, s } = moves[i]
    if (!dx && !dy && s === 1) return
    const src = Buffer.alloc(fw * fh * 4)
    for (let j = 0; j < fh; j++) sh.data.copy(src, j * fw * 4, ((oy + j) * W + ox) * 4, ((oy + j) * W + ox + fw) * 4)
    const cx = fw / 2, cy = fh / 2
    for (let y = 0; y < fh; y++)
      for (let x = 0; x < fw; x++) {
        const o = ((oy + y) * W + ox + x) * 4
        const sx = cx + (x + 0.5 - cx) * s + dx - 0.5, sy = cy + (y + 0.5 - cy) * s + dy - 0.5
        const x0 = Math.floor(sx), y0 = Math.floor(sy)
        if (x0 < -1 || y0 < -1 || x0 >= fw || y0 >= fh) {
          for (let c = 0; c < 4; c++) out[o + c] = bg[c]
          continue
        }
        const tx = sx - x0, ty = sy - y0
        // Premultiplied bilinear, so transparent neighbours do not darken the edge.
        let a = 0, rr = 0, gg = 0, bb = 0
        for (const [px, py, wt] of [[x0, y0, (1 - tx) * (1 - ty)], [x0 + 1, y0, tx * (1 - ty)], [x0, y0 + 1, (1 - tx) * ty], [x0 + 1, y0 + 1, tx * ty]] as const) {
          if (!wt) continue
          const inside = px >= 0 && py >= 0 && px < fw && py < fh
          const p = (py * fw + px) * 4
          const pa = inside ? src[p + 3] : bg[3]
          const w8 = wt * pa
          a += w8
          rr += w8 * (inside ? src[p] : bg[0])
          gg += w8 * (inside ? src[p + 1] : bg[1])
          bb += w8 * (inside ? src[p + 2] : bg[2])
        }
        out[o + 3] = Math.round(a)
        if (a > 0) ((out[o] = Math.round(rr / a)), (out[o + 1] = Math.round(gg / a)), (out[o + 2] = Math.round(bb / a)))
        else out[o] = out[o + 1] = out[o + 2] = 0
      }
  })
  const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
  return { png, moves, most }
}

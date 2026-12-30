/** Brush shapes and grains as grey images (docs/brush-engine.md): white is paint (a shape) or full depth (a grain).
 *  The built-in ones are made here, seeded so they are the same every time; grains tile and are GRAIN_PX square.
 *  Imported ones are PNGs in the server's brush library ('file:<name>'). For the GPU an image becomes a canvas whose
 *  alpha is its grey, with the brush's invert, brightness and contrast applied. */
import { random, GRAIN_PX } from './brush'
import { brushFileUrl } from './brushLibrary'

/** A grey image: one byte per pixel. */
export interface Gray {
  w: number
  h: number
  data: Uint8Array
}

export const SHAPES: { id: string; label: string }[] = [
  { id: 'round', label: 'Round' },
  { id: 'pencil', label: 'Pencil' },
  { id: 'ink', label: 'Ink' },
  { id: 'chalk', label: 'Chalk' },
  { id: 'charcoal', label: 'Charcoal' },
  { id: 'bristle', label: 'Bristle' },
  { id: 'square', label: 'Square' },
  { id: 'spray', label: 'Spray' },
  { id: 'splatter', label: 'Splatter' },
  { id: 'hatch', label: 'Hatch' },
]

export const GRAINS: { id: string; label: string }[] = [
  { id: 'paper', label: 'Paper' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'noise', label: 'Noise' },
  { id: 'pencil', label: 'Pencil' },
  { id: 'sponge', label: 'Sponge' },
  { id: 'grit', label: 'Grit' },
]

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const smooth = (t: number) => t * t * (3 - 2 * t)

/** Value noise that repeats every `cells` cells over `n` pixels (so a grain tiles). */
function tiledNoise(n: number, cells: number, seed: number) {
  const r = random(seed)
  const grid = Float32Array.from({ length: cells * cells }, () => r())
  const g = (i: number, j: number) => grid[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)]
  return (x: number, y: number) => {
    const gx = (x / n) * cells
    const gy = (y / n) * cells
    const x0 = Math.floor(gx)
    const y0 = Math.floor(gy)
    const fx = smooth(gx - x0)
    const fy = smooth(gy - y0)
    const a = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * fx
    const b = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * fx
    return a + (b - a) * fy
  }
}

/** Octaves of tiled noise, 0..1. */
function fbm(n: number, base: number, octaves: number, seed: number) {
  const layers = Array.from({ length: octaves }, (_, i) => tiledNoise(n, base << i, seed + i * 101))
  return (x: number, y: number) => {
    let v = 0
    let w = 0
    let k = 1
    for (const f of layers) {
      v += f(x, y) * k
      w += k
      k *= 0.5
    }
    return v / w
  }
}

function make(w: number, h: number, f: (x: number, y: number) => number): Gray {
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = Math.round(clamp01(f(x, y)) * 255)
  return { w, h, data }
}

/** A shape's pixel as -1..1 from the centre, and its distance from it. */
const centred = (N: number, x: number, y: number) => {
  const dx = ((x + 0.5) / N) * 2 - 1
  const dy = ((y + 0.5) / N) * 2 - 1
  return { dx, dy, d: Math.hypot(dx, dy) }
}

function builtinShape(id: string): Gray {
  const N = 128
  const r = random(id.length * 7919 + id.charCodeAt(0))
  switch (id) {
    case 'pencil': {
      const n = tiledNoise(N, 24, 5)
      return make(N, N, (x, y) => {
        const { d } = centred(N, x, y)
        const edge = clamp01((0.92 - d) / 0.25)
        return edge * clamp01(0.55 + n(x, y) * 0.6 + (r() - 0.5) * 0.5)
      })
    }
    case 'ink': {
      // A round tip whose edge wobbles a little.
      const wob = Array.from({ length: 9 }, () => r())
      return make(N, N, (x, y) => {
        const { dx, dy, d } = centred(N, x, y)
        const a = Math.atan2(dy, dx)
        let rad = 0.9
        for (let i = 0; i < wob.length; i++) rad += Math.sin(a * (i + 2) + wob[i] * 6.28) * 0.012
        return clamp01((rad - d) / 0.04)
      })
    }
    case 'chalk': {
      const n = tiledNoise(N, 16, 7)
      return make(N, N, (x, y) => {
        const { d } = centred(N, x, y)
        const edge = clamp01((1 - d) / 0.25)
        return edge * clamp01((n(x, y) * 0.6 + r() * 0.4 - 0.3) * 2.2)
      })
    }
    case 'charcoal': {
      const n = fbm(N, 6, 4, 13)
      return make(N, N, (x, y) => {
        const { d } = centred(N, x, y)
        const rough = d + (n(x, y) - 0.5) * 0.5
        return clamp01((0.8 - rough) / 0.15) * clamp01(0.35 + r() * 0.9)
      })
    }
    case 'bristle': {
      const streaks = Array.from({ length: N }, () => (r() < 0.55 ? 0.3 + 0.7 * r() : 0))
      return make(N, N, (x, y) => {
        const { d } = centred(N, x, y)
        return clamp01((1 - d) / 0.25) * streaks[x] * (0.7 + 0.3 * r())
      })
    }
    case 'square':
      return make(N, N, (x, y) => {
        const { dx, dy } = centred(N, x, y)
        return clamp01((0.86 - Math.max(Math.abs(dx), Math.abs(dy))) / 0.03)
      })
    case 'spray': {
      // Fine dots, thinner towards the rim.
      const g = make(N, N, () => 0)
      for (let i = 0; i < 900; i++) {
        const a = r() * Math.PI * 2
        const d = Math.sqrt(r()) * 0.95
        if (r() > 1 - d * d * 0.8) continue
        const x = Math.round((Math.cos(a) * d * 0.5 + 0.5) * (N - 1))
        const y = Math.round((Math.sin(a) * d * 0.5 + 0.5) * (N - 1))
        g.data[y * N + x] = Math.max(g.data[y * N + x], 140 + Math.round(r() * 115))
      }
      return g
    }
    case 'splatter': {
      const drops = Array.from({ length: 26 }, (_, i) => {
        const a = r() * Math.PI * 2
        const d = i < 3 ? r() * 0.2 : 0.2 + r() * 0.7
        return { x: Math.cos(a) * d, y: Math.sin(a) * d, s: i < 3 ? 0.18 + r() * 0.12 : 0.02 + r() * 0.07 }
      })
      return make(N, N, (x, y) => {
        const { dx, dy } = centred(N, x, y)
        let v = 0
        for (const p of drops) v = Math.max(v, clamp01((p.s - Math.hypot(dx - p.x, dy - p.y)) / 0.02))
        return v
      })
    }
    case 'hatch':
      return make(N, N, (x, y) => {
        const { dx, dy, d } = centred(N, x, y)
        const line = Math.abs(((dx + dy) * 3.5 + 100) % 1 - 0.5)
        return clamp01((0.95 - d) / 0.1) * clamp01((0.12 - line) / 0.05)
      })
  }
  // Round: drawn by the shader; as an image (for thumbnails), a soft disc.
  return make(N, N, (x, y) => clamp01((1 - centred(N, x, y).d) / 0.1))
}

function builtinGrain(id: string): Gray {
  const N = GRAIN_PX
  const r = random(id.length * 104729 + id.charCodeAt(1))
  switch (id) {
    case 'canvas': {
      // Warp and weft of uneven threads (their thickness wanders), with paint caught in the tooth.
      const n = fbm(N, 16, 4, 3)
      const warp = tiledNoise(N, 128, 4)
      const weft = tiledNoise(N, 128, 5)
      const threads = 96
      return make(N, N, (x, y) => {
        const u = (x / N) * threads * Math.PI * 2 + (warp(x * 0.05, y) - 0.5) * 2
        const v = (y / N) * threads * Math.PI * 2 + (weft(x, y * 0.05) - 0.5) * 2
        const t = Math.max(Math.abs(Math.sin(u)) * (0.6 + 0.4 * warp(x, y)), Math.abs(Math.sin(v)) * (0.6 + 0.4 * weft(x, y)))
        return 0.45 + 0.35 * t + (n(x, y) - 0.5) * 0.7
      })
    }
    case 'noise':
      return make(N, N, () => r())
    case 'pencil': {
      // Fine noise stretched along one axis, like graphite on toothy paper.
      const a = tiledNoise(N, 256, 9)
      const b = tiledNoise(N, 64, 10)
      return make(N, N, (x, y) => clamp01((a(x * 0.25, y) * 0.7 + b(x, y) * 0.3 - 0.3) * 2))
    }
    case 'sponge': {
      // Foam: holes of many sizes (wrapped so it tiles) in a mottled surface.
      const holes = Array.from({ length: 700 }, () => ({ x: r() * N, y: r() * N, s: 1.5 + r() * r() * 9 }))
      const n = fbm(N, 8, 3, 17)
      const v = new Float32Array(N * N).fill(1)
      for (const h of holes) {
        const reach = Math.ceil(h.s + 2)
        for (let dy = -reach; dy <= reach; dy++)
          for (let dx = -reach; dx <= reach; dx++) {
            const k = clamp01((Math.hypot(dx, dy) - h.s) / 2)
            const i = (((Math.round(h.y) + dy) % N) + N) % N * N + ((((Math.round(h.x) + dx) % N) + N) % N)
            v[i] = Math.min(v[i], k)
          }
      }
      return make(N, N, (x, y) => v[y * N + x] * (0.6 + 0.4 * n(x, y)))
    }
    case 'grit': {
      // Coarse specks over a rough tooth.
      const n = fbm(N, 32, 3, 23)
      return make(N, N, (x, y) => (r() < 0.35 ? 0.7 + r() * 0.3 : 0) + clamp01((n(x, y) - 0.45) * 2.5) * 0.6)
    }
  }
  // Paper: soft fibres over a fine tooth.
  const n = fbm(N, 8, 5, 21)
  return make(N, N, (x, y) => clamp01((n(x, y) - 0.5) * 2.2 + 0.55 + (r() - 0.5) * 0.25))
}

const cache = new Map<string, Promise<Gray>>()

/** The image for 'shape:<id>', 'grain:<id>' or 'file:<name>' (decoded once). */
export function grayImage(kind: 'shape' | 'grain', id: string): Promise<Gray> {
  const key = id.startsWith('file:') ? id : `${kind}:${id}`
  let p = cache.get(key)
  if (!p) {
    p = id.startsWith('file:') ? loadFile(id.slice(5)) : Promise.resolve(kind === 'shape' ? builtinShape(id) : builtinGrain(id))
    cache.set(key, p)
    p.catch(() => cache.delete(key))
  }
  return p
}

async function loadFile(name: string): Promise<Gray> {
  const res = await fetch(brushFileUrl(name))
  if (!res.ok) throw new Error(`A brush image is missing (${name})`)
  const bmp = await createImageBitmap(await res.blob())
  const c = document.createElement('canvas')
  c.width = bmp.width
  c.height = bmp.height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bmp, 0, 0)
  bmp.close()
  const px = ctx.getImageData(0, 0, c.width, c.height).data
  const data = new Uint8Array(c.width * c.height)
  // Grey, through its own alpha (a PNG may be grey on transparent).
  for (let i = 0; i < data.length; i++) data[i] = Math.round(((px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) * px[i * 4 + 3]) / 255)
  return { w: c.width, h: c.height, data }
}

export interface Adjust {
  invert?: boolean
  /** -1..1 */
  brightness?: number
  contrast?: number
}

/** A grey image as a canvas whose alpha is the grey (white RGB), adjusted. */
export function alphaCanvas(g: Gray, a: Adjust = {}): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = g.w
  c.height = g.h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(g.w, g.h)
  const k = Math.tan(((clamp01(((a.contrast ?? 0) + 1) / 2) * 0.98 + 0.01) * Math.PI) / 2)
  const b = a.brightness ?? 0
  for (let i = 0; i < g.data.length; i++) {
    let v = g.data[i] / 255
    if (a.invert) v = 1 - v
    if (b || a.contrast) v = clamp01((v - 0.5) * k + 0.5 + b)
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255
    img.data[i * 4 + 3] = Math.round(v * 255)
  }
  ctx.putImageData(img, 0, 0)
  return c
}

const thumbs = new Map<string, Promise<string>>()

/** A small picture of a shape or grain for the pickers (white on transparent, as a data URL). */
export function imageThumb(kind: 'shape' | 'grain', id: string): Promise<string> {
  const key = `${kind}:${id}`
  let p = thumbs.get(key)
  if (!p) {
    p = grayImage(kind, id).then((g) => {
      const src = alphaCanvas(g)
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const ctx = c.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      // A grain shows a quarter of its tile, so its texture can be seen.
      if (kind === 'grain') ctx.drawImage(src, 0, 0, src.width / 2, src.height / 2, 0, 0, 64, 64)
      else ctx.drawImage(src, 0, 0, 64, 64)
      return c.toDataURL('image/png')
    })
    thumbs.set(key, p)
    p.catch(() => thumbs.delete(key))
  }
  return p
}

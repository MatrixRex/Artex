/** What every importer hands back, and how its shapes and grains become library images: grey (white is paint), a
 *  shape square and at most 512 px (centred on its own background), a grain GRAIN_PX square (so a grain scale of 1 is
 *  its tile at the size it came). */
import { GRAIN_PX, type BrushStyle } from '../brush'
import type { Gray } from '../brushImages'

export interface ImportedBrush {
  name: string
  style: Partial<BrushStyle>
  shape?: Gray
  grain?: Gray
  /** What could not be carried over. */
  notes: string[]
}

export interface Imported {
  /** The library set the brushes go in. */
  set: string
  brushes: ImportedBrush[]
  source: 'procreate' | 'photoshop'
}

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** A grey image as a canvas (grey RGB, opaque). */
function toCanvas(g: Gray) {
  const c = canvas(g.w, g.h)
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(g.w, g.h)
  for (let i = 0; i < g.data.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g.data[i]
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return c
}

function fromCanvas(c: HTMLCanvasElement): Gray {
  const px = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data
  const data = new Uint8Array(c.width * c.height)
  for (let i = 0; i < data.length; i++) data[i] = px[i * 4]
  return { w: c.width, h: c.height, data }
}

/** A picture file's grey (its luminance through its alpha). */
export async function grayOf(bytes: Uint8Array): Promise<Gray> {
  const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]))
  const c = canvas(bmp.width, bmp.height)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bmp, 0, 0)
  bmp.close()
  const px = ctx.getImageData(0, 0, c.width, c.height).data
  const data = new Uint8Array(c.width * c.height)
  for (let i = 0; i < data.length; i++) data[i] = Math.round(((px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) * px[i * 4 + 3]) / 255)
  return { w: c.width, h: c.height, data }
}

/** Mirror a grey image (Photoshop's fixed flips are baked into the shape). */
export function flip(g: Gray, x: boolean, y: boolean): Gray {
  if (!x && !y) return g
  const data = new Uint8Array(g.data.length)
  for (let j = 0; j < g.h; j++)
    for (let i = 0; i < g.w; i++) data[j * g.w + i] = g.data[(y ? g.h - 1 - j : j) * g.w + (x ? g.w - 1 - i : i)]
  return { ...g, data }
}

/** A shape: square (centred, the rest left empty) and at most 512 px. */
export function squareShape(g: Gray): Gray {
  const side = Math.max(g.w, g.h)
  const out = Math.min(512, side)
  const c = canvas(out, out)
  const ctx = c.getContext('2d')!
  ctx.fillStyle = 'black' // ui-allow: a canvas fill, not UI
  ctx.fillRect(0, 0, out, out)
  const k = out / side
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(toCanvas(g), ((side - g.w) / 2) * k, ((side - g.h) / 2) * k, g.w * k, g.h * k)
  return fromCanvas(c)
}

/** A grain: GRAIN_PX square (a tile stays a tile). */
export function squareGrain(g: Gray): Gray {
  if (g.w === GRAIN_PX && g.h === GRAIN_PX) return g
  const c = canvas(GRAIN_PX, GRAIN_PX)
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(toCanvas(g), 0, 0, GRAIN_PX, GRAIN_PX)
  return fromCanvas(c)
}

/** A grey image as a PNG. */
export function pngOf(g: Gray): Promise<Blob> {
  return new Promise((ok, fail) => toCanvas(g).toBlob((b) => (b ? ok(b) : fail(new Error('Could not keep a brush image'))), 'image/png'))
}

/** Packbits rows (Photoshop's RLE): `rows` counts first (2 bytes each, or 4 in big documents), then the rows. */
export function unpackRows(v: DataView, at: number, width: number, height: number, countSize = 2): { data: Uint8Array; end: number } {
  const counts: number[] = []
  for (let i = 0; i < height; i++) {
    counts.push(countSize === 4 ? v.getUint32(at) : v.getUint16(at))
    at += countSize
  }
  const data = new Uint8Array(width * height)
  for (let row = 0; row < height; row++) {
    let o = row * width
    const stop = at + counts[row]
    const rowEnd = o + width
    while (at < stop) {
      let n = v.getInt8(at++)
      if (n === -128) continue
      if (n < 0) {
        n = -n + 1
        const c = v.getUint8(at++)
        for (let k = 0; k < n && o < rowEnd; k++) data[o++] = c
      } else {
        for (let k = 0; k <= n; k++) {
          const c = v.getUint8(at++)
          if (o < rowEnd) data[o++] = c
        }
      }
    }
    at = stop
  }
  return { data, end: at }
}

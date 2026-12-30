import sharp from 'sharp'
import type { Box, ImageEffects } from '@studio/core'

/** Apply live image processing effects (non-destructive on the board, baked in on export). */
export function processImage(input: string | Buffer | sharp.Sharp, effects?: ImageEffects | null): sharp.Sharp {
  let img = typeof input === 'string' || Buffer.isBuffer(input) ? sharp(input) : input
  if (effects?.bw) img = img.grayscale()
  return img
}

/** Crop a 0-1 top-left box (grown by `pad` of the image size) out of an image file as PNG. */
export async function cropBox(file: string, box: Box, pad = 0.04): Promise<Buffer> {
  const img = sharp(file)
  const { width: W = 0, height: H = 0 } = await img.metadata()
  const [x0, y0, x1, y1] = box
  const left = Math.max(0, Math.floor((x0 - pad) * W))
  const top = Math.max(0, Math.floor((y0 - pad) * H))
  const right = Math.min(W, Math.ceil((x1 + pad) * W))
  const bottom = Math.min(H, Math.ceil((y1 + pad) * H))
  return img
    .extract({ left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) })
    .png()
    .toBuffer()
}

export function decodeDataUrl(s: string): Buffer {
  return Buffer.from(String(s).split(',', 2).at(-1) ?? '', 'base64')
}

/** Pick the image model's closest generation size for an aspect ratio. */
export function sizeForRatio(r: number): '1536x1024' | '1024x1536' | '1024x1024' {
  return r > 1.2 ? '1536x1024' : r < 0.83 ? '1024x1536' : '1024x1024'
}

/** Bring an image to an aspect ratio: crop the centre (scenes) or trim transparent margins before padding (isolated subjects). */
export async function fitAspect(png: Buffer, ratio: number, mode: 'crop' | 'pad'): Promise<Buffer> {
  const img = sharp(png)
  const { width: w = 0, height: h = 0 } = await img.metadata()
  if (!w || !h || Math.abs(w / h - ratio) < 0.02) return png
  if (mode === 'crop') {
    const cw = w / h > ratio ? Math.round(h * ratio) : w
    const ch = w / h > ratio ? h : Math.round(w / ratio)
    return img.extract({ left: Math.round((w - cw) / 2), top: Math.round((h - ch) / 2), width: cw, height: ch }).png().toBuffer()
  }
  const { data: alpha, info } = await sharp(png).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true })
  const aw = info.width, ah = info.height
  let x0 = aw, x1 = -1, y0 = ah, y1 = -1
  for (let y = 0; y < ah; y++) {
    for (let x = 0; x < aw; x++) {
      if (alpha[y * aw + x] > 8) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  const margin = Math.round(Math.max(aw, ah) * 0.02)
  if (aw / ah > ratio) {
    const cw = Math.round(ah * ratio)
    const minW = x1 >= x0 ? Math.ceil(2 * (Math.max(aw / 2 - x0, x1 + 1 - aw / 2) + margin)) : aw
    const keepW = Math.max(cw, Math.min(aw, minW))
    const cropped = keepW < aw
      ? await sharp(png).extract({ left: Math.round((aw - keepW) / 2), top: 0, width: keepW, height: ah }).png().toBuffer()
      : png
    if (keepW === cw) return cropped
    const dh = Math.max(0, Math.round(keepW / ratio) - ah)
    return sharp(cropped)
      .ensureAlpha()
      .extend({ left: 0, right: 0, top: Math.floor(dh / 2), bottom: Math.ceil(dh / 2), background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer()
  }
  const ch = Math.round(aw / ratio)
  const minH = y1 >= y0 ? Math.ceil(2 * (Math.max(ah / 2 - y0, y1 + 1 - ah / 2) + margin)) : ah
  const keepH = Math.max(ch, Math.min(ah, minH))
  const cropped = keepH < ah
    ? await sharp(png).extract({ left: 0, top: Math.round((ah - keepH) / 2), width: aw, height: keepH }).png().toBuffer()
    : png
  if (keepH === ch) return cropped
  const dw = Math.max(0, Math.round(keepH * ratio) - aw)
  return sharp(cropped)
    .ensureAlpha()
    .extend({ left: Math.floor(dw / 2), right: Math.ceil(dw / 2), top: 0, bottom: 0, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer()
}

/** True when an image has real transparency (an isolated subject), not just an unused alpha channel. */
/** How well opposite edges meet: the step across each wrap-around seam compared with the biggest steps between
 *  neighbouring rows / columns inside the image (their 98th percentile), so a pattern's own lines (grout, planks) do
 *  not count as seams. At or under 1 the seam is no harder than lines the picture already has. */
export async function seamScore(input: string | Buffer) {
  const { data: d, info } = await sharp(input).resize(512, 512, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height
  const px = (x: number, y: number) => (y * w + x) * 3
  const diff = (a: number, b: number) => (Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2])) / 3
  const col = (x0: number, x1: number) => {
    let s = 0
    for (let y = 0; y < h; y++) s += diff(px(x0, y), px(x1, y))
    return s / h
  }
  const row = (y0: number, y1: number) => {
    let s = 0
    for (let x = 0; x < w; x++) s += diff(px(x, y0), px(x, y1))
    return s / w
  }
  const p98 = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(0.98 * (v.length - 1))]
  const inX = p98(Array.from({ length: w - 1 }, (_, x) => col(x, x + 1)))
  const inY = p98(Array.from({ length: h - 1 }, (_, y) => row(y, y + 1)))
  return { x: col(w - 1, 0) / Math.max(0.5, inX), y: row(h - 1, 0) / Math.max(0.5, inY) }
}

/** Seams that would show when tiled (the Tile preview's "visible"). */
export const SEAM_VISIBLE = 1.2

/** Whether a picture has a real clear area (at least 0.5% of it mostly clear), not just a few soft pixels: an edit's
 *  feathered paste or an exporter's edge row leaves those on an opaque picture, and a "transparent" ask on one makes
 *  the model draw on a clear background that then cuts holes in it. */
export async function isTransparent(file: string | Buffer) {
  const s = await sharp(file).stats()
  if (s.channels.length !== 4 || s.channels[3].min >= 128) return false
  const a = await sharp(file).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).extractChannel(3).raw().toBuffer()
  let clear = 0
  for (const v of a) if (v < 128) clear++
  return clear >= a.length * 0.005
}

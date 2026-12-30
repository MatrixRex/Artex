/** What the studio does itself when a model can't: a masked edit from a tinted guide picture, transparency from a flat
 *  key colour, and the asked aspect ratio. */
import sharp from 'sharp'
import type { Caps } from '@studio/core'
import { imageBytes, type ImageInput, type ImageReply, type ImageRequest } from './driver.ts'
import { fitAspect } from '../imaging.ts'

const KEY = { r: 255, g: 0, b: 255 }
const TINT = { r: 0, g: 255, b: 255 }

/** `image` with the area the mask lets change (its clear pixels) tinted. */
async function tinted(image: ImageInput, mask: ImageInput): Promise<Buffer> {
  const base = sharp(imageBytes(image).data).ensureAlpha()
  const { width = 0, height = 0 } = await base.metadata()
  const a = await sharp(imageBytes(mask).data).resize(width, height, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer()
  const over = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) over.set([TINT.r, TINT.g, TINT.b, Math.round((255 - a[i]!) * 0.55)], i * 4)
  return base.composite([{ input: over, raw: { width, height, channels: 4 } }]).png().toBuffer()
}

/** Make the flat key colour around a picture clear. The colour is read from the border, as a model rarely paints it
 *  exactly; a picture without it comes back unchanged. */
export async function keyOut(png: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  const edge: number[][] = [[], [], []]
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x += y === 0 || y === h - 1 ? 1 : Math.max(1, w - 1))
      for (let c = 0; c < 3; c++) edge[c]!.push(data[(y * w + x) * 4 + c]!)
  const key = edge.map((v) => v.sort((a, b) => a - b)[v.length >> 1]!)
  if (Math.hypot(key[0]! - KEY.r, key[1]! - KEY.g, key[2]! - KEY.b) > 120) return png
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.hypot(data[i]! - key[0]!, data[i + 1]! - key[1]!, data[i + 2]! - key[2]!)
    const t = Math.max(0, Math.min(1, (d - 40) / 100))
    if (t === 1) continue
    data[i + 3] = Math.round(data[i + 3]! * t)
    // Take the key's own share out of a soft edge's colour.
    if (t > 0) for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, Math.round((data[i + c]! - key[c]! * (1 - t)) / t)))
  }
  return sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}

/** Run `draw` with what `caps` allows and repair the result. */
export async function withFallbacks(caps: Caps, req: ImageRequest, draw: (req: ImageRequest) => Promise<ImageReply>): Promise<ImageReply> {
  const approximate: NonNullable<ImageReply['approximate']> = []
  let { prompt, images, mask, transparent, opaque } = req
  const max = caps.maxRefs
  if (mask && !caps.mask && images.length && max > 0) {
    const guide = { data: await tinted(images[0]!, mask) }
    if (max === 1) {
      images = [guide]
      prompt += '\n\nThe area to change is tinted cyan in the attached picture. Change only that area, and leave no tint in the result.'
    } else {
      images = [...images.slice(0, max - 1), guide]
      prompt += '\n\nThe last attached picture is a guide: image 1 with the area to change tinted cyan. Change only that area of image 1; do not draw the tint.'
    }
    mask = undefined
    approximate.push('mask')
  }
  images = images.slice(0, max)
  if (transparent && !caps.transparent) {
    images = await Promise.all(images.map(async (i) => ({ data: await sharp(imageBytes(i).data).flatten({ background: KEY }).png().toBuffer() })))
    prompt += '\n\nDraw it on a perfectly flat, solid pure magenta (#FF00FF) background that reaches every edge: no shadow, gradient or texture on the background, and no magenta on the subject.'
    transparent = false
    opaque = true
    approximate.push('transparent')
  }
  const reply = await draw({ ...req, prompt, images, mask, transparent, opaque })
  let png = reply.png
  if (approximate.includes('transparent')) png = await keyOut(png)
  if (caps.size !== 'exact' && req.size) {
    const [w, h] = req.size.split('x').map(Number)
    if (w && h) png = await fitAspect(png, w / h, req.transparent ? 'pad' : 'crop')
  }
  return { ...reply, png, ...(approximate.length ? { approximate } : {}) }
}

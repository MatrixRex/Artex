/** A picture of a project's canvas for the home grid: frames and cards (their current image) where they sit on the board.
 * Made on request and kept as preview.webp until the board changes (its revision).
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { toBoard } from './board.ts'
import { decodeDataUrl } from './imaging.ts'
import { NotFound, type Project } from './project.ts'

const W = 640
const H = 400
const PAD = 24
const LABEL_H = 30
const MAX_CARDS = 300

const making = new Map<string, Promise<string>>()

/** Path of the project's preview, made now if the board changed since the last one; '' for an empty board. */
export function projectPreview(p: Project): Promise<string> {
  const key = `${p.id}:${p.rev}`
  let job = making.get(key)
  if (!job) {
    job = make(p).finally(() => making.delete(key))
    making.set(key, job)
  }
  return job
}

async function make(p: Project): Promise<string> {
  const out = p.cache('preview.webp')
  const board = toBoard(p)
  if (p.meta('preview_rev', -1) === board.rev && fs.existsSync(out)) return out
  const items = [...board.frames, ...board.stacks]
  if (!items.length) return ''
  const x0 = Math.min(...items.map((r) => r.x))
  const y0 = Math.min(...items.map((r) => r.y))
  const bw = Math.max(...items.map((r) => r.x + r.w)) - x0
  const bh = Math.max(...items.map((r) => r.y + r.h)) - y0
  const s = Math.min((W - PAD * 2) / bw, (H - PAD * 2) / bh, 0.6)
  const ox = (W - bw * s) / 2 - x0 * s
  const oy = (H - bh * s) / 2 - y0 * s
  const box = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x * s + ox, y: r.y * s + oy, w: r.w * s, h: r.h * s })

  const rects: string[] = []
  for (const f of board.frames) {
    const b = box(f)
    rects.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="3" fill="#18181b" fill-opacity="0.6" stroke="#3f3f46" stroke-width="1"/>`)
  }
  const cards = board.stacks.slice(0, MAX_CARDS)
  const r = Math.max(1, 10 * s)
  for (const c of cards) {
    const b = box(c)
    rects.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${r}" fill="#18181b" stroke="#27272a" stroke-width="1"/>`)
  }
  const layers = await Promise.all(
    cards.map(async (c) => {
      const b = box({ ...c, h: c.h - LABEL_H })
      const w = Math.round(b.w)
      const h = Math.round(b.h)
      if (w < 2 || h < 2) return null
      try {
        let src: sharp.Sharp | null = null
        const img = c.image && p.image(c.image.id)
        if (img) src = sharp(await p.ensureThumb(img))
        else if (c.box?.file && c.box.w) {
          // No image of its own yet: the card shows its crop of the source.
          const [x0, y0, x1, y1] = c.box.rect.split(',').map(Number)
          const { w: sw, h: sh } = c.box
          const left = Math.max(0, Math.round(x0 * sw))
          const top = Math.max(0, Math.round(y0 * sh))
          const width = Math.min(sw - left, Math.round((x1 - x0) * sw))
          const height = Math.min(sh - top, Math.round((y1 - y0) * sh))
          const file = p.abs(c.box.file)
          if (file && width > 0 && height > 0) src = sharp(file).extract({ left, top, width, height })
        }
        if (!src) return null
        const input = await src.resize(w, h, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
        return { input, left: Math.round(b.x), top: Math.round(b.y) }
      } catch {
        return null
      }
    }),
  )
  const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#0f0f11"/>${rects.join('')}</svg>`
  const inside = layers.filter((l): l is NonNullable<typeof l> => !!l && l.left >= 0 && l.top >= 0 && l.left < W && l.top < H)
  const buf = await sharp(Buffer.from(base)).composite(inside).webp({ quality: 80 }).toBuffer()
  fs.writeFileSync(out, buf)
  p.setMeta('preview_rev', board.rev)
  return out
}

// -- project image ------------------------------------------------------------
// A picture the artist picked for the project (a card's image or an uploaded file): shown on the home grid instead of
// the canvas preview, filling the card.

const COVER = 'cover.webp'

export function coverFile(p: Project) {
  const file = path.join(p.folder, COVER)
  return p.meta('cover', 0) && fs.existsSync(file) ? file : ''
}

export async function setCover(p: Project, src: { image?: string; data?: string }) {
  let input: string | Buffer
  if (src.image) {
    const img = p.image(src.image)
    if (!img) throw new NotFound('No such image')
    input = p.imagePath(img)
  } else if (src.data) input = decodeDataUrl(src.data)
  else throw new Error('Pick an image')
  const file = path.join(p.folder, COVER)
  const tmp = `${file}.tmp`
  await sharp(input).rotate().resize(1280, 1280, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toFile(tmp)
  fs.renameSync(tmp, file)
  p.setMeta('cover', Date.now())
  p.setMeta('cover_image', src.image ?? '')
  p.touch()
}

export function clearCover(p: Project) {
  fs.rmSync(path.join(p.folder, COVER), { force: true })
  p.setMeta('cover', 0)
  p.setMeta('cover_image', '')
  p.touch()
}

/** A version's own crop: double-click a card showing a version to crop that version's picture, again and again, without
 *  touching the card's other versions (an asset with no picture yet edits its box on the source instead). The crop is
 *  cut to a new file (images/<id>.c<n>.png) and the version points at it, so everything that reads the version (edits,
 *  exports) gets the cropped picture; params.crop keeps the uncropped file to crop from next time. Nothing is
 *  lost: the version's paint layers stay at the uncropped size (paint.ts), and the crop is a window over them. */
import path from 'node:path'
import fs from 'node:fs'
import sharp from 'sharp'
import type { Box } from '@studio/core'
import type { Project } from './project.ts'

/** What a cropped version was cut from: the uncropped file and size, the box on it, and which crop this is. */
export interface VersionCrop {
  file: string
  w: number
  h: number
  box: string
  n: number
  /** Where the cut starts on the uncropped file, in pixels (older crops: worked out from the box). */
  at?: [number, number]
}

export const cropOfImage = (params: Record<string, unknown>) => params.crop as VersionCrop | undefined

/** Where a crop's cut starts on the uncropped file, in pixels. */
export function cropAt(c: VersionCrop): [number, number] {
  if (c.at) return c.at
  const b = c.box.split(',').map(Number)
  return [Math.round(Math.min(b[0], b[2]) * c.w), Math.round(Math.min(b[1], b[3]) * c.h)]
}

export async function cropVersion(p: Project, stack: string, image: string, box: Box) {
  const s = p.stack(stack)
  const img = p.image(image)
  if (!s || !img || img.stack !== stack) throw new Error('That version is not in this card')
  if (s.busy) throw new Error('This card is busy')
  const prev = cropOfImage(img.params)
  const orig = prev ?? { file: img.file, w: img.w, h: img.h }
  const [x0, y0, x1, y1] = box.map((v) => Math.max(0, Math.min(1, Number(v))))
  const { crop: _, ...rest } = img.params
  // The whole picture: back to the uncropped file.
  if (x0 < 1e-3 && y0 < 1e-3 && x1 > 1 - 1e-3 && y1 > 1 - 1e-3) {
    if (!prev) return
    p.setImageFile(img.id, orig.file, orig.w, orig.h, rest)
  } else {
    const left = Math.round(Math.min(x0, x1) * orig.w), top = Math.round(Math.min(y0, y1) * orig.h)
    const width = Math.min(orig.w - left, Math.max(8, Math.round(Math.abs(x1 - x0) * orig.w)))
    const height = Math.min(orig.h - top, Math.max(8, Math.round(Math.abs(y1 - y0) * orig.h)))
    const n = Date.now() // never reused, so a file once written is never overwritten
    const file = `images/${img.id}.c${n}.png`
    await sharp(path.join(p.folder, orig.file)).extract({ left, top, width, height }).png().toFile(path.join(p.folder, file))
    const crop: VersionCrop = { file: orig.file, w: orig.w, h: orig.h, box: [x0, y0, x1, y1].map((v) => v.toFixed(4)).join(','), n, at: [left, top] }
    p.setImageFile(img.id, file, width, height, { ...rest, crop })
  }
  // The crop before this one is no longer anyone's (a branch copies the file name, so keep it if one uses it).
  const old = prev && `images/${img.id}.c${prev.n}.png`
  if (old && !p.imageByFile(old)) fs.rmSync(path.join(p.folder, old), { force: true })
  const now = p.image(img.id)!
  await p.ensureThumb(now).catch((e) => console.log(`[crop] thumbnail failed: ${(e as Error).message}`))
  p.touch()
}

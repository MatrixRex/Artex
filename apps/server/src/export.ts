/** Export cards (zip of originals, contact sheet) and purge images nothing refers to any more. */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { hasImageEffects } from '@studio/core'
import { processImage } from './imaging.ts'
import type { Project } from './project.ts'
import { removePaint } from './paint.ts'

// -- zip (stored, no compression: the images are already compressed) -------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(f.data.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, f.data)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(f.data.length, 20)
    cd.writeUInt32LE(f.data.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, name)
    offset += 30 + name.length + f.data.length
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cdSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...central, end])
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'image'

type Format = 'png' | 'webp' | 'jpg'

/** The pictures of cards to export, named after their labels (names unique, ignoring case); with allVersions every
 *  version. */
export function exportPlan(p: Project, stackIds: string[], allVersions = false, format?: Format) {
  const used = new Set<string>()
  const out: { name: string; image: string }[] = []
  for (const id of stackIds) {
    const s = p.stack(id)
    if (!s) continue
    const images = allVersions ? p.stackImages(id) : s.active_image ? [p.image(s.active_image)!] : []
    const title = s.label || (s.active_image ? p.image(s.active_image)?.prompt : '') || s.id
    for (const [i, img] of images.entries()) {
      let name = `${safe(title)}${allVersions ? `_v${i + 1}` : ''}${format ? `.${format}` : path.extname(img.file)}`
      for (let n = 2; used.has(name.toLowerCase()); n++) name = name.replace(/(_\d+)?(\.\w+)$/, `_${n}$2`)
      used.add(name.toLowerCase())
      out.push({ name, image: img.id })
    }
  }
  if (!out.length) throw new Error('Nothing to export')
  return out
}

/** An image's file as made, or converted to `format` (a JPG gets a white background), with any live effects applied. */
export async function exportData(p: Project, imageId: string, format?: Format) {
  const img = p.image(imageId)
  if (!img) throw new Error('That picture is gone')
  const file = p.imagePath(img)
  const effects = img.stack ? p.stack(img.stack)?.data.effects : undefined
  if (!format && !hasImageEffects(effects)) return fs.readFileSync(file)
  const out = processImage(file, effects)
  return format === 'jpg' ? await out.flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer()
    : format === 'webp' ? await out.webp({ quality: 92 }).toBuffer()
    : format === 'png' ? await out.png().toBuffer()
    : await out.toBuffer()
}

/** The pictures of cards in a zip (see exportPlan). */
export async function exportZip(p: Project, stackIds: string[], allVersions = false, format?: Format) {
  const files = []
  for (const f of exportPlan(p, stackIds, allVersions, format)) files.push({ name: f.name, data: await exportData(p, f.image, format) })
  return zip(files)
}

/** One PNG with every card in a grid and its label under it (for sharing or review). */
export async function contactSheet(p: Project, stackIds: string[], cell = 360) {
  const cards = stackIds.map((id) => p.stack(id)).filter((s) => s?.active_image)
  if (!cards.length) throw new Error('Nothing to export')
  const cols = Math.min(6, Math.ceil(Math.sqrt(cards.length * 1.4)))
  const rows = Math.ceil(cards.length / cols)
  const label = 34, pad = 16
  const W = cols * (cell + pad) + pad, H = rows * (cell + label + pad) + pad
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const tiles = await Promise.all(
    cards.map(async (s, i) => {
      const img = await processImage(p.imagePath(s!.active_image), s!.data.effects).resize(cell, cell, { fit: 'contain', background: { r: 39, g: 39, b: 42, alpha: 1 } }).flatten({ background: '#27272a' }).png().toBuffer()
      const x = pad + (i % cols) * (cell + pad), y = pad + Math.floor(i / cols) * (cell + label + pad)
      const text = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${cell}" height="${label}"><text x="4" y="22" font-family="Segoe UI, Arial" font-size="16" fill="#e4e4e7">${esc((s!.label || p.image(s!.active_image)?.prompt || s!.id).slice(0, 40))}</text></svg>`,
      )
      return [{ input: img, left: x, top: y }, { input: text, left: x, top: y + cell }]
    }),
  )
  return sharp({ create: { width: W, height: H, channels: 3, background: '#18181b' } }).composite(tiles.flat()).png().toBuffer()
}

// -- purge -------------------------------------------------------------------

/** Images that nothing uses: not a version of any card, not a parent of a kept image, not the concept,
 *  not the source of a card's box. Hidden (deleted) cards count as gone. */
export function purgeCandidates(p: Project) {
  const keep = new Set<string>()
  const add = (id: string) => {
    if (!id || keep.has(id)) return
    keep.add(id)
    const img = p.image(id)
    for (const parent of img?.parents ?? []) add(parent)
  }
  for (const s of p.stacks()) {
    for (const img of p.stackImages(s.id)) add(img.id)
    add(s.data.box?.image ?? '')
  }
  add(p.meta('concept_image', ''))
  const all = p.db.prepare('SELECT id, file FROM images').all() as { id: string; file: string }[]
  // Files can be shared (branches); a file stays while any kept image uses it.
  const keptFiles = new Set(all.filter((r) => keep.has(r.id)).map((r) => r.file))
  const gone = all.filter((r) => !keep.has(r.id))
  const files = [...new Set(gone.map((r) => r.file))].filter((f) => !keptFiles.has(f))
  const bytes = files.reduce((a, f) => a + (fs.statSync(p.abs(f), { throwIfNoEntry: false })?.size ?? 0), 0)
  return { images: gone.map((r) => r.id), files, bytes }
}

export function purge(p: Project) {
  const c = purgeCandidates(p)
  const hidden = p.stacks({ hidden: true }).filter((s) => s.hidden).map((s) => s.id)
  for (const f of c.files) {
    for (const full of [p.abs(f), p.abs(`thumbs/${path.basename(f).replace(/\.\w+$/, '')}.webp`)]) if (full && fs.existsSync(full)) fs.rmSync(full)
  }
  // A version's media files (a vector's document and SVG) go with it.
  for (const id of c.images) {
    for (const f of Object.values(p.image(id)?.media?.files ?? {})) {
      const full = typeof f === 'string' ? p.abs(f) : ''
      if (full && fs.existsSync(full)) fs.rmSync(full)
    }
  }
  // So do the paint layers painted on it.
  for (const id of c.images) removePaint(p, id)
  const del = p.db.prepare('DELETE FROM images WHERE id = ?')
  for (const id of c.images) del.run(id)
  // Thumbnails are named by image id; drop the ones whose image row is gone.
  for (const id of c.images) {
    const t = p.abs(`thumbs/${id}.webp`)
    if (t && fs.existsSync(t)) fs.rmSync(t)
  }
  p.deleteStacks(hidden)
  p.touch()
  return { images: c.images.length, files: c.files.length, bytes: c.bytes, cards: hidden.length }
}

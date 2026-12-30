/** Video cards (docs/card-system.md §3.5): a version is a video file (media.files.video) with a poster the browser took
 *  from it (the version's file). There is no ffmpeg here: the browser reads the video (<video> + canvas) and sends the
 *  poster, a frame, or frames packed into a sheet. Import (a dropped .mp4 / .webm, also into an empty card), Set poster
 *  (a new version: same video, new poster), the in / out range (a setting of the version), Extract frame (a new image
 *  card from it) and Extract frames (a new animation card from it). */
import fs from 'node:fs'
import path from 'node:path'
import { animMedia, cleanGrid, videoMeta, type AnimGrid, type VideoMeta } from '@studio/core'
import { placeBeside, placeLoose, versionCardSize } from './layout.ts'
import { newId, type Project, type StackRow } from './project.ts'
import { fillKind, isEmpty } from './emptyCard.ts'

const MAX = 1024 * 1024 * 1024
const EXT: Record<string, string> = { 'video/mp4': '.mp4', 'video/webm': '.webm' }

/** The extension for an uploaded video (by type, else by name). */
export function videoExt(type: string, name: string) {
  const e = EXT[type] ?? path.extname(name).toLowerCase()
  if (e !== '.mp4' && e !== '.webm') throw new Error('Only .mp4 and .webm videos can be imported')
  return e
}

const cleanMeta = (m: Partial<VideoMeta>): VideoMeta => {
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d)
  const out: VideoMeta = { duration: num(m.duration, 0), fps: Math.max(1, Math.min(240, num(m.fps, 30))), w: Math.round(num(m.w, 0)), h: Math.round(num(m.h, 0)) }
  if (m.poster != null) out.poster = Math.min(out.duration, num(m.poster, 0))
  if (m.in != null) out.in = Math.min(out.duration, num(m.in, 0))
  if (m.out != null) out.out = Math.min(out.duration, num(m.out, out.duration))
  return out
}

/** A dropped video: a new video card (or an empty card filled), the poster from the browser. */
export async function importVideo(p: Project, f: { video: Buffer; ext: string; name: string; poster: Buffer; meta: Partial<VideoMeta> }, o: { at?: { x: number; y: number }; into?: string } = {}) {
  if (f.video.length > MAX) throw new Error('That video is too large (over 1 GB)')
  const file = `images/${newId()}${f.ext}`
  fs.writeFileSync(path.join(p.folder, file), f.video)
  const meta = cleanMeta({ ...f.meta, poster: f.meta.poster ?? 0 })
  const name = f.name.replace(/\.[^.]+$/, '') || 'video'
  const into = o.into ? p.stack(o.into) : null
  const s: StackRow = isEmpty(into) ? into : p.insertStack(name, { kind: 'video', label: name })
  const img = await p.addImage({ data: f.poster, op: 'import', stack: s.id, params: { name: f.name }, media: { type: 'video', files: { video: file }, meta: { ...meta } } })
  const size = versionCardSize(img)
  if (isEmpty(into)) {
    fillKind(p, into, 'video')
    const cx = (into.x ?? 0) + (into.w ?? size.w) / 2
    const cy = (into.y ?? 0) + (into.h ?? size.h) / 2
    p.updateStack(s.id, { active_image: img.id, ...size, x: Math.round(cx - size.w / 2), y: Math.round(cy - size.h / 2), ...(into.label && into.label !== 'Card' ? {} : { label: name }) })
  } else {
    p.updateStack(s.id, { active_image: img.id })
    placeLoose(p, [{ id: s.id, ...size }], o.at && { x: o.at.x - size.w / 2, y: o.at.y - size.h / 2 })
  }
  p.touch()
  return s.id
}

function current(p: Project, stack: string) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  const meta = videoMeta(img?.media)
  if (!s || !img || !meta) throw new Error('Not a video card')
  return { s, img, meta }
}

/** Set poster: a new version with the same video and the frame at `time` as its poster. */
export async function setVideoPoster(p: Project, stack: string, poster: Buffer, time: number) {
  const { img, meta } = current(p, stack)
  const v = await p.addImage({ data: poster, op: 'poster', stack, parents: [img.id], prompt: `Poster at ${time.toFixed(2)} s`, media: { ...img.media!, meta: { ...cleanMeta({ ...meta, poster: time }) } } })
  p.updateStack(stack, { active_image: v.id })
  p.touch()
  return v.id
}

/** The in / out range of the version shown (Extract frames uses it). */
export function setVideoRange(p: Project, stack: string, range: { in?: number | null; out?: number | null }) {
  const { img, meta } = current(p, stack)
  const next: Partial<VideoMeta> = { ...meta }
  if (range.in === null) delete next.in
  else if (range.in != null) next.in = range.in
  if (range.out === null) delete next.out
  else if (range.out != null) next.out = range.out
  const m = cleanMeta(next)
  if (m.in != null && m.out != null && m.out < m.in) [m.in, m.out] = [m.out, m.in]
  p.setMedia(img.id, { ...img.media!, meta: { ...m } })
  p.touch()
  return m
}

/** Extract frame: a new image card beside the video with the frame at `time` (from the video). */
export async function extractVideoFrame(p: Project, stack: string, png: Buffer, time: number) {
  const { s, img } = current(p, stack)
  const n = p.insertStack(`${s.label || s.id} frame`, { kind: 'image', label: `${s.label || 'Video'} · ${time.toFixed(2)} s`, origin: s.id })
  const v = await p.addImage({ data: png, op: 'extract', stack: n.id, parents: [img.id], prompt: `Frame at ${time.toFixed(2)} s`, params: { time } })
  p.updateStack(n.id, { active_image: v.id })
  placeBeside(p, s.id, [{ id: n.id, ...versionCardSize(v) }])
  p.touch()
  return n.id
}

/** Extract frames: a new animation card beside the video from frames the browser took between in and out, packed in
 *  a sheet with this grid. */
export async function extractVideoFrames(p: Project, stack: string, sheet: Buffer, grid: Partial<AnimGrid>, range: { from: number; to: number }) {
  const { s, img } = current(p, stack)
  const g = cleanGrid(grid)
  const n = p.insertStack(`${s.label || s.id} frames`, { kind: 'animation', label: `${s.label || 'Video'} · frames`, origin: s.id })
  const v = await p.addImage({
    data: sheet, op: 'extract', stack: n.id, parents: [img.id], prompt: `Frames ${range.from.toFixed(2)}–${range.to.toFixed(2)} s at ${g.fps} fps`, params: { from: range.from, to: range.to },
    media: animMedia(g),
  })
  p.updateStack(n.id, { active_image: v.id })
  placeBeside(p, s.id, [{ id: n.id, ...versionCardSize(v) }])
  p.touch()
  return n.id
}

/** The video files of cards, named after them (one alone, several zipped). */
export function videoFiles(p: Project, stackIds: string[]) {
  const used = new Set<string>()
  const files: { name: string; data: Buffer }[] = []
  for (const id of stackIds) {
    const s = p.stack(id)
    const img = s?.active_image ? p.image(s.active_image) : null
    const file = img?.media?.type === 'video' ? img.media.files.video : ''
    if (!s || !file) continue
    const base = (s.label || s.id).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'video'
    let name = `${base}${path.extname(file)}`
    for (let k = 2; used.has(name); k++) name = `${base}_${k}${path.extname(file)}`
    used.add(name)
    files.push({ name, data: fs.readFileSync(path.join(p.folder, file)) })
  }
  if (!files.length) throw new Error('No video to export')
  return files
}

/** The browser's side of video cards (docs/card-system.md §1.2: no ffmpeg on the server): reading a video's length and
 *  size, seeking it, taking a frame as a PNG, and packing frames into a sprite sheet for Extract frames. */
import type { AnimGrid, VideoMeta } from '../lib/types'

/** Wait for an event on a video (or fail on its error, or after `ms`). */
function once(v: HTMLVideoElement, event: string, ms = 15000) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      v.removeEventListener(event, ok)
      v.removeEventListener('error', bad)
    }
    const ok = () => (done(), resolve())
    const bad = () => (done(), reject(new Error('The video could not be read')))
    const timer = setTimeout(() => (done(), reject(new Error('The video took too long to load'))), ms)
    v.addEventListener(event, ok)
    v.addEventListener('error', bad)
  })
}

/** A muted video element with its metadata loaded. */
export async function loadVideo(src: string) {
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.preload = 'auto'
  v.src = src
  if (v.readyState < 1) await once(v, 'loadedmetadata')
  // Recorded WebMs often have no duration in their header: seeking past the end makes the browser find it.
  if (!Number.isFinite(v.duration)) {
    const known = once(v, 'durationchange', 5000).catch(() => {})
    v.currentTime = 1e9
    await known
    if (Number.isFinite(v.duration)) await seek(v, 0)
  }
  return v
}

/** Seek to a time (seconds) and wait for the frame there. */
export async function seek(v: HTMLVideoElement, t: number) {
  const to = Math.max(0, Math.min(t, Math.max(0, (v.duration || 0) - 0.001)))
  if (Math.abs(v.currentTime - to) < 0.0005 && v.readyState >= 2) return
  const wait = once(v, 'seeked')
  v.currentTime = to
  await wait
}

/** The frame shown now, as a canvas (at the video's size, or scaled to fit `max` on its long side). */
export function frameCanvas(v: HTMLVideoElement, max = 0) {
  const w = v.videoWidth || 1
  const h = v.videoHeight || 1
  const k = max && Math.max(w, h) > max ? max / Math.max(w, h) : 1
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * k))
  c.height = Math.max(1, Math.round(h * k))
  c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
  return c
}

export const canvasBlob = (c: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture'))), 'image/png'))

export const isVideoFile = (f: File) => /^video\/(mp4|webm)$/.test(f.type) || /\.(mp4|webm)$/i.test(f.name)

/** A dropped video file: its poster (a frame near the start) and what the version keeps about it. */
export async function probeVideo(f: File) {
  const url = URL.createObjectURL(f)
  try {
    const v = await loadVideo(url)
    const duration = Number.isFinite(v.duration) ? v.duration : 0
    const at = Math.min(0.1, duration / 2)
    await seek(v, at)
    const poster = await canvasBlob(frameCanvas(v))
    const meta: VideoMeta = { duration, fps: 30, w: v.videoWidth, h: v.videoHeight, poster: at }
    v.removeAttribute('src')
    v.load()
    return { poster, meta }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The most frames Extract frames takes (a sheet stays a sensible size). */
export const MAX_FRAMES = 64

/** Frames from `from` to `to` (seconds) at `fps`, packed into a sheet (√n columns, each frame at most `cell` px on its
 *  long side). */
export async function framesSheet(src: string, from: number, to: number, fps: number, cell = 384) {
  const v = await loadVideo(src)
  try {
    const len = Math.max(0, to - from)
    const n = Math.max(1, Math.min(MAX_FRAMES, Math.floor(len * fps) + 1))
    const k = Math.min(1, cell / Math.max(v.videoWidth || 1, v.videoHeight || 1))
    const fw = Math.max(1, Math.round((v.videoWidth || 1) * k))
    const fh = Math.max(1, Math.round((v.videoHeight || 1) * k))
    const cols = Math.ceil(Math.sqrt(n))
    const rows = Math.ceil(n / cols)
    const sheet = document.createElement('canvas')
    sheet.width = cols * fw
    sheet.height = rows * fh
    const ctx = sheet.getContext('2d')!
    for (let i = 0; i < n; i++) {
      await seek(v, from + i / fps)
      ctx.drawImage(v, (i % cols) * fw, Math.floor(i / cols) * fh, fw, fh)
    }
    const grid: AnimGrid = { cols, rows, count: n, fps: Math.round(fps), loop: 'loop' }
    return { png: sheet.toDataURL('image/png'), grid }
  } finally {
    v.removeAttribute('src')
    v.load()
  }
}

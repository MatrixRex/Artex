/** Card pictures for the Leafer canvas, in tiers by how big the card is on screen:
 *  a flat colour when tiny, the 64 px mini, the 512 px thumbnail, then the full image. Pictures are fetched a few at a
 *  time, newest request first, and decoded off the main thread (createImageBitmap); decoded bitmaps are kept within
 *  strict byte budgets and off-screen full/thumb bitmaps are pruned back to disk (HTTP cache) when not in view. */
import { fileUrl } from '../lib/api'
import { CANVAS } from '../lib/palette'

export type Tier = 'block' | 'mini' | 'thumb' | 'full'

/** The card's longer side on screen (device px) → the tier worth drawing: a tier is used only up to its own size
 *  (mini 64 px, thumbnail 512 px), so a picture is never stretched. */
export function tierFor(screenSide: number): Tier {
  return screenSide < 14 ? 'block' : screenSide <= 64 ? 'mini' : screenSide <= 512 ? 'thumb' : 'full'
}

interface Entry {
  bmp: ImageBitmap | null
  bytes: number
  tier: Tier
  loading: boolean
  failed: boolean
  used: number
  waiters: Set<() => void>
}

const entries = new Map<string, Entry>()
const MB = 1024 * 1024
const BYTE_BUDGET: Record<Tier, number> = { block: 0, mini: 16 * MB, thumb: 48 * MB, full: 96 * MB }
const decodedBytes: Record<Tier, number> = { block: 0, mini: 0, thumb: 0, full: 0 }
/** Average colour per image id (from its mini), for the 'block' tier. */
const colors = new Map<string, string>()

const queue: { url: string; tier: Tier; id: string; gen: number }[] = []
let inFlight = 0
let gen = 0
const MAX_IN_FLIGHT = 6

/** The mini's file for an image whose thumbnail is `thumb` (thumbs/<id>.webp → minis/<id>.webp). */
export const miniOf = (thumb: string) => thumb.replace(/^thumbs\//, 'minis/')

function dropEntry(url: string, e: Entry) {
  if (e.bmp) {
    e.bmp.close()
    e.bmp = null
    decodedBytes[e.tier] = Math.max(0, decodedBytes[e.tier] - e.bytes)
    e.bytes = 0
  }
  entries.delete(url)
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    const job = queue.pop()! // newest first: what the view needs now
    const e = entries.get(job.url)
    if (job.gen !== gen || !e || e.bmp || !e.loading) continue
    inFlight++
    fetch(fileUrl(job.url))
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => createImageBitmap(b))
      .then((bmp) => {
        if (job.gen !== gen || entries.get(job.url) !== e) {
          bmp.close()
          return
        }
        e.bmp = bmp
        e.bytes = bmp.width * bmp.height * 4
        decodedBytes[job.tier] += e.bytes
        if (job.tier === 'mini' && !colors.has(job.id)) colors.set(job.id, average(bmp))
        evict(job.tier)
      })
      .catch(() => {
        if (job.gen === gen && entries.get(job.url) === e) e.failed = true
      })
      .finally(() => {
        e.loading = false
        inFlight--
        for (const w of e.waiters) w()
        e.waiters.clear()
        pump()
      })
  }
}

function average(bmp: ImageBitmap) {
  const c = new OffscreenCanvas(1, 1)
  const ctx = c.getContext('2d')!
  ctx.drawImage(bmp, 0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  return a < 8 ? CANVAS.block : `rgb(${r},${g},${b})`
}

function evict(tier: Tier) {
  if (decodedBytes[tier] <= BYTE_BUDGET[tier]) return
  const mine = [...entries].filter(([, e]) => e.bmp && e.tier === tier)
  if (mine.length <= 1) return
  mine.sort((a, b) => a[1].used - b[1].used)
  let remaining = mine.length
  for (const [url, e] of mine) {
    if (decodedBytes[tier] <= BYTE_BUDGET[tier] || remaining <= 1) break
    dropEntry(url, e)
    remaining--
  }
}

/** Close and drop decoded bitmaps in `tiers` that are not in `keepUrls` (e.g. off-screen cards). */
export function prunePictures(keepUrls: ReadonlySet<string>, tiers: readonly Tier[] = ['full', 'thumb']) {
  for (const [url, e] of entries) {
    if (!e.bmp || !tiers.includes(e.tier) || keepUrls.has(url)) continue
    dropEntry(url, e)
  }
}

/** Immediately close and drop cached bitmaps for specific URLs (e.g. deleted cards or replaced versions). */
export function evictUrls(urls: Iterable<string>) {
  for (const url of urls) {
    const e = entries.get(url)
    if (e) dropEntry(url, e)
  }
}

/** Release all cached bitmaps and queued requests (e.g. on project switch or canvas unmount). */
export function clearPictures() {
  gen++
  queue.length = 0
  for (const [url, e] of entries) dropEntry(url, e)
  colors.clear()
  decodedBytes.block = 0
  decodedBytes.mini = 0
  decodedBytes.thumb = 0
  decodedBytes.full = 0
}

/** Current decoded bitmap memory usage across tiers. */
export function pictureStats() {
  return {
    bytes: decodedBytes.mini + decodedBytes.thumb + decodedBytes.full,
    byTier: { ...decodedBytes },
    count: entries.size,
  }
}

/** The bitmap for `url` if it is decoded; otherwise asks for it and calls `ready` once it is. */
export function picture(url: string, tier: Tier, id: string, ready: () => void): ImageBitmap | null {
  let e = entries.get(url)
  if (!e) {
    e = { bmp: null, bytes: 0, tier, loading: false, failed: false, used: 0, waiters: new Set() }
    entries.set(url, e)
  }
  e.used = performance.now()
  if (e.bmp) return e.bmp
  if (e.failed) return null
  e.waiters.add(ready)
  if (!e.loading) {
    e.loading = true
    queue.push({ url, tier, id, gen })
    pump()
  }
  return null
}

/** A decoded bitmap only (no request): for drawing a lower tier while the wanted one loads. */
export function cached(url: string): ImageBitmap | null {
  const e = entries.get(url)
  if (e?.bmp) e.used = performance.now()
  return e?.bmp ?? null
}

/** The picture could not be fetched or decoded (the card then asks for the next tier up). */
export const failed = (url: string) => !!entries.get(url)?.failed

export const blockColor = (id: string) => colors.get(id) ?? null

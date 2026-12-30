import { useEffect, useState } from 'react'
import { Grid3x3, Loader2, Repeat, X } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import { imageEffectFilter } from '../lib/imageProcess'
import type { BoardStack } from '../lib/types'
import { attempt } from '../studio/store'
import { usePrompt } from '../studio/prompt'
import { useModal } from './useModal'
import { IconButton } from './ui'

/** How well opposite edges meet: the step across each wrap-around seam compared with the biggest steps between
 *  neighbouring rows / columns inside the image (same measure as the server's seamScore). */
export async function seamScore(url: string) {
  const img = new Image()
  img.src = url
  await img.decode()
  const k = Math.min(1, 512 / Math.max(img.width, img.height))
  const w = Math.max(2, Math.round(img.width * k)), h = Math.max(2, Math.round(img.height * k))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  const px = (x: number, y: number) => (y * w + x) * 4
  const diff = (a: number, b: number) => (Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2])) / 3
  const colStep = (x0: number, x1: number) => {
    let s = 0
    for (let y = 0; y < h; y++) s += diff(px(x0, y), px(x1, y))
    return s / h
  }
  const rowStep = (y0: number, y1: number) => {
    let s = 0
    for (let x = 0; x < w; x++) s += diff(px(x, y0), px(x, y1))
    return s / w
  }
  // Against the biggest steps inside (98th percentile), so a pattern's own lines (grout, planks) are not seams.
  const p98 = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(0.98 * (v.length - 1))]
  const inX = p98(Array.from({ length: w - 1 }, (_, x) => colStep(x, x + 1)))
  const inY = p98(Array.from({ length: h - 1 }, (_, y) => rowStep(y, y + 1)))
  return { x: colStep(w - 1, 0) / Math.max(0.5, inX), y: rowStep(h - 1, 0) / Math.max(0.5, inY) }
}

export const verdict = (r: number) => (r <= 1.2 ? { text: 'matches', ok: true } : { text: `visible (${r.toFixed(1)}× the strongest lines inside)`, ok: false })

/** The image repeated, to see whether it tiles: tile size, tile edges, and a measured verdict per seam. */
export function TilePreview({ stack, onClose }: { stack: BoardStack; onClose: () => void }) {
  const modal = useModal(onClose, { esc: false })
  const img = stack.image!
  const url = fileUrl(img.file)
  const [tile, setTile] = useState(256)
  const [edges, setEdges] = useState(false)
  const [score, setScore] = useState<{ x: number; y: number } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setScore(null)
    seamScore(url).then(setScore, () => setScore(null))
  }, [url])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])

  const th = (tile * img.h) / img.w
  const sx = score && verdict(score.x)
  const sy = score && verdict(score.y)

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) flex flex-col bg-canvas">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2">
        <Repeat className="size-4 text-fg-muted" />
        <span className="text-body font-semibold text-fg">Tile preview: {stack.label || 'image'}</span>
        <label className="flex items-center gap-2 text-callout text-fg-muted">
          Tile size
          <input type="range" min={48} max={1024} value={tile} onChange={(e) => setTile(Number(e.target.value))} />
          <span className="w-12 tabular-nums text-fg-faint">{tile} px</span>
        </label>
        <button className={clsx('chip', edges && 'chip-on')} onClick={() => setEdges((v) => !v)} title="Draw the tile edges">
          <Grid3x3 className="size-3.5" /> Tile edges
        </button>
        <span className="text-callout text-fg-faint" title="The step across each seam compared with the step between neighbouring pixels inside the image">
          {score ? (
            <>
              Left/right seam: <span className={sx!.ok ? 'text-success' : 'text-warn'}>{sx!.text}</span> · Top/bottom seam:{' '}
              <span className={sy!.ok ? 'text-success' : 'text-warn'}>{sy!.text}</span>
            </>
          ) : (
            'Measuring the seams…'
          )}
        </span>
        <button
          className="btn-ai ml-auto"
          disabled={busy || stack.busy}
          title="Shift the image by half a tile and repaint where the edges meet, so it tiles exactly (a new version)"
          onClick={async () => {
            setBusy(true)
            const d = usePrompt.getState().draft
            const ok = await attempt(() => api.edit({ stack: stack.id, kind: 'seamless', quality: d.quality, model: d.model || undefined }))
            setBusy(false)
            if (ok) onClose()
          }}
        >
          {busy || stack.busy ? <Loader2 className="size-3.5 animate-spin" /> : <Repeat className="size-3.5" />} Make seamless
        </button>
        <IconButton icon={X} label="Close (Esc)" onClick={onClose} />
      </div>
      <div
        className="min-h-0 flex-1"
        style={{
          backgroundImage: edges
            ? `linear-gradient(to right, color-mix(in oklab, var(--color-warn) 70%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklab, var(--color-warn) 70%, transparent) 1px, transparent 1px), url("${url}")`
            : `url("${url}")`,
          backgroundSize: edges ? `${tile}px ${th}px, ${tile}px ${th}px, ${tile}px ${th}px` : `${tile}px ${th}px`,
          backgroundRepeat: 'repeat',
          backgroundPosition: 'center',
          ...(stack.effects?.bw ? { filter: imageEffectFilter(stack.effects) } : {}),
        }}
      />
    </div>
  )
}

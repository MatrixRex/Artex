/** A card's crop, edited on the Leafer board (double-click the card): the whole uncropped picture shows around the
 *  card, with its paint layers, drag the box or its handles. A card showing a version crops that version alone (each
 *  version keeps its own crop, server versionCrop.ts); an asset with no picture yet edits its box on the source.
 *  Nothing is lost: the crop is a window over the picture and its layers, to move or widen again later. Saved when
 *  the crop ends (Done, Enter, another tool, or leaving Image edit; Esc drops it) as one undo step; the card then
 *  takes the new crop's shape. Drawn as an overlay in card coordinates scaled to the view. */
import { useEffect, useRef, useState } from 'react'
import { api, fileUrl } from '../lib/api'
import { boxStr, caps, parseBox, type BoardStack, type Box as BBox } from '../lib/types'
import { attempt, studio } from '../studio/store'
import { STRIP } from './card'
import type { History } from './history'
import type { CardPaint } from './paint/layers'

type Drag = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'
const clamp = (v: number) => Math.min(1, Math.max(0, v))

/** What a double-click crops: the version shown, or a box not drawn yet on its source (null: nothing to crop). */
export function cropTarget(s: BoardStack) {
  if (s.busy || !caps(s.kind).crop) return null
  const img = s.image
  if (img) {
    const c = img.crop
    return {
      file: c?.file ?? img.file, w: c?.w ?? img.w, h: c?.h ?? img.h, box: (c && parseBox(c.box)) || ([0, 0, 1, 1] as BBox),
      save: (b: BBox) => api.cropVersion(s.id, img.id, b),
    }
  }
  const a = s.box
  const box = a && parseBox(a.rect)
  if (!a?.file || !box) return null
  return { file: a.file, w: a.w, h: a.h, box, save: (b: BBox) => api.patchBoard({ stacks: [{ id: s.id, box: { rect: boxStr(b) } }] }) }
}

/** Crops are saved one at a time, in order (an undo waits for the crop it takes back). */
let saving: Promise<unknown> = Promise.resolve()

/** `history`: the crop becomes an undo step there. `paint`: the card's paint layers, shown around the box too. */
export function CropEditor({ s, cardW, cardH, screen, board, onDone, history, paint }: { s: BoardStack; cardW: number; cardH: number; screen: { x: number; y: number; k: number }; board: unknown; onDone: () => void; history?: History; paint?: CardPaint | null }) {
  // Fixed while editing, so a board update mid-edit cannot swap the picture under the box.
  const a = useRef(cropTarget(s)!).current
  const start = a.box
  const [box, setBox] = useState<BBox>(start)
  const latest = useRef(box)
  latest.current = box
  const dropped = useRef(false)
  const z = screen.k
  // Fixed while editing: where the source sits, so the handles move against a still image.
  const view = useRef(
    (() => {
      const ch = cardH
      const rw = (start[2] - start[0]) * a.w, rh = (start[3] - start[1]) * a.h
      const k = Math.min(cardW / Math.max(1, rw), ch / Math.max(1, rh))
      return { k, ox: (cardW - rw * k) / 2 - start[0] * a.w * k, oy: (ch - rh * k) / 2 - start[1] * a.h * k }
    })(),
  ).current
  const W = a.w * view.k, H = a.h * view.k

  // The picture with its paint layers over it (they are at the uncropped size), so what the box leaves out shows too.
  const [src, setSrc] = useState(fileUrl(a.file))
  useEffect(() => {
    const cp = paint
    if (!cp || !s.image || cp.w !== a.w || cp.h !== a.h || !cp.layers.some((l) => l.visible && l.opacity > 0)) return
    let url = ''
    let gone = false
    void (async () => {
      await Promise.all(cp.layers.map((l) => l.ready))
      const pic = await createImageBitmap(await (await fetch(fileUrl(a.file))).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
      const c = document.createElement('canvas')
      c.width = a.w
      c.height = a.h
      const ctx = c.getContext('2d')!
      ctx.drawImage(pic, 0, 0, a.w, a.h)
      pic.close()
      for (const l of cp.layers) {
        if (!l.visible || l.opacity <= 0) continue
        ctx.globalAlpha = l.opacity
        ctx.globalCompositeOperation = l.blend === 'normal' ? 'source-over' : l.blend
        ctx.drawImage(l.el.canvas!.view as HTMLCanvasElement, 0, 0)
      }
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r))
      if (!blob || gone) return
      url = URL.createObjectURL(blob)
      setSrc(url)
    })().catch(() => {})
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Save on the way out.
  useEffect(
    () => () => {
      const b = latest.current
      if (dropped.current || b.every((v, i) => Math.abs(v - start[i]) < 1e-4)) return
      const rw = (b[2] - b[0]) * a.w, rh = (b[3] - b[1]) * a.h
      const long = Math.max(cardW, cardH)
      const r = rw / Math.max(1, rh)
      const w = Math.round(r >= 1 ? long : long * r), h = Math.round(r >= 1 ? long / r : long) + STRIP
      const image = s.image?.id
      // The card still shows the version this crop was made on (another one shown: the step does nothing).
      const put = (box: BBox, size: { w: number; h: number }) =>
        (saving = saving.then(() =>
          attempt(async () => {
            if (studio.get().stacks[s.id]?.image?.id !== image) return
            await a.save(box)
            await api.patchBoard({ stacks: [{ id: s.id, ...size }] })
          }),
        ))
      const before = { w: s.w, h: s.h }
      void put(b, { w, h })
      history?.pushCustom({ undo: () => void put(start, before), redo: () => void put(b, { w, h }) })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // The overlay covers the board: its wheel goes on to the board (Ctrl+wheel zooms it, the editor follows), and never
  // to the browser, which would zoom the whole page.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    if (!el || !(board instanceof HTMLElement)) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      board.dispatchEvent(new WheelEvent('wheel', e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [board])

  // Enter applies the crop, Esc drops it (nothing is saved on the way out then).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.stopPropagation()
      if (e.key === 'Escape') dropped.current = true
      onDone()
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [onDone])

  const begin = (kind: Drag) => (e: React.PointerEvent) => {
    e.stopPropagation()
    const x0 = e.clientX, y0 = e.clientY, b0 = latest.current
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / z / W, dy = (ev.clientY - y0) / z / H
      let [l, t, r, btm] = b0
      if (kind === 'move') {
        const w = r - l, h = btm - t
        l = Math.min(1 - w, Math.max(0, l + dx))
        t = Math.min(1 - h, Math.max(0, t + dy))
        r = l + w
        btm = t + h
      } else {
        if (kind.includes('w')) l = clamp(Math.min(l + dx, r - 0.01))
        if (kind.includes('e')) r = clamp(Math.max(r + dx, l + 0.01))
        if (kind.includes('n')) t = clamp(Math.min(t + dy, btm - 0.01))
        if (kind.includes('s')) btm = clamp(Math.max(btm + dy, t + 0.01))
      }
      setBox([l, t, r, btm])
    }
    const up = () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
  }

  const L = view.ox + box[0] * W, T = view.oy + box[1] * H
  const BW = (box[2] - box[0]) * W, BH = (box[3] - box[1]) * H
  const hs = 7 / z // handle size stays 7 px on screen
  const handles: [Drag, number, number, string][] = [
    ['nw', 0, 0, 'nwse-resize'], ['n', 0.5, 0, 'ns-resize'], ['ne', 1, 0, 'nesw-resize'], ['e', 1, 0.5, 'ew-resize'],
    ['se', 1, 1, 'nwse-resize'], ['s', 0.5, 1, 'ns-resize'], ['sw', 0, 1, 'nesw-resize'], ['w', 0, 0.5, 'ew-resize'],
  ]
  return (
    // Only the box, its handles and its buttons take the pointer: anywhere else goes to the board (pan with Space, the
    // middle button or the hand; a double-click outside leaves Image edit).
    <div ref={root} className="pointer-events-none absolute inset-0 z-(--z-ui-top)">
      <div className="absolute left-0 top-0" style={{ transform: `translate(${screen.x}px, ${screen.y}px) scale(${z})`, transformOrigin: '0 0' }}>
        <img src={src} draggable={false} className="absolute max-w-none select-none opacity-40" style={{ left: view.ox, top: view.oy, width: W, height: H }} />
        <div className="absolute overflow-hidden" style={{ left: L, top: T, width: BW, height: BH }}>
          <img src={src} draggable={false} className="absolute max-w-none select-none" style={{ left: view.ox - L, top: view.oy - T, width: W, height: H }} />
        </div>
        <div className="pointer-events-auto absolute cursor-move border-sel" style={{ left: L, top: T, width: BW, height: BH, borderWidth: 1 / z, borderStyle: 'solid' }} onPointerDown={begin('move')} />
        {handles.map(([k, fx, fy, cursor]) => (
          <div key={k} className="pointer-events-auto absolute border-sel bg-fg" style={{ left: L + fx * BW - hs / 2, top: T + fy * BH - hs / 2, width: hs, height: hs, borderWidth: 1 / z, borderStyle: 'solid', borderRadius: 1 / z, cursor }} onPointerDown={begin(k)} />
        ))}
        <div className="pointer-events-auto absolute flex items-center gap-1 whitespace-nowrap" style={{ left: L, top: T + BH + 6 / z, transform: `scale(${1 / z})`, transformOrigin: 'top left' }} onPointerDown={(e) => e.stopPropagation()}>
          <button className="btn-primary btn-sm" onClick={onDone}>
            Done
          </button>
          <button className="btn btn-sm" onClick={() => setBox(start)}>
            Reset
          </button>
          {s.image && (
            <button className="btn btn-sm" title="Show the whole picture again" onClick={() => setBox([0, 0, 1, 1])}>
              Whole
            </button>
          )}
          <span className="flex h-6 items-center rounded-inner bg-scrim/70 px-2 text-caption text-fg-2">Drag the box or its handles · Enter applies, Esc cancels</span>
        </div>
      </div>
    </div>
  )
}

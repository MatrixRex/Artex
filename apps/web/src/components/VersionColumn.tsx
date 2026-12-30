/** Expanded versions: under a card, every version in a column, newest first (the card itself is the current one). A tile
 *  is as big as the card is, its picture contained; a click makes that version the current one (the card shows it and
 *  the one it replaces takes its tile's place). Drawn by the board's overlay (leafer/overlay.tsx) at the
 *  card's size on screen. */
import { useEffect } from 'react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import type { BoardStack } from '../lib/types'
import { attempt } from '../studio/store'
import { loadVersions, useColumns } from '../studio/versionColumns'

/** The most tiles drawn for one card (the oldest ones are left off, with a count). */
const MAX_TILES = 24

interface Box {
  x: number
  y: number
  w: number
  h: number
  k: number
}

const stop = (e: { stopPropagation(): void }) => e.stopPropagation()

export function VersionColumn({ s, box, viewH }: { s: BoardStack; box: Box; viewH: number }) {
  const token = `${s.versions}:${s.image?.id ?? ''}`
  useEffect(() => loadVersions(s.id, token), [s.id, token])
  const list = useColumns((st) => st.images[s.id]?.list)
  if (!list?.length || !s.image) return null
  // Newest first, the current one (the card) left out.
  const others = list.filter((v) => v.id !== s.image!.id).reverse()
  const shown = others.slice(0, MAX_TILES)
  const gap = Math.max(4, 8 * box.k)
  const radius = Math.min(8 * box.k, box.w / 12)
  const number = (id: string) => list.findIndex((v) => v.id === id) + 1
  return (
    <div className="pointer-events-none absolute inset-0" data-version-column={s.id}>
      {shown.map((v, i) => {
        const top = box.y + box.h + gap + i * (box.h + gap)
        // Off screen: no tile (a long column stays cheap).
        if (top > viewH || top + box.h < 0) return null
        return (
          <button
            key={v.id}
            className={clsx('checker group pointer-events-auto absolute overflow-hidden border border-line transition hover:border-sel', s.busy && 'cursor-not-allowed opacity-60')}
            style={{ left: box.x, top, width: box.w, height: box.h, borderRadius: radius }}
            title={`Version ${number(v.id)} of ${list.length}${v.prompt ? `: ${v.prompt}` : ''}\nClick to make it the current version`}
            aria-label={`Make version ${number(v.id)} current`}
            disabled={s.busy}
            onPointerDown={stop}
            onClick={() => void attempt(() => api.setActive(s.id, v.id))}
          >
            <img className="size-full object-contain" src={fileUrl(box.w >= 360 ? v.file : v.thumb)} alt="" draggable={false} loading="lazy" />
            <span className="absolute left-1 top-1 rounded-xs bg-scrim/60 px-1 text-caption text-fg-2">v{number(v.id)}</span>
            <span className="absolute bottom-1 right-1 rounded-xs bg-scrim/60 px-1 text-caption text-fg-2 opacity-0 transition group-hover:opacity-100">Make current</span>
          </button>
        )
      })}
      {others.length > shown.length && (
        <div className="absolute text-caption text-fg-faint" style={{ left: box.x, top: box.y + box.h + gap + shown.length * (box.h + gap) }}>
          +{others.length - shown.length} older versions
        </div>
      )}
    </div>
  )
}

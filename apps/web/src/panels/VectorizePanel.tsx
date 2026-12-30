import { useState } from 'react'
import { Spline, X } from 'lucide-react'
import { IconButton, Segmented } from '../components/ui'
import { useModal } from '../components/useModal'
import { api } from '../lib/api'
import { attempt } from '../studio/store'
import { usePrompt } from '../studio/prompt'

export type Detail = 'low' | 'medium' | 'high'
export interface VectorizeOptions {
  /** Colours the picture is reduced to before tracing; 0: as many as the tracer finds. */
  colors: number
  detail: Detail
  /** Redraw as flat colour art with the image model first (costs an image). */
  redraw: boolean
}

export const COLOR_COUNTS = [0, 2, 4, 8, 16, 32, 64]
const KEY = 'artex.vectorize'
const DEFAULTS: VectorizeOptions = { colors: 16, detail: 'medium', redraw: false }

/** The last options used (this browser), shared by the card menu and its Options… dialog. */
export function vectorizeOptions(): VectorizeOptions {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULTS
  }
}

function remember(o: VectorizeOptions) {
  try {
    localStorage.setItem(KEY, JSON.stringify(o))
  } catch {
    /* not kept */
  }
}

/** Trace cards into new vector cards beside them (with the remembered options unless given). */
export function vectorizeCards(stacks: string[], o: Partial<VectorizeOptions> = {}, image?: string) {
  const opts = { ...vectorizeOptions(), ...o }
  const d = usePrompt.getState().draft
  return attempt(() => api.vectorize({ stacks, image, ...opts, quality: d.quality, model: d.model || undefined }), `Vectorizing ${stacks.length === 1 ? 'it' : `${stacks.length} cards`}: the vector card${stacks.length === 1 ? '' : 's'} will appear beside ${stacks.length === 1 ? 'it' : 'them'}`)
}

/** Vectorize with options (Vectorize › Options… in the card menu): colours, detail and the AI redraw, remembered for
 *  the next trace. */
export function VectorizeDialog({ stacks, onClose }: { stacks: string[]; onClose: () => void }) {
  const modal = useModal(onClose)
  const [o, setO] = useState(vectorizeOptions)
  const set = (u: Partial<VectorizeOptions>) => {
    const next = { ...o, ...u }
    setO(next)
    remember(next)
  }
  const n = stacks.length
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50" onClick={onClose}>
      <form
        className="material-sheet flex w-80 flex-col gap-3 p-4 text-callout text-fg-muted"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          onClose()
          vectorizeCards(stacks, o)
        }}
      >
        <div className="flex items-center gap-2">
          <Spline className="size-4 text-fg-muted" />
          <h2 className="text-body font-semibold text-fg">Vectorize{n > 1 ? ` ${n} cards` : ''}</h2>
          <span className="text-fg-ghost">into a vector card beside {n > 1 ? 'each' : 'it'}</span>
          <IconButton size="sm" className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <label className="flex items-center gap-2" title="Colours the picture is reduced to before tracing (fewer: simpler shapes)">
          <span className="w-14 text-fg-faint">Colours</span>
          <select className="chip-select" value={o.colors} onChange={(e) => set({ colors: Number(e.target.value) })}>
            {COLOR_COUNTS.map((c) => (
              <option key={c} value={c}>
                {c || 'Auto'}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-2" title="Low drops small specks and smooths corners; high keeps fine shapes">
          <span className="w-14 text-fg-faint">Detail</span>
          <Segmented
            className="flex-1"
            value={o.detail}
            onChange={(d) => set({ detail: d })}
            options={(['low', 'medium', 'high'] as const).map((d) => ({ value: d, label: d[0].toUpperCase() + d.slice(1) }))}
          />
        </div>
        <label className="flex items-center gap-2" title="The image model redraws the picture as flat colour art first, so it traces into clean shapes (makes one image)">
          <input type="checkbox" checked={o.redraw} onChange={(e) => set({ redraw: e.target.checked })} />
          Redraw as flat colour art first (AI)
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button autoFocus type="submit" className={o.redraw ? 'btn-ai' : 'btn-primary'} title={o.redraw ? 'Redraw with the image model (one image each), then trace' : 'Trace the current version'}>
            <Spline className="size-3.5" /> Vectorize
          </button>
        </div>
      </form>
    </div>
  )
}

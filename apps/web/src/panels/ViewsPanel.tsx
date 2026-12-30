import { Loader2, RotateCcw, X } from 'lucide-react'
import { api, fileUrl } from '../lib/api'
import { VIEW_SIDES, type BoardStack, type ViewSide } from '../lib/types'
import { IconButton } from '../components/ui'
import { attempt } from '../studio/store'
import { usePrompt } from '../studio/prompt'

/** The card's multi-view turnaround (front / left / back / right), as a strip of four thumbs in the
 *  Inspector's Versions tab. They're made by the Multi-view turnaround recipe (or a Make views step); hover a view to redo or drop
 *  just that one. */
export function ViewsStrip({ s }: { s: BoardStack }) {
  if (!s.views.length && !s.viewsBusy.length && !s.viewsError) return null
  const redo = (side: ViewSide) => {
    const d = usePrompt.getState().draft
    attempt(() => api.makeViews([s.id], [side], { quality: d.quality, model: d.model || undefined }))
  }
  const stale = s.views.some((v) => v.stale)
  return (
    <section className="border-b border-line px-3 pb-3">
      <div className="flex h-8 items-center gap-1 text-caption font-medium text-fg-2" title="Make 3D model uses them">
        Views <span className="font-normal text-fg-ghost">{s.views.length}/4 · used for 3D</span>
        {s.views.length > 0 && (
          <IconButton size="sm" className="ml-auto" icon={X} label="Remove all views" onClick={() => attempt(() => api.clearViews(s.id))} />
        )}
      </div>
      {stale && <div className="mb-2 text-caption text-warn">Some views were made from an older version of this card.</div>}
      <div className="grid grid-cols-4 gap-2">
        {VIEW_SIDES.map((side) => {
          const v = s.views.find((x) => x.side === side)
          const busy = s.viewsBusy.includes(side)
          return (
            <div key={side} className="group flex flex-col items-center gap-0.5">
              <div className="checker relative aspect-square w-full overflow-hidden rounded-xs border border-line">
              {v && <img src={fileUrl(v.image.thumb)} className="absolute inset-0 h-full w-full object-contain" />}
              {busy && (
                <div className="absolute inset-0 grid place-items-center bg-scrim/50">
                  <Loader2 className="size-4 animate-spin text-ai" />
                </div>
              )}
              {!busy && (
                <div className="absolute top-0.5 right-0.5 hidden gap-0.5 group-hover:flex">
                  <button className="rounded-inner bg-scrim/70 p-0.5 text-fg-2 transition hover:text-fg" title={v ? `Redo the ${side} view` : `Make the ${side} view`} onClick={() => redo(side)}>
                    <RotateCcw className="size-3" />
                  </button>
                  {v && (
                    <button className="rounded-inner bg-scrim/70 p-0.5 text-fg-2 transition hover:text-fg" title={`Remove the ${side} view`} onClick={() => attempt(() => api.clearViews(s.id, side))}>
                      <X className="size-3" />
                    </button>
                  )}
                </div>
              )}
              {v?.stale && <span className="absolute bottom-0.5 left-0.5 size-1.5 rounded-full bg-warn" title="Made from an older version" />}
              </div>
              <span className="text-caption capitalize leading-none text-fg-faint">{side}</span>
            </div>
          )
        })}
      </div>
      {s.viewsError && <div className="mt-2 text-caption text-danger">{s.viewsError}</div>}
    </section>
  )
}

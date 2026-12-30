import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Columns2, Eraser, GitBranch, Pencil, RotateCcw } from 'lucide-react'
import clsx from 'clsx'
import { IconButton } from '../components/ui'
import { api, fileUrl } from '../lib/api'
import type { BoardStack, HistoryImage } from '../lib/types'
import { Compare } from '../components/Compare'
import { boardView, focusStacks, useMarksOn } from '../studio/boardView'
import { attempt } from '../studio/store'
import { opLabel } from './Inspector'

/** Versions, newest first. A version made from an older one (not the one just before it) says which. */
export function VersionTree({ s, history }: { s: BoardStack; history: HistoryImage[] }) {
  const [compare, setCompare] = useState<{ a: string; b: string } | null>(null)
  const rows = useMemo(() => {
    const num = new Map(history.map((h, i) => [h.id, i + 1]))
    return history.map((h, i) => {
      const parent = h.parents.map((p) => num.get(p)).find((n) => n !== undefined)
      return { h, n: i + 1, from: parent !== undefined && parent !== i ? parent : null }
    })
  }, [history])
  // The current version's drawing is what is on the card now (saved a moment later).
  const liveMarks = useMarksOn(s).count
  if (!history.length) return null
  const active = s.image?.id ?? ''
  const hasMarks = (h: HistoryImage) => (h.id === active ? liveMarks > 0 : h.marks)
  const removeMarks = (h: HistoryImage) => {
    const view = boardView()
    if (h.id === active && view) view.clearMarks(s.id)
    else attempt(() => api.patchBoard({ marks: [{ stack: s.id, image: h.id, w: 1, stamp: Date.now(), records: [] }] }))
  }
  return (
    <section className="border-b border-line pb-1">
      <div className="flex h-8 items-center gap-1 px-3 text-caption font-medium text-fg-2">
        Versions <span className="font-normal text-fg-ghost">{history.length}</span>
        <button
          className="btn-ghost btn-sm ml-auto"
          disabled={history.length < 2}
          title="Compare this version with the one before it"
          onClick={() => {
            const i = history.findIndex((h) => h.id === active)
            setCompare({ a: history[Math.max(0, i - 1)].id, b: active })
          }}
        >
          <Columns2 className="size-3" /> Compare
        </button>
      </div>
      <div className="max-h-80 overflow-y-auto">
        {[...rows].reverse().map(({ h, n, from }) => (
          <div key={h.id} className={clsx('group flex items-center gap-2 py-1 pl-3 pr-2', h.id === active ? 'bg-sel/15' : 'hover:bg-hover')}>
            <button onClick={() => attempt(() => api.setActive(s.id, h.id))} className="flex min-w-0 flex-1 items-center gap-2 text-left" title="Make this the current version">
              <img src={fileUrl(h.thumb)} className={clsx('checker size-9 shrink-0 rounded-xs border object-contain', h.id === active ? 'border-sel' : 'border-line')} loading="lazy" />
              <div className="min-w-0">
                <div className="flex items-center gap-1 whitespace-nowrap text-callout text-fg">
                  v{n} <span className="truncate text-fg-faint">{opLabel(h.op)}</span>
                  {from && <span className="text-caption text-fg-ghost">from v{from}</span>}
                  {hasMarks(h) && (
                    <span title="Has a drawing (shown on the card when this version is current)">
                      <Pencil className="size-3 shrink-0 text-fg-muted" />
                    </span>
                  )}
                </div>
                <div className="truncate text-caption text-fg-faint">{h.prompt || new Date(h.created).toLocaleString()}</div>
              </div>
            </button>
            {h.from && (
              <button
                className="max-w-[40%] shrink-0 truncate text-caption text-fg-faint group-hover:hidden hover:text-fg hover:underline"
                title={`Made from “${h.from.label}”: show that card`}
                onClick={() => focusStacks([h.from!.stack])}
              >
                from {h.from.label}
              </button>
            )}
            <div className="hidden shrink-0 group-hover:flex">
              {h.id !== active && (
                <IconButton size="sm" icon={Columns2} label="Compare with the current version" onClick={() => setCompare({ a: h.id, b: active })} />
              )}
              {hasMarks(h) && (
                <IconButton size="sm" icon={Eraser} label="Remove this version's drawing" onClick={() => removeMarks(h)} />
              )}
              <IconButton
                size="sm"
                icon={GitBranch}
                label={hasMarks(h) ? 'Branch: start a new card from this version, with its drawing' : 'Branch: start a new card from this version'}
                onClick={async () => {
                  const r = await attempt(() => api.branch(s.id, h.id))
                  if (r) setTimeout(() => focusStacks([r.id]), 400)
                }}
              />
              {['generate', 'variation', 'edit', 'remove_bg'].includes(h.op) && (
                <IconButton size="sm" icon={RotateCcw} label="Run again with the same prompt and settings" onClick={() => attempt(() => api.rerun(s.id, h.id))} />
              )}
            </div>
          </div>
        ))}
      </div>
      {compare && createPortal(<Compare history={history} a={compare.a} b={compare.b} onClose={() => setCompare(null)} />, document.body)}
    </section>
  )
}

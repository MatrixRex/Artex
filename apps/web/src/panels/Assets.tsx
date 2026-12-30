import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Frame, Loader2, Search } from 'lucide-react'
import clsx from 'clsx'
import { fileUrl } from '../lib/api'
import { hasPoster, KINDS, type BoardStack } from '../lib/types'
import { kindView } from '../kinds'
import { boardView, focusStacks } from '../studio/boardView'
import { matches, studio, useStudio, type Filters } from '../studio/store'

const byPosition = (a: BoardStack, b: BoardStack) => a.y - b.y || a.x - b.x

/** The board's assets: every card, grouped by frame, with search and filters (the sidebar's Assets tab). */
export function Assets() {
  const board = useStudio((s) => s.board)
  const selected = useStudio((s) => s.selected)
  const search = useStudio((s) => s.search)
  const filters = useStudio((s) => s.filters)
  const [closed, setClosed] = useState<Set<string>>(new Set())

  const groups = useMemo(() => {
    if (!board) return []
    const shown = board.stacks.filter((s) => matches(s, search, filters))
    const out = board.frames
      .map((f) => ({ id: f.id, name: f.name || 'Frame', stacks: shown.filter((s) => s.frame === f.id).sort(byPosition) }))
      .filter((g) => g.stacks.length || (!search && filters.kind === 'all' && filters.status === 'all'))
      .sort((a, b) => (board.frames.find((f) => f.id === a.id)!.x - board.frames.find((f) => f.id === b.id)!.x))
    const loose = shown.filter((s) => !s.frame || !board.frames.some((f) => f.id === s.frame)).sort(byPosition)
    if (loose.length) out.unshift({ id: '', name: 'Canvas', stacks: loose })
    return out
  }, [board, search, filters])

  const total = groups.reduce((a, g) => a + g.stacks.length, 0)
  const setFilter = (f: Partial<Filters>) => studio.set({ filters: { ...filters, ...f } })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 p-3">
        <label className="flex h-7 items-center gap-2 rounded-field border border-line bg-raised px-2 transition focus-within:border-sel/70 focus-within:ring-3 focus-within:ring-sel/30">
          <Search className="size-3.5 text-fg-faint" />
          <input
            className="w-full bg-transparent text-body text-fg outline-none placeholder:text-fg-ghost"
            placeholder="Search labels, prompts, tags"
            value={search}
            onChange={(e) => studio.set({ search: e.target.value })}
          />
        </label>
        <div className="flex gap-2">
          <select className="field h-7 py-0" value={filters.kind} onChange={(e) => setFilter({ kind: e.target.value as Filters['kind'] })}>
            <option value="all">All kinds</option>
            {Object.values(KINDS).map((k) => (
              <option key={k.id} value={k.id}>{k.label}s</option>
            ))}
          </select>
          <select className="field h-7 py-0" value={filters.status} onChange={(e) => setFilter({ status: e.target.value as Filters['status'] })}>
            <option value="all">Any status</option>
            <option value="busy">Working</option>
            <option value="error">Failed</option>
            <option value="final">Final</option>
          </select>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {groups.map((g) => {
          const isClosed = closed.has(g.id)
          return (
            <div key={g.id || 'loose'}>
              <div className="group flex h-7 items-center gap-1 px-3 text-callout text-fg-muted hover:bg-hover">
                <button
                  className="grid size-4 place-items-center rounded-inner text-fg-faint transition hover:text-fg"
                  onClick={() => setClosed((s) => {
                    const t = new Set(s)
                    if (t.has(g.id)) t.delete(g.id)
                    else t.add(g.id)
                    return t
                  })}
                >
                  {isClosed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
                </button>
                <button
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() => {
                    if (g.id) boardView()?.focusFrame(g.id)
                  }}
                >
                  {g.id && <Frame className="size-3.5 shrink-0 text-fg-faint" />}
                  <span className="truncate font-medium">{g.name}</span>
                </button>
                <span className="text-caption tabular-nums text-fg-ghost">{g.stacks.length}</span>
              </div>
              {!isClosed &&
                g.stacks.map((s) => (
                  <button
                    key={s.id}
                    onClick={(e) => {
                      const ids = e.shiftKey || e.ctrlKey || e.metaKey ? [...new Set([...selected, s.id])] : [s.id]
                      focusStacks(ids)
                    }}
                    className={clsx(
                      'flex w-full items-center gap-2 py-1 pr-3 pl-8 text-left text-callout transition',
                      selected.includes(s.id) ? 'bg-sel/15' : 'hover:bg-hover',
                    )}
                  >
                    <div className="checker grid size-7 shrink-0 place-items-center overflow-hidden rounded-xs">
                      {s.image ? <img src={fileUrl(s.image.thumb)} className="size-full object-contain" loading="lazy" draggable={false} /> : !hasPoster(s.kind) && <KindIcon s={s} />}
                    </div>
                    <span className="min-w-0 flex-1 truncate text-fg">{s.label || s.image?.prompt || s.id}</span>
                    {s.busy && <Loader2 className="size-3.5 shrink-0 animate-spin text-ai" />}
                    {s.error && !s.busy && <AlertTriangle className="size-3.5 shrink-0 text-danger" />}
                    {s.final && <Check className="size-3.5 shrink-0 text-success" aria-label="Final" />}
                  </button>
                ))}
            </div>
          )
        })}
        {board && !total && (
          <div className="px-3 py-4 text-body text-fg-faint">{board.stacks.length ? 'Nothing matches.' : 'Drop or paste images on the canvas to start.'}</div>
        )}
      </div>
    </div>
  )
}

/** The kind's icon in place of a picture (a chat, an empty card). */
function KindIcon({ s }: { s: BoardStack }) {
  const v = kindView(s.kind)
  return <v.icon className={clsx('size-4', v.iconClass)} />
}

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ban, Check, ChevronDown, ChevronRight, Loader2, Pencil, Play, RotateCcw, Square, Trash2, Workflow, X } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import { STEPS, type Recipe } from '../lib/types'
import { RecipeEditor, type EditorDraft } from '../components/RecipeEditor'
import { usePopover } from '../components/usePopover'
import { focusStacks } from './boardView'
import { attempt, notify, studio, useStudio } from './store'
import { useOpenView } from '../leafer/openViews'

/** Library: saved recipes, with Run and Edit. */
export function RecipesSection() {
  const [recipes, setRecipes] = useState<Recipe[]>([])
  const [editing, setEditing] = useState<EditorDraft | null>(null)
  const reload = () => api.recipes().then((r) => setRecipes(r.recipes), () => {})
  useEffect(() => {
    reload()
  }, [])
  return (
    <section className="border-b border-line/70 py-2">
      <div className="flex items-center px-3 pb-1">
        <span className="text-callout font-medium text-fg-muted">Recipes</span>
        <button className="btn-ghost btn-sm btn-icon ml-auto" title="New recipe" onClick={() => setEditing({ name: 'New recipe', description: '', input: 'text', steps: [{ type: 'generate', params: {} }] })}>
          <Workflow className="size-3.5" />
        </button>
      </div>
      <div className="px-3 pb-1 text-caption text-fg-ghost">Chains of steps that run on their own. Select cards first if the recipe starts from them.</div>
      {recipes.map((r) => (
        <div key={r.id} className="group flex items-start gap-2 px-3 py-2 hover:bg-hover">
          <div className="min-w-0 flex-1">
            <div className="text-body text-fg">{r.name}</div>
            <div className="line-clamp-2 text-caption leading-snug text-fg-faint">{r.description || r.steps.map((s) => STEPS[s.type]?.label).join(' → ')}</div>
          </div>
          <div className="flex shrink-0">
            <button className="btn-ghost btn-sm btn-icon text-ai-fg" title="Run (opens the run settings)" onClick={() => setEditing({ ...r })}>
              <Play className="size-3.5" />
            </button>
            <button className="btn-ghost btn-sm btn-icon opacity-0 group-hover:opacity-100" title="Edit" onClick={() => setEditing({ ...r })}>
              <Pencil className="size-3.5" />
            </button>
            {r.builtin ? (
              <button className="btn-ghost btn-sm btn-icon opacity-0 group-hover:opacity-100" title="Reset to the built-in steps" onClick={async () => (await attempt(() => api.resetRecipe(r.id)), reload())}>
                <RotateCcw className="size-3.5" />
              </button>
            ) : (
              <button
                className="btn-ghost btn-sm btn-icon opacity-0 group-hover:opacity-100"
                title="Delete"
                onClick={async () => {
                  if (confirm(`Delete "${r.name}"?`)) {
                    await attempt(() => api.deleteRecipe(r.id))
                    reload()
                  }
                }}
              >
                <Trash2 className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      ))}
      {editing && createPortal(<RecipeEditor draft={editing} onClose={() => setEditing(null)} onSaved={reload} />, document.body)}
    </section>
  )
}

type RunStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled'

const STATUS: Record<RunStatus, string> = {
  queued: 'text-fg-faint', running: 'text-ai-fg', waiting: 'text-sel-fg', done: 'text-success', failed: 'text-danger', cancelled: 'text-fg-faint',
}

/** One row of the Runs list: a recipe run or work queued on its own. */
interface RunItem {
  key: string
  name: string
  status: RunStatus
  /** Right of the name: where it is ("2/5 Generate", "3/8"), or the status once it ended. */
  label: string
  progress: number
  /** The cards it produces or works on: a click on the row focuses them. */
  cards: string[]
  created: number
  stop: () => Promise<unknown>
  retry?: () => Promise<unknown>
  /** Shown when the row is open. */
  info: string
  log: { t: number; text: string }[]
}

const isLive = (s: RunStatus) => s === 'queued' || s === 'running' || s === 'waiting'
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function useRunItems(): RunItem[] {
  const runs = useStudio((s) => s.runs)
  const batches = useStudio((s) => s.batches)
  const items: RunItem[] = [
    ...runs.map((r): RunItem => {
      const step = r.steps[Math.min(r.step, r.steps.length - 1)]
      const live = isLive(r.status)
      return {
        key: `run${r.id}`, name: r.name, status: r.status,
        label: live ? `${Math.min(r.step + 1, r.steps.length)}/${r.steps.length} ${step ? STEPS[step.type].label : ''}` : r.status,
        progress: r.steps.length ? Math.min(r.step, r.steps.length) / r.steps.length : 1, cards: r.set, created: r.created,
        stop: () => api.cancelRun(r.id), info: `${r.images}/${r.maxImages} images · ${r.set.length} card(s) in the set`, log: r.log.slice(-12),
      }
    }),
    ...batches.map((b): RunItem => {
      const ended = b.done + b.failed + b.cancelled
      const live = isLive(b.status)
      return {
        key: `batch${b.id}`, name: b.title, status: b.status,
        label: live ? `${ended}/${b.total}` : b.failed ? `${b.failed} of ${b.total} failed` : b.status,
        progress: ended / b.total, cards: b.stacks, created: b.created,
        stop: () => api.cancelBatch(b.id), retry: b.failed || b.cancelled ? () => api.retryBatch(b.id) : undefined,
        info: b.error, log: [],
      }
    }),
  ]
  return items.sort((a, b) => Number(isLive(b.status)) - Number(isLive(a.status)) || b.created - a.created)
}

/** Stop everything in the list that is still going: queued and running work, and the runs that wait for you. */
export async function cancelAllRuns() {
  const { runs } = studio.get()
  await attempt(async () => {
    await api.cancel()
    await Promise.all(runs.filter((r) => isLive(r.status)).map((r) => api.cancelRun(r.id)))
  })
}

/** Top-bar progress of what is going on, from the same list: click for the Runs list. */
export function RunsButton() {
  const items = useRunItems()
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  const live = items.filter((i) => isLive(i.status))
  if (!live.length && !open) return null
  const shown = live.length ? live : items
  const first = shown[0]
  return (
    <div className="relative mr-1" ref={root}>
      <button className={clsx('bar-btn', open && 'bar-btn-on')} title="Runs" onClick={() => setOpen((v) => !v)}>
        <Loader2 className={clsx('size-3.5 shrink-0 text-ai', live.length && 'animate-spin')} />
        <span className="max-w-48 truncate text-fg-muted">{live.length > 1 ? `${live.length} runs` : first?.name}</span>
        {first && live.length === 1 && <span className="tabular-nums text-fg-faint">{first.label}</span>}
        {first && live.length === 1 && (
          <span className="h-1 w-12 overflow-hidden rounded-full bg-control">
            <span className="block h-full bg-ai transition-all" style={{ width: `${first.progress * 100}%` }} />
          </span>
        )}
      </button>
      {open && (
        <div className="popover absolute right-0 top-full z-(--z-popover) mt-1 max-h-[70vh] w-[420px] overflow-y-auto">
          <RunsList />
        </div>
      )}
    </div>
  )
}

/** Rows shown at first, and at most (View more). */
const FEW = 10
const MOST = 50

/** Focus a run's cards, or say they are gone (deleted since, or it made none). */
function showCards(r: RunItem) {
  const { stacks } = studio.get()
  const left = r.cards.filter((id) => stacks[id])
  if (left.length) return focusStacks(left)
  notify(r.cards.length ? `The cards from “${r.name}” are no longer on the board` : `“${r.name}” made no cards`)
}

/** The Runs list: recipe runs and queued work together, newest first (what is going on on top), the last 10 and View
 *  more for up to 50. A click on a row focuses the cards it makes; each live row has Stop and a progress bar, and
 *  Cancel all stops them all. */
export function RunsList() {
  const items = useRunItems()
  const [open, setOpen] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  if (!items.length) return null
  const anyLive = items.some((i) => isLive(i.status))
  const shown = items.slice(0, more ? MOST : FEW)
  const hidden = Math.min(items.length, MOST) - shown.length
  return (
    <div className="mt-6 flex min-h-0 flex-col first:mt-0">
      <div className="mb-1 flex shrink-0 items-center">
        <span className="text-callout font-medium text-fg-muted">Runs</span>
        <button className="btn-ghost btn-sm ml-auto" disabled={!anyLive} title="Stop every run that is still going" onClick={() => cancelAllRuns()}>
          <Ban className="size-3" /> Cancel all
        </button>
      </div>
      {/* Its own scroll area: in the sidebar the list scrolls, not the window. */}
      <div className="min-h-0 overflow-y-auto">
        {shown.map((r) => (
          <div key={r.key} className="border-b border-line/60 py-2">
            <div className="flex cursor-pointer items-center gap-2" title="Show its cards on the canvas" onClick={() => showCards(r)}>
              <button
                className="text-fg-faint transition hover:text-fg"
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(open === r.key ? null : r.key)
                }}
              >
                {open === r.key ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              {r.status === 'running' && <Loader2 className="size-3.5 animate-spin text-ai" />}
              <span className="min-w-0 flex-1 truncate text-body text-fg">{r.name}</span>
              {r.status === 'done' ? (
                <Check className="size-3.5 shrink-0 text-success" aria-label="Done" />
              ) : r.status === 'cancelled' ? (
                <X className="size-3.5 shrink-0 text-fg-faint" aria-label="Cancelled" />
              ) : (
                <span className={clsx('text-caption', STATUS[r.status])}>{r.label}</span>
              )}
              {r.retry && (
                <button
                  className="btn-ghost btn-sm btn-icon"
                  title="Retry the ones that failed or were cancelled"
                  onClick={(e) => {
                    e.stopPropagation()
                    attempt(r.retry!)
                  }}
                >
                  <RotateCcw className="size-3" />
                </button>
              )}
              {isLive(r.status) && (
                <button
                  className="btn-ghost btn-sm btn-icon"
                  title="Cancel this run"
                  onClick={(e) => {
                    e.stopPropagation()
                    attempt(r.stop)
                  }}
                >
                  <Square className="size-3" />
                </button>
              )}
            </div>
            {isLive(r.status) && (
              <div className="ml-6 h-1 overflow-hidden rounded-full bg-control">
                <div className="h-full bg-ai" style={{ width: `${r.progress * 100}%` }} />
              </div>
            )}
            {open === r.key && (
              <div className="ml-6 mt-1 flex flex-col gap-0.5 text-caption text-fg-muted">
                {r.info && <div className={clsx('line-clamp-3', r.status === 'failed' ? 'text-danger' : 'text-fg-ghost')}>{r.info}</div>}
                <div className="text-fg-ghost">{clock(r.created)}</div>
                {r.log.map((l, i) => (
                  <div key={i}>
                    <span className="text-fg-ghost">{clock(l.t)}</span> {l.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      {(hidden > 0 || more) && (
        <button className="btn-ghost btn-sm mt-1 w-full" onClick={() => setMore(!more)}>
          {more ? 'Show less' : `View more (${hidden})`}
        </button>
      )}
    </div>
  )
}

/** A run waiting on you ("ask me"): pick which cards go on. Floats over the canvas. */
export function DecisionCard() {
  const run = useStudio((s) => s.runs.find((r) => r.status === 'waiting' && r.question))
  const stacks = useStudio((s) => s.stacks)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // Below an open vector card's toolbar, which sits at the top too.
  const below = !!useOpenView()
  useEffect(() => setPicked([]), [run?.id])
  if (!run?.question) return null
  const q = run.question
  return (
    <div
      className={clsx('popover absolute left-1/2 z-(--z-menu) w-[640px] max-w-[90%] -translate-x-1/2 border-sel/40', below ? 'top-24' : 'top-3')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-2">
        <span className="rounded-inner bg-sel/20 px-2 py-0.5 text-caption font-medium text-sel-fg">{run.name}</span>
        <span className="text-body text-fg">{q.text}</span>
        <span className="text-callout text-fg-faint">(suggested {q.pick})</span>
        <button className="btn-ghost btn-icon ml-auto" title="Stop this run" onClick={() => attempt(() => api.cancelRun(run.id))}>
          <X className="size-4" />
        </button>
      </div>
      <div className="grid max-h-[50vh] grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 overflow-y-auto">
        {q.choices.map((id) => {
          const s = stacks[id]
          const on = picked.includes(id)
          return (
            <button
              key={id}
              onClick={() => setPicked((p) => (on ? p.filter((x) => x !== id) : [...p, id]))}
              onDoubleClick={() => focusStacks([id])}
              className={clsx('relative overflow-hidden rounded-pop border-2 transition-colors', on ? 'border-sel' : 'border-line hover:border-line-strong')}
              title={`${s?.label || id} (double-click to find on the canvas)`}
            >
              {s?.image ? <img src={fileUrl(s.image.thumb)} className="checker aspect-square w-full object-contain" /> : <div className="aspect-square w-full bg-control" />}
              {on && <Check className="absolute right-1 top-1 size-4 rounded-full bg-sel p-0.5 text-on-accent" />}
              <div className="truncate px-1 py-0.5 text-left text-caption text-fg-muted">{s?.label || id}</div>
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-callout text-fg-faint">{picked.length} picked</span>
        <button className="btn-ghost" onClick={() => setPicked(q.choices)}>
          All
        </button>
        <button
          className="btn-ai ml-auto"
          disabled={!picked.length || busy}
          onClick={async () => {
            setBusy(true)
            await attempt(() => api.resolveRun(run.id, picked))
            setBusy(false)
          }}
        >
          Continue with {picked.length}
        </button>
      </div>
    </div>
  )
}


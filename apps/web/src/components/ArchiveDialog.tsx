import { useEffect, useState } from 'react'
import { Archive, Loader2, Trash2, Undo2, X } from 'lucide-react'
import { api, fileUrl } from '../lib/api'
import { kindSpec, type ArchiveItem } from '../lib/types'
import { kindView } from '../kinds'
import { focusWhenThere } from '../kinds/chat'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { attempt, notify } from '../studio/store'
import { useModal } from './useModal'
import { IconButton } from './ui'

const DAY = 86_400_000
const startOfDay = (t: number) => new Date(t).setHours(0, 0, 0, 0)

/** "Today", "Yesterday", "Monday 24 October" (with the year when it isn't this one). */
export function dayLabel(t: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const d = new Date(t)
  return d.toLocaleDateString(undefined, {
    weekday: days < 7 ? 'long' : 'short', day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
  })
}

/** The items by the day they were deleted, newest day first (the items come newest first). */
function byDay(items: ArchiveItem[]) {
  const days: { day: number; items: ArchiveItem[] }[] = []
  for (const it of items) {
    const day = startOfDay(it.deleted)
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(it)
    else days.push({ day, items: [it] })
  }
  return days
}

/** One archived card or picture: its picture (a chat: its latest answer), how many versions it had, and Re-insert. */
export function ArchiveTile({ item, busy, onReinsert }: { item: ArchiveItem; busy?: boolean; onReinsert?: () => void }) {
  const v = kindView(item.kind)
  const words = !item.image && item.kind === 'chat'
  const name = item.label || item.text || (item.type === 'image' ? 'Picture' : kindSpec(item.kind).label)
  return (
    <div className="group flex min-w-0 flex-col gap-1">
      <div className={`relative grid aspect-square place-items-center overflow-hidden rounded-pop border border-line ${words ? 'bg-raised' : 'checker'}`}>
        {item.image ? (
          <img src={fileUrl(item.image.thumb)} className="size-full object-contain" loading="lazy" draggable={false} />
        ) : !words ? (
          <v.icon className="size-6 text-fg-ghost" />
        ) : (
          <div className="flex size-full flex-col gap-2 p-3">
            <v.icon className={`size-4 shrink-0 ${v.iconClass ?? ''}`} />
            <span className="line-clamp-6 text-caption text-fg-muted">{item.text.replace(/[*_`#>]+/g, '') || 'No messages'}</span>
          </div>
        )}
        {item.versions > 1 && <span className="chip pointer-events-none absolute left-2 top-2">{item.versions} versions</span>}
        {onReinsert && (
          <button
            className="btn-primary btn-sm absolute right-2 bottom-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            disabled={busy}
            title={item.type === 'card' ? 'Put the card back on the board, where it was' : 'Put the picture on the board as a new card'}
            onClick={onReinsert}
          >
            {busy ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />} Re-insert
          </button>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1 text-caption">
        <v.icon className="size-3 shrink-0 text-fg-faint" />
        <span className="min-w-0 flex-1 truncate text-fg-2" title={name}>
          {name}
        </span>
        <span className="shrink-0 tabular-nums text-fg-ghost">{new Date(item.deleted).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
    </div>
  )
}

/** The Archive: cards deleted from the board (chats and notes too) and pictures no card holds any more, in a grid by
 *  the day they were deleted. They stay on disk until cleared; Re-insert puts one back on the board. */
export function ArchiveDialog({ onClose }: { onClose: () => void }) {
  const modal = useModal(onClose)
  const [data, setData] = useState<{ items: ArchiveItem[]; bytes: number } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const load = () => api.archive().then(setData, (e: Error) => setError(e.message))
  useEffect(() => void load(), [])

  const reinsert = async (it: ArchiveItem) => {
    setBusy(it.id)
    if (it.type === 'card') mountedLeafer?.sync.restored(it.id)
    const r = await attempt(() => api.reinsert([it.id]))
    setBusy('')
    if (!r?.cards.length) return
    setData((d) => d && { ...d, items: d.items.filter((x) => x.id !== it.id) })
    notify('Put back on the board')
    focusWhenThere(r.cards[0], 20, false)
  }
  const clear = async () => {
    if (!data) return
    if (!confirm(`Delete everything in the archive (${data.items.length} item${data.items.length === 1 ? '' : 's'}, ${mb(data.bytes)}) for good? This cannot be undone.`)) return
    setBusy('clear')
    const r = await attempt(api.purge)
    setBusy('')
    if (r) notify(`Archive cleared: freed ${mb(r.bytes)}`)
    load()
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={onClose}>
      <div className="material-sheet flex h-[calc(100dvh-32px)] max-h-[800px] w-[1040px] max-w-full flex-col p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">Archive</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="mb-4 t-hint">Cards deleted from the board and pictures no card holds any more. They stay on disk until you clear the archive.</div>
        <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4">
          {!data ? (
            <div className="grid h-40 place-items-center text-fg-faint">
              {error ? <span className="text-danger">{error}</span> : <Loader2 className="size-4 animate-spin" />}
            </div>
          ) : !data.items.length ? (
            <div className="grid h-full place-items-center text-center text-body text-fg-faint">
              <div className="flex flex-col items-center gap-2">
                <Archive className="size-6 text-fg-ghost" />
                Nothing in the archive. Cards you delete from the board show up here.
              </div>
            </div>
          ) : (
            byDay(data.items).map((d) => (
              <section key={d.day} className="pb-4">
                <div className="sticky top-0 z-1 flex items-baseline gap-2 bg-panel py-2">
                  <span className="text-body font-semibold text-fg">{dayLabel(d.day)}</span>
                  <span className="text-caption text-fg-faint">{d.items.length}</span>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-3">
                  {d.items.map((it) => (
                    <ArchiveTile key={`${it.type}:${it.id}`} item={it} busy={busy === it.id} onReinsert={() => void reinsert(it)} />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
        <div className="mt-4 flex items-center gap-2">
          {data && !!data.items.length && (
            <span className="text-callout text-fg-faint">
              {data.items.length} item{data.items.length === 1 ? '' : 's'} · {mb(data.bytes)} on disk
            </span>
          )}
          <button className="btn-danger ml-auto" disabled={!data?.items.length || !!busy} onClick={() => void clear()}>
            {busy === 'clear' ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} Clear archive
          </button>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`

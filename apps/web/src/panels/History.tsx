import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Copy, GitBranch, GitCommitHorizontal, History as HistoryIcon, Loader2, RotateCcw, Save } from 'lucide-react'
import { api, openProject, type GitStatus, type GitVersion } from '../lib/api'
import { serverEvents } from '../lib/events'
import { notify, studio, useStudio } from '../studio/store'
import { useModal } from '../components/useModal'
import { IconButton } from '../components/ui'

/** Ctrl+S anywhere in the project: show this panel and put the cursor in the message field. */
export const SAVE_VERSION_EVENT = 'artex:save-version'

function ago(ms: number) {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

const KIND: Record<string, string> = { M: 'changed', A: 'added', D: 'deleted', R: 'renamed', '?': 'new' }

/** Version history of the project (git): save a version, see past ones, restore one or open it as a copy. */
export function HistoryPanel({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [list, setList] = useState<GitVersion[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [onlyCard, setOnlyCard] = useState(false)
  const [restoring, setRestoring] = useState<{ v: GitVersion; card?: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const selected = useStudio((s) => s.selected)
  const stacks = useStudio((s) => s.stacks)
  const card = selected.length === 1 ? stacks[selected[0]] : undefined
  const filterCard = onlyCard && card ? card.id : ''

  const load = async () => {
    try {
      const s = await api.gitStatus()
      setStatus(s)
      setList(s.enabled ? (await api.gitLog(filterCard || undefined)).versions : [])
    } catch (e) {
      studio.set({ error: (e as Error).message })
    }
  }
  useEffect(() => {
    load()
    // The board changed: the list of changes did too (a moment later, once the files are written).
    let t = 0
    const off = serverEvents.on((e) => {
      if (e.type !== 'project' || e.project !== projectId) return
      clearTimeout(t)
      t = window.setTimeout(load, 900)
    })
    return () => {
      off()
      clearTimeout(t)
    }
  }, [projectId, filterCard])
  useEffect(() => {
    const focus = () => setTimeout(() => input.current?.focus(), 0)
    addEventListener(SAVE_VERSION_EVENT, focus)
    return () => removeEventListener(SAVE_VERSION_EVENT, focus)
  }, [])

  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label)
    try {
      await fn()
      if (done) notify(done)
    } catch (e) {
      studio.set({ error: (e as Error).message })
    } finally {
      setBusy('')
      load()
    }
  }
  const save = () => run('Saving…', () => api.gitSave(message).then(() => setMessage('')), 'Saved a version')

  if (!status) return <div className="p-3 text-body text-fg-faint">Loading…</div>

  if (!status.git) {
    return (
      <div className="p-3 text-body text-fg-muted">
        Version history uses Git, which isn't installed on this computer.
        <a className="mt-2 block text-sel-fg underline" href="https://git-scm.com/download/win" target="_blank" rel="noreferrer">
          Get Git for Windows
        </a>
      </div>
    )
  }

  if (!status.enabled) {
    return (
      <div className="flex flex-col gap-3 p-3 text-body text-fg-muted">
        <HistoryIcon className="size-6 text-fg-faint" />
        <div>
          <div className="mb-1 font-medium text-fg">Version history is off</div>
          Save versions of the board as you go, see every earlier one, and bring any of it back. It uses Git, so the
          project folder also works with GitHub and your other Git tools.
        </div>
        {!status.lfs && <div className="text-caption text-warn">Git LFS isn't installed: pictures will be stored in Git directly (fine, but the repository grows faster).</div>}
        <button className="btn-primary self-start" disabled={!!busy} onClick={() => run('Turning on…', () => api.gitEnable(), 'Version history is on')}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <GitCommitHorizontal className="size-3.5" />} {busy || 'Turn on version history'}
        </button>
      </div>
    )
  }

  const cards = status.changes.filter((c) => c.card)
  const files = status.changes.length - cards.length
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-3 text-caption text-fg-faint" title={status.root}>
        <GitBranch className="size-3" />
        <span className="truncate">{status.branch}</span>
        {status.upstream && (
          <span className="ml-auto flex items-center gap-2 tabular-nums" title={`Compared with ${status.upstream} as last fetched: push and pull with your Git tool`}>
            <span className="flex items-center">
              <ArrowUp className="size-3" />
              {status.ahead}
            </span>
            <span className="flex items-center">
              <ArrowDown className="size-3" />
              {status.behind}
            </span>
          </span>
        )}
      </div>

      {status.broken.length > 0 && (
        <div className="border-b border-line px-3 py-2 text-caption text-warn">
          <div className="mb-0.5 flex items-center gap-1 font-medium">
            <AlertTriangle className="size-3" /> Files with merge conflicts
          </div>
          {status.broken.map((b) => (
            <div key={b.path} className="truncate" title={b.why}>
              {b.path}
            </div>
          ))}
          <div className="mt-1 text-fg-faint">These cards stay as they were until the conflict is fixed in your Git tool.</div>
        </div>
      )}

      <section className="border-b border-line px-3 pt-2 pb-3">
        <div className="mb-1 text-callout font-medium text-fg-muted">
          {status.changes.length ? `${status.changes.length} change${status.changes.length === 1 ? '' : 's'} since the last version` : 'No changes since the last version'}
        </div>
        {status.changes.length > 0 && (
          <div className="mb-2 max-h-28 overflow-y-auto text-caption text-fg-faint">
            {cards.slice(0, 30).map((c) => (
              <div key={c.path} className="truncate">
                {c.label} <span className="text-fg-ghost">· {KIND[c.kind] ?? c.kind}</span>
              </div>
            ))}
            {cards.length > 30 && <div>and {cards.length - 30} more cards</div>}
            {files > 0 && <div>{files} picture or project file{files === 1 ? '' : 's'}</div>}
          </div>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (status.changes.length && !busy) save()
          }}
        >
          <input
            ref={input}
            className="field min-w-0 flex-1"
            placeholder="What changed? (optional)"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={!status.changes.length}
          />
          <button className="btn-primary btn-icon" disabled={!status.changes.length || !!busy} title="Save a version (Ctrl+S)" aria-label="Save a version">
            {busy === 'Saving…' ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          </button>
        </form>
        {!status.identity && <div className="mt-1 text-caption text-warn">Git doesn't know your name yet: set user.name and user.email in Git, then save.</div>}
      </section>

      <div className="flex h-8 shrink-0 items-center pr-2 pl-3">
        <span className="text-caption font-semibold text-fg-2">Versions</span>
        {card && (
          <label className="ml-auto flex items-center gap-1 text-caption text-fg-faint" title="Only the versions that changed the selected card">
            <input type="checkbox" checked={onlyCard} onChange={(e) => setOnlyCard(e.target.checked)} />
            <span className="max-w-28 truncate">Only {card.label || card.id}</span>
          </label>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {!list.length && <div className="px-3 text-caption text-fg-faint">No versions yet.</div>}
        {list.map((v, i) => (
          <div key={v.sha} className="group flex gap-2 py-1 pr-2 pl-3 transition hover:bg-hover">
            <div className="h-10 w-14 shrink-0 overflow-hidden rounded-xs border border-line bg-canvas">
              {v.thumb && <img src={api.gitThumbUrl(v.sha)} className="h-full w-full object-cover" loading="lazy" draggable={false} />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-body text-fg-2" title={v.subject}>
                {v.subject}
              </div>
              <div className="truncate text-caption text-fg-faint" title={`${v.short} · ${new Date(v.time).toLocaleString()}`}>
                {i === 0 && !filterCard ? 'Latest · ' : ''}
                {v.author} · {ago(v.time)}
              </div>
            </div>
            <div className="flex shrink-0 flex-col opacity-0 transition group-hover:opacity-100">
              {!(i === 0 && !filterCard && !status.changes.length) && (
                <IconButton
                  size="sm"
                  icon={RotateCcw}
                  label={filterCard ? `Bring ${card?.label || 'this card'} back to this version` : 'Bring the project back to this version (saved as a new version; nothing is lost)'}
                  disabled={!!busy}
                  onClick={() => setRestoring({ v, card: filterCard || undefined })}
                />
              )}
              <IconButton
                size="sm"
                icon={Copy}
                label="Open this version as a separate project, to look at it without restoring"
                disabled={!!busy}
                onClick={() =>
                  run('Opening…', async () => {
                    const r = await api.gitCopy(v.sha)
                    openProject(r.id)
                  })
                }
              />
            </div>
          </div>
        ))}
      </div>
      {busy && busy !== 'Saving…' && (
        <div className="flex h-8 shrink-0 items-center gap-2 border-t border-line px-3 text-caption text-fg-muted">
          <Loader2 className="size-3 animate-spin" /> {busy}
        </div>
      )}
      {restoring && (
        <RestoreDialog
          v={restoring.v}
          cardLabel={restoring.card ? card?.label || restoring.card : ''}
          unsaved={status.changes.length}
          onClose={() => setRestoring(null)}
          onRestore={(changes) => {
            const r = restoring
            setRestoring(null)
            run('Restoring…', () => api.gitRestore(r.v.sha, r.card, changes), `Restored “${r.v.subject}”`)
          }}
        />
      )}
    </div>
  )
}

/** Confirm a restore, saying what happens to changes not saved yet. */
function RestoreDialog(p: { v: GitVersion; cardLabel: string; unsaved: number; onClose: () => void; onRestore: (changes?: 'save' | 'discard') => void }) {
  const modal = useModal(p.onClose)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [p.onClose])
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50" onClick={p.onClose}>
      <div className="material-sheet w-[440px] p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-2 text-title3 font-semibold text-fg">{p.cardLabel ? `Restore ${p.cardLabel}?` : 'Restore this version?'}</h2>
        <p className="text-body text-fg-muted">
          {p.cardLabel ? `${p.cardLabel} goes back to how it was in` : 'The board goes back to'} “{p.v.subject}” ({new Date(p.v.time).toLocaleString()}). It's saved as a
          new version, so the current one stays in the history.
        </p>
        {p.unsaved > 0 && (
          <p className="mt-2 text-body text-warn">
            {p.unsaved} change{p.unsaved === 1 ? " isn't" : "s aren't"} saved as a version yet.
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={p.onClose}>
            Cancel
          </button>
          {p.unsaved > 0 ? (
            <>
              <button className="btn" onClick={() => p.onRestore('discard')} title="Drop the changes not saved yet">
                Discard changes and restore
              </button>
              <button autoFocus className="btn-primary" onClick={() => p.onRestore('save')}>
                Save them, then restore
              </button>
            </>
          ) : (
            <button autoFocus className="btn-primary" onClick={() => p.onRestore()}>
              <RotateCcw className="size-3.5" /> Restore
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { Loader2, Pencil, Trash2, X } from 'lucide-react'
import { api } from '../lib/api'
import type { MemoryNote, ProjectMemory } from '../lib/types'
import { useModal } from './useModal'
import { IconButton } from './ui'

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

/** A note: its text, where it came from and when; edit and remove on hover (edit: the text in a field, Save / Cancel). */
export function MemoryNoteRow({ note, onEdit, onRemove }: { note: MemoryNote; onEdit?: (text: string) => void; onRemove?: () => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft != null)
    return (
      <div className="flex flex-col gap-2 px-3 py-2">
        <textarea className="field min-h-16 resize-y" rows={3} value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} />
        <div className="flex justify-end gap-2">
          <button className="btn btn-sm" onClick={() => setDraft(null)}>
            Cancel
          </button>
          <button className="btn-primary btn-sm" disabled={!draft.trim() || draft === note.text} onClick={() => (onEdit?.(draft), setDraft(null))}>
            Save
          </button>
        </div>
      </div>
    )
  return (
    <div className="group flex items-start gap-2 py-1 pr-2 pl-3 hover:bg-hover">
      <div className="min-w-0 flex-1">
        <div className="whitespace-pre-wrap text-body text-fg-2">{note.text}</div>
        <div className="truncate text-caption text-fg-faint">
          {note.chat ? `From the chat “${note.title}”` : 'Written by you'} · {day(note.updated)}
        </div>
      </div>
      {(onEdit || onRemove) && (
        <span className="hidden shrink-0 gap-1 group-hover:flex">
          {onEdit && <IconButton icon={Pencil} size="sm" label="Edit the note" onClick={() => setDraft(note.text)} />}
          {onRemove && <IconButton icon={Trash2} size="sm" label="Forget it" onClick={onRemove} />}
        </span>
      )}
    </div>
  )
}

/** The project memory: notes the agent took from finished chats (deleted, a plan of theirs run, or left alone for an hour), which every chat
 *  reads. Notes can be edited, removed or written by hand; everything applies at once. */
export function MemoryDialog({ onClose }: { onClose: () => void }) {
  const [mem, setMem] = useState<ProjectMemory | null>(null)
  const [add, setAdd] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const modal = useModal(onClose)

  const run = async (fn: () => Promise<ProjectMemory>) => {
    setBusy(true)
    setError('')
    try {
      setMem(await fn())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void run(api.memory)
  }, [])
  const addNote = () => {
    if (!add.trim()) return
    void run(() => api.setMemory({ add }))
    setAdd('')
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={onClose}>
      <div className="material-sheet flex max-h-[calc(100dvh-32px)] w-[640px] max-w-full flex-col p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">Project memory</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="mb-4 t-hint">
          What earlier chats settled, so new chats know it: decisions, lists the agent made, rules. A chat is read a minute
          after it is deleted, when you run a plan it proposed, or once nothing has been said in it for an hour. You can also
          ask a chat to remember or forget something.
        </div>
        {!mem ? (
          <div className="grid h-40 place-items-center text-fg-faint">
            {error ? <span className="text-danger">{error}</span> : <Loader2 className="size-4 animate-spin" />}
          </div>
        ) : (
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <label className="flex items-center gap-2 text-body text-fg-2">
              <input type="checkbox" checked={mem.use} onChange={(e) => run(() => api.setMemory({ use: e.target.checked }))} />
              Chats remember (they read these notes and take new ones)
            </label>
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <span className="text-caption font-medium text-fg-faint">Notes</span>
                <span className="min-w-0 flex-1 truncate text-caption text-fg-ghost">
                  {mem.reading ? 'Reading a chat…' : mem.pending ? `${mem.pending} chat${mem.pending === 1 ? '' : 's'} to read when done` : ''}
                </span>
              </div>
              {mem.notes.length ? (
                <div className="flex flex-col overflow-hidden rounded-pop border border-line py-1">
                  {mem.notes.map((n) => (
                    <MemoryNoteRow
                      key={n.id}
                      note={n}
                      onEdit={(text) => run(() => api.setMemory({ edit: { id: n.id, text } }))}
                      onRemove={() => run(() => api.setMemory({ remove: n.id }))}
                    />
                  ))}
                </div>
              ) : (
                <div className="t-hint">No notes yet. Finished chats add them here.</div>
              )}
              <div className="flex items-center gap-2">
                <input
                  className="field min-w-0 flex-1"
                  value={add}
                  placeholder="Write a note (Product categories: Tools, Pots, Seeds…)"
                  onChange={(e) => setAdd(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && addNote()}
                />
                <button className="btn" disabled={!add.trim() || busy} onClick={addNote}>
                  Add
                </button>
              </div>
            </div>
            {error && <div className="rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-body text-danger">{error}</div>}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

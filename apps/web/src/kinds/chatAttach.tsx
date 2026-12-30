/** Attachments on a chat reply (kinds/chat.tsx), as in a chat app: cards with a picture (a small thumbnail) and other
 *  chats (a small chat tile: its title and latest answer). A reply carries the cards attached by hand (the paperclip
 *  in the reply box or the prompt bar opens a picker of the board's cards; Masked edit uses the same picker for its
 *  references) and the other cards selected with the chat
 *  (select the chat, then Shift-click cards); × takes one off. They go with the next reply only: the agent sees the
 *  pictures first and reads the chats' threads, and the message shows them above its bubble. */
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { Bot, Check, ImageOff, Paperclip, X } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import type { BoardStack } from '../lib/types'
import { usePopover } from '../components/usePopover'
import { useModal } from '../components/useModal'
import { attempt, studio, useStudio } from '../studio/store'
import { usePrompt } from '../studio/prompt'
import { mountedLeafer } from '../leafer/LeaferCanvas'

/** Cards attached by hand to each chat's next reply, until it is sent. */
const useHand = create<Record<string, string[]>>(() => ({}))

const setHand = (chat: string, ids: string[]) => useHand.setState({ [chat]: ids })

/** A card that can go with a reply: one with a picture, or another chat. */
const attachable = (s: BoardStack | undefined, chat: string): s is BoardStack => !!s && s.id !== chat && (s.kind === 'chat' || !!s.image)

/** The chat a selection replies in: the first selected chat (the other cards selected with it are attached). */
export function chatTarget(selected: string[], stacks: Record<string, BoardStack>): BoardStack | undefined {
  for (const id of selected) if (stacks[id]?.kind === 'chat') return stacks[id]
  return undefined
}

export interface Attachment {
  s: BoardStack
  /** Attached by hand (× takes it off the list), not selected with the chat (× leaves it out of this reply). */
  hand: boolean
}

function attachmentsOf(chat: string, hand: string[], selected: string[], stacks: Record<string, BoardStack>, excluded: string[]): Attachment[] {
  const out: Attachment[] = hand.map((id) => stacks[id]).filter((s) => attachable(s, chat)).map((s) => ({ s, hand: true }))
  if (chatTarget(selected, stacks)?.id === chat) {
    for (const id of selected) {
      const s = stacks[id]
      if (attachable(s, chat) && !excluded.includes(id) && !out.some((a) => a.s.id === id)) out.push({ s, hand: false })
    }
  }
  return out
}

/** What the chat's next reply carries: the cards attached by hand, then the others selected with it. */
export function useAttachments(chat: string): Attachment[] {
  const hand = useHand((t) => t[chat])
  const selected = useStudio((t) => t.selected)
  const stacks = useStudio((t) => t.stacks)
  const excluded = usePrompt((t) => t.excluded)
  return attachmentsOf(chat, hand ?? [], selected, stacks, excluded)
}

/** Attach cards to the chat's next reply by hand (a paste of prompt chips or a copied card); ones that cannot go with a
 *  reply, or are attached already, are skipped. */
export function attachCards(chat: string, ids: string[]) {
  const { stacks } = studio.get()
  const hand = useHand.getState()[chat] ?? []
  setHand(chat, [...hand, ...ids.filter((id, i) => attachable(stacks[id], chat) && !hand.includes(id) && ids.indexOf(id) === i)])
  usePrompt.setState({ excluded: usePrompt.getState().excluded.filter((id) => !ids.includes(id)) })
}

function detach(chat: string, a: Attachment) {
  if (a.hand) setHand(chat, (useHand.getState()[chat] ?? []).filter((id) => id !== a.s.id))
  else usePrompt.setState({ excluded: [...usePrompt.getState().excluded, a.s.id] })
}

/** Send a reply with its attachments. Once sent, the hand-attached list is cleared and only the chat stays selected, so
 *  the next reply starts with nothing attached. Returns whether it was sent. */
export async function sendReply(chat: string, text: string, brief = false) {
  const { selected, stacks } = studio.get()
  const cards = attachmentsOf(chat, useHand.getState()[chat] ?? [], selected, stacks, usePrompt.getState().excluded).map((a) => a.s.id)
  const ok = await attempt(() => api.reply(chat, text, cards, brief))
  if (!ok) return false
  setHand(chat, [])
  const card = mountedLeafer?.sync.cards.get(chat)
  if (card && studio.get().selected.length > 1) mountedLeafer!.app.editor.select(card)
  return true
}

/** One attachment: a picture's thumbnail, or a chat's tile (its title and latest answer). `md` in the thread, `sm` in a
 *  reply box. With `onRemove`, × shows on hover. */
export function AttachChip({ kind, label, thumb, text, size = 'sm', dim, title, onClick, onRemove }: {
  kind: string
  label: string
  thumb?: string
  text?: string
  size?: 'sm' | 'md'
  dim?: boolean
  title?: string
  onClick?: () => void
  onRemove?: () => void
}) {
  const chat = kind === 'chat'
  return (
    <span className={clsx('group relative flex shrink-0', dim && 'opacity-60')}>
      <button
        className={clsx(
          'overflow-hidden rounded-inner border border-line transition hover:border-fg-faint',
          size === 'md' ? 'h-12' : 'h-10',
          chat ? clsx('flex items-center gap-2 bg-raised px-2 text-left', size === 'md' ? 'w-48' : 'w-40') : clsx('checker grid place-items-center', size === 'md' ? 'w-12' : 'w-10'),
        )}
        title={title ?? label}
        onClick={onClick}
      >
        {chat ? (
          <>
            <Bot className="size-3.5 shrink-0 text-ai-fg" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-caption font-medium text-fg">{label || 'Agent'}</span>
              <span className="truncate text-caption text-fg-faint">{text || 'No answer yet'}</span>
            </span>
          </>
        ) : thumb ? (
          <img src={fileUrl(thumb)} className="size-full object-contain" loading="lazy" draggable={false} />
        ) : (
          <ImageOff className="size-4 text-fg-faint" />
        )}
      </button>
      {onRemove && (
        <button
          onClick={onRemove}
          className="absolute -right-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-control-on text-fg opacity-0 shadow-pop ring-1 ring-raised transition group-hover:opacity-100 focus-visible:opacity-100"
          aria-label="Remove from the reply"
          title="Remove from the reply"
        >
          <X className="size-2.5" />
        </button>
      )}
    </span>
  )
}

/** A board card as an attachment chip. */
export const chipOf = (s: BoardStack) => ({ kind: s.kind, label: s.label, thumb: s.image?.thumb, text: s.description })

/** The chips of the chat's next reply (nothing when it has none). */
export function AttachRow({ chat, className }: { chat: string; className?: string }) {
  const list = useAttachments(chat)
  if (!list.length) return null
  return (
    <div className={clsx('flex shrink-0 gap-2 overflow-x-auto pt-1', className)}>
      {list.map((a) => (
        <AttachChip
          key={a.s.id}
          {...chipOf(a.s)}
          title={`${a.s.label || (a.s.kind === 'chat' ? 'Agent' : 'Picture')}: ${a.hand ? 'attached' : 'selected with the chat'}`}
          onRemove={() => detach(chat, a)}
        />
      ))}
    </div>
  )
}

/** Pictures and chats listed in the picker at most (the newest first). */
const PICK_MAX = 48

/** The paperclip: a picker of the board's cards with a picture and its other chats; a click attaches or takes off. */
export function AttachButton({ chat, className }: { chat: string; className?: string }) {
  const attached = useAttachments(chat).map((a) => a.s.id)
  const toggle = (s: BoardStack) => {
    const hand = useHand.getState()[chat] ?? []
    if (hand.includes(s.id)) setHand(chat, hand.filter((id) => id !== s.id))
    else if (attached.includes(s.id)) usePrompt.setState({ excluded: [...usePrompt.getState().excluded, s.id] })
    else setHand(chat, [...hand, s.id])
  }
  return <CardPickButton className={className} title="Attach pictures or chats to the reply" picked={attached} can={(s) => attachable(s, chat)} onToggle={toggle} />
}

/** A paperclip that opens a picker of the board's cards (those `can` allows: pictures, and chats when it lets them);
 *  a click on one toggles it in `picked`. `inDialog`: over a full-screen editor. */
export function CardPickButton({ picked, can, onToggle, title, inDialog, className }: {
  picked: string[]
  can: (s: BoardStack) => boolean
  onToggle: (s: BoardStack) => void
  title: string
  inDialog?: boolean
  className?: string
}) {
  const [at, setAt] = useState<{ x: number; y: number; up: boolean } | null>(null)
  const pop = useRef<HTMLDivElement>(null)
  const root = usePopover<HTMLSpanElement>(!!at, () => setAt(null), pop)
  return (
    <span ref={root} className={clsx('flex shrink-0', className)}>
      <button
        className={clsx('btn-ghost btn-icon', at && 'bg-control-on text-fg')}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={!!at}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          const up = r.top > innerHeight / 2
          setAt(at ? null : { x: Math.max(8, Math.min(r.left, innerWidth - 296)), y: up ? r.top - 4 : r.bottom + 4, up })
        }}
      >
        <Paperclip className="size-3.5" />
      </button>
      {at && inDialog && <EscLayer onClose={() => setAt(null)} />}
      {at &&
        createPortal(
          <div
            ref={pop}
            className={clsx('popover fixed flex max-h-96 w-72 flex-col gap-2', inDialog ? 'z-(--z-modal-popover)' : 'z-(--z-popover)', at.up && '-translate-y-full')}
            style={{ left: at.x, top: at.y }}
            onKeyDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Picker picked={picked} can={can} onToggle={onToggle} />
          </div>,
          document.body,
        )}
    </span>
  )
}

/** Over a full-screen editor, Esc closes the picker, not the editor under it (the top dialog takes Esc). */
function EscLayer({ onClose }: { onClose: () => void }) {
  useModal(onClose)
  return null
}

function Picker({ picked: attached, can, onToggle: toggle }: { picked: string[]; can: (s: BoardStack) => boolean; onToggle: (s: BoardStack) => void }) {
  const stacks = useStudio((t) => t.stacks)
  const [q, setQ] = useState('')
  const find = q.trim().toLowerCase()
  const all = Object.values(stacks)
    .filter(can)
    .filter((s) => !find || `${s.label} ${s.image?.prompt ?? ''} ${s.kind === 'chat' ? s.description : ''}`.toLowerCase().includes(find))
    .sort((a, b) => b.created - a.created)
  const pictures = all.filter((s) => s.kind !== 'chat').slice(0, PICK_MAX)
  const chats = all.filter((s) => s.kind === 'chat').slice(0, PICK_MAX)
  const anyChat = Object.values(stacks).some((s) => s.kind === 'chat' && can(s))
  return (
    <>
      <input className="field" autoFocus placeholder={anyChat ? 'Find a card or chat…' : 'Find a card…'} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        {pictures.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="menu-label">Pictures</div>
            <div className="grid grid-cols-6 gap-1">
              {pictures.map((s) => {
                const on = attached.includes(s.id)
                return (
                  <button
                    key={s.id}
                    className={clsx('checker relative grid aspect-square place-items-center overflow-hidden rounded-inner border transition', on ? 'border-sel' : 'border-line hover:border-fg-faint')}
                    title={`${s.label || s.image?.prompt || 'Picture'}${on ? ' (attached: click to take it off)' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggle(s)}
                  >
                    <img src={fileUrl(s.image!.thumb)} className="size-full object-contain" loading="lazy" draggable={false} />
                    {on && (
                      <span className="absolute right-0.5 top-0.5 grid size-4 place-items-center rounded-full bg-sel text-on-accent">
                        <Check className="size-2.5" />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        {chats.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="menu-label">Chats</div>
            {chats.map((s) => {
              const on = attached.includes(s.id)
              return (
                <button key={s.id} className="menu-item" aria-pressed={on} title={s.description || undefined} onClick={() => toggle(s)}>
                  <Bot className="size-3.5 shrink-0 text-ai-fg" />
                  <span className="min-w-0 flex-1 truncate">{s.label || 'Agent'}</span>
                  {on && <Check className="size-3.5 shrink-0 text-sel-fg" />}
                </button>
              )
            })}
          </div>
        )}
        {!all.length && <div className="t-hint px-1 py-2">{find ? 'Nothing matches.' : 'Nothing on the board to pick yet.'}</div>}
      </div>
    </>
  )
}

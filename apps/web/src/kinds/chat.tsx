/** Chat card (docs/card-system.md §3.7): a thread with the agent. Answers about a card (an answer preset such as AI
 *  check, the agent asked about it) go in that card's chat; reply from the box in the card when it is selected, from its
 *  Inspector, or from the prompt bar with the chat selected, and the agent gets the thread so far. A reply that asks for
 *  work can come back with a run plan: its Run button opens the plan to check and start, and the run's result comes
 *  back into the thread (the chat is linked to the cards it made, so follow-ups see them). Branch from here on a message
 *  starts a new chat with the thread up to it. A reply can carry attachments, as in a chat app (kinds/chatAttach.tsx):
 *  pictures and other chats, attached with the paperclip or selected with the chat. Replaces the note card (old notes
 *  load as chats with one agent message). */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { Bot, Check, ChevronDown, ChevronUp, Copy, CornerDownLeft, GitBranch, ImageIcon, ImagePlus, Images, Loader2, Pencil, Play, Send, Sparkles, Undo2, X } from 'lucide-react'
import clsx from 'clsx'
import { api } from '../lib/api'
import { STEPS, type BoardChatMessage, type BoardPatch, type BoardStack, type ChatAction, type ChatPlan, type ChatToolCall, type ChatRef, type Step, type StepType } from '../lib/types'
import { NoteText } from '../components/CardParts'
import { CommitInput } from '../components/common'
import { ImageViewer } from '../components/ImageViewer'
import { useModal } from '../components/useModal'
import { IconButton, PanelHeader } from '../components/ui'
import { attempt, studio, useStudio } from '../studio/store'
import { ErrorHelp } from '../components/ErrorHelp'
import { focusStacks } from '../studio/boardView'
import { setDraft } from '../studio/prompt'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { CHAT_TEXT_SIZES, setChatTextSize, useChatTextSize } from './chatTextSize'
import { CANVAS, FONT } from '../lib/palette'
import type { KindView, OpenView, OverlayBox } from './types'
import { AttachButton, AttachChip, AttachRow, attachCards, chatTarget, sendReply } from './chatAttach'
import { pastedCards, plainOf, promptOfClip, refIdsOf } from '../components/RefInput'
import { ProposalCard } from '../components/ContextProposal'

/** Height of the chat's title bar (card units). */
export const CHAT_TITLE_H = 34

/** A plan proposed in a chat, waiting to be opened in the recipe editor (the prompt bar shows it). */
export const useChatPlan = create<{ plan: (ChatPlan & { goal: string; chat: string }) | null }>(() => ({ plan: null }))

/** Focus the reply box of a chat (selected first). */
export function focusReply(id: string) {
  const b = mountedLeafer
  const card = b?.sync.cards.get(id)
  if (b && card && studio.get().selected.join() !== id) b.app.editor.select(card)
  setTimeout(() => document.querySelector<HTMLTextAreaElement>(`[data-chat-reply="${id}"]`)?.focus(), 60)
}

/** Select a card once the board has it (a new one arrives with the next board patch): a chat with its reply box focused,
 *  any other card flown to. */
export function focusWhenThere(id: string, tries = 20, reply = true) {
  if (!mountedLeafer?.sync.cards.get(id)) {
    if (tries > 0) setTimeout(() => focusWhenThere(id, tries - 1, reply), 100)
  } else if (reply) focusReply(id)
  else focusStacks([id])
}

/** Double-click: the reply box, focused (nothing stays open). */
const replyView: OpenView = {
  id: 'chat',
  label: 'Reply',
  hint: 'Write a reply to the agent (double-click)',
  useCard: () => null,
  card: () => null,
  opens: () => true,
  enter: (_b, card) => focusReply(card.stack.id),
  exit: () => {},
}

export const chatView: KindView = {
  icon: Bot,
  iconClass: 'text-ai-fg',
  look: { fill: CANVAS.card, stroke: CANVAS.aiEdge, block: () => CANVAS.aiBlock },
  labelRow: false,
  draw(card, ctx, { w, h, cssW, overlaid }) {
    const s = card.stack
    ctx.fillStyle = CANVAS.cardLine
    ctx.fillRect(0, CHAT_TITLE_H - 1, w, 1)
    if (cssW < 50) return
    // Title and thread share the 12 px inset.
    ctx.font = `600 12px ${FONT}`
    ctx.fillStyle = CANVAS.aiFg
    ctx.fillText('✦', 12, 22)
    ctx.fillStyle = CANVAS.fg
    ctx.fillText(card.fit(ctx, s.label || 'Agent', w - 44, 'l'), 30, 22)
    // The thread: the overlay shows it; smaller than that, grey lines stand in for the text.
    if (overlaid) return
    ctx.fillStyle = s.busy ? CANVAS.aiSoft : CANVAS.blockLine
    for (let y = CHAT_TITLE_H + 16, i = 0; y < h - 12; y += 20, i++) ctx.fillRect(12, y, (w - 24) * (i % 4 === 3 ? 0.55 : 0.92), 7)
  },
  overlay: ChatOverlay,
  open: replyView,
  // The text inside chat cards zooms with the card; its size is one setting for every chat.
  actions: () => {
    const size = useChatTextSize.getState().size
    return {
      tools: [
        {
          label: 'Text size',
          sub: CHAT_TEXT_SIZES.map((v) => ({ label: `${Math.round(v * 100)}%`, on: v === size, run: () => setChatTextSize(v) })),
        },
      ],
    }
  },
  panel: ChatInspector,
}

const threadOf = (s: BoardStack): BoardChatMessage[] => s.thread ?? (s.description ? [{ role: 'agent', text: s.description, created: s.created }] : [])

/** Over a chat big enough on screen: Copy or Stop in its title bar, the thread (latest at the bottom; scrolls when
 *  selected) and, when selected, the reply box (with other cards selected too: only the chat replied in, the first
 *  selected; the others are its attachments). All in board space: laid out in text px and scaled with the card (the
 *  title bar's buttons by the zoom, as the title drawn on the card; the thread and reply box also by the chat text size). */
function ChatOverlay({ s, box: p, selected }: { s: BoardStack; box: OverlayBox; selected: boolean }) {
  const size = useChatTextSize((t) => t.size)
  const target = useStudio((t) => (selected ? chatTarget(t.selected, t.stacks)?.id : undefined))
  const sel = selected && target === s.id
  const f = p.k * size
  const title = CHAT_TITLE_H * p.k
  const thread = threadOf(s)
  const last = [...thread].reverse().find((m) => m.role === 'agent')
  const inTitle = (right: number) => ({ left: p.x + p.w - right * p.k, top: p.y + title / 2 - 11 * p.k, transform: `scale(${p.k})` })
  // Ctrl+wheel (a pinch) over the thread or the reply box zooms the board, never the whole page; a plain wheel scrolls
  // the thread while the chat is selected.
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = body.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      const board = mountedLeafer?.app.view
      if (board instanceof HTMLElement) board.dispatchEvent(new WheelEvent('wheel', e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  return (
    <div>
      {last && !s.busy && <CopyText text={last.text} style={inTitle(30)} />}
      {s.busy && (
        <button
          className="pointer-events-auto absolute origin-top-left rounded-inner px-2 py-0.5 text-caption text-fg-muted transition hover:bg-danger hover:text-on-accent"
          style={inTitle(48)}
          onClick={() => attempt(() => api.stopStack(s.id))}
        >
          Stop
        </button>
      )}
      <div
        ref={body}
        className="absolute flex origin-top-left flex-col"
        style={{ left: p.x, top: p.y + title, width: p.w / f, height: Math.max(0, p.h - title) / f, transform: `scale(${f})` }}
      >
        <div className="min-h-0 flex-1">
          <Thread s={s} thread={thread} scroll={sel} />
        </div>
        {sel && (
          <div className="pointer-events-auto shrink-0 px-3 pb-3">
            <ReplyBox s={s} />
          </div>
        )}
      </div>
    </div>
  )
}

/** The messages, oldest first, kept scrolled to the latest. */
function Thread({ s, thread, scroll, className }: { s: BoardStack; thread: BoardChatMessage[]; scroll: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread.length, s.busy])
  return (
    <div
      ref={ref}
      className={clsx('flex h-full flex-col gap-4 p-3', scroll ? 'pointer-events-auto cursor-text overflow-y-auto' : 'overflow-hidden', className)}
      onWheel={scroll ? (e) => e.stopPropagation() : undefined}
    >
      {thread.map((m, i) => (
        <Message key={i} m={m} at={i} chat={s.id} latest={i === thread.length - 1 && !s.busy} ask={[...thread.slice(0, i)].reverse().find((x) => x.role === 'you')?.text ?? ''} />
      ))}
      {s.busy ? (
        <div className="shimmer self-start rounded-inner text-callout text-ai-fg">{s.status || 'Writing…'}</div>
      ) : s.error ? (
        <div className="flex flex-col items-start gap-2">
          <div className="text-callout text-danger">{s.error}</div>
          <ErrorHelp
            error={s.error}
            onRetry={thread[thread.length - 1]?.role === 'you' || thread[thread.length - 1]?.tools ? () => void attempt(() => api.retryAnswer(s.id)) : undefined}
          />
          {(thread[thread.length - 1]?.role === 'you' || !!thread[thread.length - 1]?.tools) && (
            <button className="btn-outline btn-sm pointer-events-auto" title="Ask the agent again" onClick={() => void attempt(() => api.retryAnswer(s.id))}>
              Retry
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

/** `ask`: the artist's message this one answers (a plan's input text); `chat`: the chat it is in (a plan runs on its cards);
 *  `at`: its place in the thread (Branch keeps the thread up to it); `latest`: the last message (its Copy, Insert and
 *  Branch always show; on the others, on hover). The pictures a message is about show above it
 *  (yours) or under a run's result (the cards it made; the chat is linked to them, so the next reply sees them). */
function Message({ m, at, chat, ask, latest }: { m: BoardChatMessage; at: number; chat: string; ask: string; latest: boolean }) {
  if (m.role === 'you') {
    return (
      <div className="ml-8 flex flex-col items-end gap-1 self-end">
        {m.refs?.length ? <RefThumbs chat={chat} refs={m.refs} end /> : null}
        <div className="selectable-text whitespace-pre-wrap rounded-pop bg-control px-3 py-2 text-body text-fg">{m.text}</div>
      </div>
    )
  }
  const branch = async () => {
    const r = await attempt(() => api.branchChat(chat, at))
    if (r) focusWhenThere(r.id)
  }
  return (
    <div className="group flex flex-col items-start gap-2">
      {m.run ? <RunResult chat={chat} name={m.run} refs={m.refs ?? []} /> : <NoteText text={m.text} />}
      {m.tools?.map((t) => <ToolCallCard key={t.id} chat={chat} call={t} />)}
      {m.plan && <PlanCard plan={m.plan} ask={ask} chat={chat} />}
      {m.actions?.length ? <ActionChips chat={chat} ask={ask} actions={m.actions} /> : null}
      {m.context && <ProposalCard chat={chat} at={at} c={m.context} />}
      <div className={clsx('pointer-events-auto -ml-2 flex', !latest && 'invisible group-hover:visible')}>
        {!m.run && <CopyButton text={m.text} />}
        {!m.run && (
          <button className="btn-ghost btn-sm btn-icon" title="Put this answer in the prompt bar (replaces what is there)" onClick={() => setDraft({ text: m.text })}>
            <CornerDownLeft className="size-3" />
          </button>
        )}
        <button className="btn-ghost btn-sm btn-icon" title="Branch from here: a new chat with the thread up to here (this one stays as it is)" onClick={() => void branch()}>
          <GitBranch className="size-3" />
        </button>
      </div>
    </div>
  )
}

const stepLabel = (type: string) => STEPS[type as StepType]?.label ?? type

/** Compact run-plan card in a chat message: shows the plan name, action-type summary and step count with a direct
 *  Run button and an expand toggle for full step details (and an Edit steps button to open the full editor). */
export function PlanCard({ plan, ask, chat }: { plan: ChatPlan; ask: string; chat: string }) {
  const [expanded, setExpanded] = useState(false)
  const [state, setState] = useState<'idle' | 'starting' | 'started'>('idle')
  const types = [...new Set(plan.steps.map((s) => stepLabel(s.type)))]
  const kindSummary = types.length <= 2 ? types.join(', ') : `${types.slice(0, 2).join(', ')} +${types.length - 2}`
  const stepCount = `${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}`

  const runNow = async () => {
    if (!chat) return useChatPlan.setState({ plan: { ...plan, goal: ask, chat } })
    setState('starting')
    const ok = await attempt(() => api.startRun({ name: plan.name, steps: plan.steps as Step[], input: ask, chat, maxImages: plan.maxImages }))
    setState(ok ? 'started' : 'idle')
  }

  return (
    <div className="pointer-events-auto flex w-full flex-col overflow-hidden rounded-pop border border-ai/35 bg-ai/10">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-callout font-medium text-fg" title={plan.name}>{plan.name}</span>
          <span className="truncate text-caption text-fg-muted" title={plan.explanation || undefined}>{kindSummary} · {stepCount}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton size="sm" icon={expanded ? ChevronUp : ChevronDown} label={expanded ? 'Hide details' : 'Show run details'} onClick={() => setExpanded((v) => !v)} />
          <button type="button" className="btn-ai btn-sm" disabled={state === 'starting'} title={plan.explanation || 'Run this plan now'} onClick={() => void runNow()}>
            {state === 'starting' ? <Loader2 className="size-3 animate-spin" /> : state === 'started' ? <Check className="size-3" /> : <Play className="size-3" />}
            {state === 'starting' ? 'Starting…' : state === 'started' ? 'Started' : 'Run'}
          </button>
        </div>
      </div>
      {expanded && (
        <div className="flex flex-col gap-2 border-t border-ai/20 px-3 py-2">
          {plan.explanation && <div className="text-caption text-fg-2">{plan.explanation}</div>}
          <ol className="flex flex-col gap-1">
            {plan.steps.map((s, i) => {
              const detail = String(s.params?.prompt ?? s.params?.brief ?? s.note ?? '').trim()
              return (
                <li key={i} className="flex items-start gap-2 text-caption">
                  <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-control text-caption font-medium tabular-nums text-fg-2">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-fg">{stepLabel(s.type)}</span>
                    {detail && <span className="text-fg-muted"> — {detail}</span>}
                  </div>
                </li>
              )
            })}
          </ol>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-caption text-fg-faint">Max {plan.maxImages} image{plan.maxImages === 1 ? '' : 's'}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => useChatPlan.setState({ plan: { ...plan, goal: ask, chat } })}>
              <Pencil className="size-3" /> Edit steps
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The one-click next steps under an answer (Edit image, Create image…): a click starts it as a run on the chat's
 *  cards (its result comes back into the thread); Shift-click opens it to check first. */
export function ActionChips({ chat, ask, actions }: { chat: string; ask: string; actions: ChatAction[] }) {
  const [started, setStarted] = useState<number[]>([])
  const start = async (a: ChatAction, i: number, check: boolean) => {
    if (check || !chat) return useChatPlan.setState({ plan: { ...a.plan, goal: ask, chat } })
    setStarted((x) => [...x, i])
    const ok = await attempt(() => api.startRun({ name: a.label, steps: a.plan.steps as Step[], input: ask, chat, maxImages: a.plan.maxImages }))
    if (!ok) setStarted((x) => x.filter((j) => j !== i))
  }
  return (
    <div className="pointer-events-auto flex max-w-full flex-wrap gap-1">
      {actions.map((a, i) => {
        const Icon = a.plan.steps.some((s) => s.type === 'edit') ? Pencil : a.plan.steps.some((s) => s.type === 'generate') ? ImagePlus : Sparkles
        const on = started.includes(i)
        const prompt = a.plan.steps.map((s) => String(s.params?.prompt ?? s.note ?? s.type)).join('\n')
        return (
          <button key={i} className="chip chip-ai" disabled={on} title={`${prompt}\n\nClick: start it. Shift-click: check it first.`} onClick={(e) => void start(a, i, e.shiftKey)}>
            {on ? <Check className="size-3.5" /> : <Icon className="size-3.5" />} {a.label}
          </button>
        )
      })}
    </div>
  )
}

const TOOL_STATUS: Record<ChatToolCall['status'], string> = { waiting: 'Waiting for you', approved: 'Running', denied: 'Not allowed', done: 'Done', failed: 'Failed' }

/** A tool of a connected MCP server the agent asked to use: what it would be sent, and, while it waits, Allow or
 *  Don't allow. */
export function ToolCallCard({ chat, call }: { chat: string; call: ChatToolCall }) {
  const [busy, setBusy] = useState(false)
  const decide = async (allow: boolean) => {
    setBusy(true)
    await attempt(() => api.decideToolCall(chat, call.id, allow))
    setBusy(false)
  }
  return (
    <div className="pointer-events-auto flex w-full flex-col gap-2 rounded-pop border border-ai/35 bg-ai/10 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-callout font-medium text-fg" title={`${call.server}: ${call.tool}`}>
          {call.tool} <span className="font-normal text-fg-muted">· {call.server}</span>
        </span>
        <span className={clsx('shrink-0 text-caption', call.status === 'failed' ? 'text-danger' : call.status === 'waiting' ? 'text-warn' : 'text-fg-faint')}>{TOOL_STATUS[call.status]}</span>
      </div>
      <code className="selectable-text max-h-24 overflow-y-auto break-all rounded-field bg-raised px-2 py-1 text-caption text-fg-muted">{call.args}</code>
      {call.result && <div className="selectable-text line-clamp-3 break-all text-caption text-fg-muted">{call.result}</div>}
      {call.status === 'waiting' && (
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void decide(false)}>
            Don't allow
          </button>
          <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void decide(true)}>
            Allow once
          </button>
        </div>
      )}
    </div>
  )
}

/** A run's result in the thread: its name and the pictures of the cards it made. */
function RunResult({ chat, name, refs }: { chat: string; name: string; refs: ChatRef[] }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex items-center gap-1 text-callout text-fg-muted">
        <Images className="size-3.5 text-ai-fg" /> Ran {name}: {refs.length} card{refs.length === 1 ? '' : 's'}
      </div>
      {refs.length > 0 && <RefThumbs chat={chat} refs={refs} />}
    </div>
  )
}

/** The pictures and chats a message is about (its attachments). Click: the card on the canvas; a deleted card's
 *  picture full screen, to put it back; a deleted chat, back on the canvas; one cleared from the project: an error. A
 *  card off the canvas is dimmed. */
function RefThumbs({ chat, refs, end }: { chat: string; refs: ChatRef[]; end?: boolean }) {
  const stacks = useStudio((t) => t.stacks)
  const open = async (r: ChatRef) => {
    if (r.onBoard && stacks[r.card]) focusStacks([r.card])
    else if (r.kind === 'chat') {
      const res = await attempt(() => api.restoreRef(chat, r.card, ''))
      if (res) focusWhenThere(res.id, 20, false)
    } else if (r.image) useRefView.setState({ view: { chat, ref: r } })
    else studio.set({ error: 'This picture is gone: its card was deleted and the picture cleared from the project' })
  }
  return (
    <div className={clsx('pointer-events-auto flex max-w-full flex-wrap gap-1', end && 'justify-end')}>
      {refs.map((r, i) => {
        const on = stacks[r.card]
        const isChat = r.kind === 'chat'
        const label = on?.label || r.label || (isChat ? 'Agent' : 'Picture')
        return (
          <AttachChip
            key={i}
            kind={isChat ? 'chat' : 'image'}
            label={label}
            thumb={r.image?.thumb}
            text={isChat ? on?.description || r.text : undefined}
            size="md"
            dim={!r.onBoard}
            title={r.onBoard ? `${label}: go to the ${isChat ? 'chat' : 'card'}` : isChat ? `${label}: not on the canvas (click to put it back)` : r.image ? `${label}: not on the canvas (view it and put it back)` : 'This picture is gone'}
            onClick={() => void open(r)}
          />
        )
      })}
    </div>
  )
}

/** A picture a chat is about whose card is not on the canvas, opened from its thumbnail. */
const useRefView = create<{ view: { chat: string; ref: ChatRef } | null }>(() => ({ view: null }))

/** Full screen: the picture, and Put back on the canvas (the card comes back, or a new one beside the chat). Mounted once. */
export function ChatRefView() {
  const view = useRefView((t) => t.view)
  return view?.ref.image ? createPortal(<RefView chat={view.chat} r={view.ref} onClose={() => useRefView.setState({ view: null })} />, document.body) : null
}

function RefView({ chat, r, onClose }: { chat: string; r: ChatRef; onClose: () => void }) {
  const modal = useModal(onClose)
  const [busy, setBusy] = useState(false)
  const putBack = async () => {
    setBusy(true)
    const res = await attempt(() => api.restoreRef(chat, r.card, r.image!.id))
    setBusy(false)
    if (!res) return
    onClose()
    focusWhenThere(res.id, 20, false)
  }
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) flex flex-col bg-canvas">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2">
        <ImageIcon className="size-4 text-fg-muted" />
        <span className="text-body font-semibold text-fg">{r.label || 'Picture'}</span>
        <span className="text-callout text-fg-faint">Not on the canvas</span>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => void putBack()}>
            <Undo2 className="size-3.5" /> Put back on the canvas
          </button>
          <IconButton icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ImageViewer path={r.image!.file} checker cursor="grab" />
      </div>
    </div>
  )
}

/** Write a reply: Enter sends, Shift+Enter is a new line; the field grows with the text (up to about eight lines, then
 *  scrolls). The paperclip attaches pictures or other chats; what the reply carries shows above the field
 *  (kinds/chatAttach.tsx). */
function ReplyBox({ s }: { s: BoardStack }) {
  const [text, setText] = useState('')
  const send = async () => {
    const t = text.trim()
    if (!t || s.busy) return
    setText('')
    if (!(await sendReply(s.id, t))) setText(t)
  }
  return (
    <div className="flex flex-col justify-end gap-2" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <AttachRow chat={s.id} />
      <div className="flex shrink-0 items-end gap-2">
        <AttachButton chat={s.id} />
        <textarea
          data-chat-reply={s.id}
          rows={1}
          className="field field-sizing-content max-h-40 min-h-7 flex-1 resize-none"
          placeholder={s.busy ? 'The agent is answering…' : 'Reply to the agent…'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // Text copied from a prompt box with reference chips, or a card copied on the canvas: the cards are
            // attached and only the text goes in the field.
            const prompt = promptOfClip(e.clipboardData)
            const cards = prompt ? refIdsOf(prompt) : pastedCards(e.clipboardData)
            if (!cards) return
            e.preventDefault()
            attachCards(s.id, cards)
            const add = prompt ? plainOf(prompt, false).replace(/ {2,}/g, ' ') : ''
            const f = e.currentTarget
            const at = f.selectionStart + add.length
            setText(text.slice(0, f.selectionStart) + add + text.slice(f.selectionEnd))
            requestAnimationFrame(() => f.setSelectionRange(at, at))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <button className="btn-ai btn-icon" disabled={!text.trim() || s.busy} title="Send (Enter)" onClick={() => void send()}>
          <Send className="size-3.5" />
        </button>
      </div>
    </div>
  )
}

/** Copy the latest answer (the button in the title bar). */
function CopyText({ text, style }: { text: string; style: React.CSSProperties }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="pointer-events-auto absolute flex origin-top-left items-center rounded-inner p-1 text-caption text-fg-muted transition hover:bg-hover hover:text-fg"
      style={style}
      title="Copy the latest answer"
      onClick={() => navigator.clipboard.writeText(text).then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      })}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  )
}

/** Copy a message (its actions row). */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="btn-ghost btn-sm btn-icon"
      title="Copy"
      onClick={() => navigator.clipboard.writeText(text).then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      })}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  )
}

type StackPatch = NonNullable<BoardPatch['stacks']>[number]

/** The chat in the Inspector: the whole thread (each answer to copy, put in the prompt bar or branch from) and the
 *  reply box under it, as in a chat app. */
function ChatInspector({ s }: { s: BoardStack }) {
  const patch = (u: Omit<StackPatch, 'id'>) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, ...u }] }))
  const thread = threadOf(s)
  const about = s.origin ? studio.get().stacks[s.origin] : undefined
  return (
    <>
      <PanelHeader icon={Bot} iconClass="text-ai-fg">
        <CommitInput value={s.label} placeholder="Agent" onCommit={(v) => patch({ label: v })} className="min-w-0 flex-1 font-medium" />
      </PanelHeader>
      {about && <div className="border-b border-line px-3 py-2 text-caption text-fg-faint">About {about.label || about.id}</div>}
      <div className="min-h-0 flex-1">
        <Thread s={s} thread={thread} scroll />
      </div>
      <div className="border-t border-line p-3">
        <ReplyBox s={s} />
      </div>
    </>
  )
}

/** A chat plan as the recipe editor's draft. */
export const planDraft = (p: ChatPlan & { goal: string; chat: string }) => ({
  name: p.name, description: p.goal, input: 'both' as const, steps: p.steps as Step[], explanation: p.explanation, maxImages: p.maxImages, goal: p.goal, chat: p.chat,
})

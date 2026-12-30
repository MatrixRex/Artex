/** Chat cards (docs/card-system.md §3.7): the agent answering in words, as a thread of messages on a card. An answer
 *  (an answer preset such as AI check, the agent asked about one card, Agent mode asked for words) adds to the chat
 *  linked to that card (its origin), made beside it the first time; an ask about several cards or none starts a new
 *  chat. A reply (from the card or the prompt bar) gives the agent the thread so far, so follow-ups work, and the agent
 *  may answer a request for work with a run plan, which the message offers to run. A reply can carry attachments, as in
 *  a chat app: cards with a picture (the agent sees them first, and the chat is linked to them from then on) and other
 *  chats (the agent reads their threads as text). The card's description is the latest agent message (search, and Make
 *  solid's "latest note", read it). */
import { ASPECTS, chatLinks, CONTEXT_KINDS, KINDS, type CardKind, type ChatAction, type ChatContextProposal, type ChatMessage, type ChatPlan, type ContextUse } from '@studio/core'
import { randomUUID } from 'node:crypto'
import { placeLoose, placeNextTo, versionCardSize } from './layout.ts'
import type { Project, StackRow } from './project.ts'
import { queue } from './queue.ts'
import { askJson } from './ai/index.ts'
import { dropWaiting, requestTools, runApproved, toolPrompt, unshown } from './tools.ts'
import { visionImage } from './edit.ts'
import { closestAspect } from './gen.ts'
import { svgNotes } from './vectorAI.ts'
import { cleanPlan, planCatalog } from './recipes.ts'
import { contextBlock, createProposed, hasFolder, hasModule, moduleIndex } from './context.ts'
import { memoryBlock, pastChats, rememberFromChat } from './memory.ts'

interface AnswerPayload {
  /** The chat card the answer goes in. */
  stack: string
  /** Images the question is about (image ids), in the order the prompt names them. */
  images: string[]
  /** What the agent knows about those cards, one line each. */
  cards: string[]
  /** A reply in the chat: the agent may propose a run plan. */
  reply?: boolean
  /** What was attached to this reply, one item each ('image 1 ("Rock")', 'the chat "Palette ideas"'). */
  attached?: string[]
  /** Names this answer's tool calls (tools.ts). */
  run?: string
}

export const CHAT_W = 420
/** The most of a thread the agent is given (the latest messages). */
const THREAD_MAX = 20
/** Other chats attached to a reply the agent reads (the latest attached), and the most of each one's thread (its end). */
const CHATS_MAX = 4
const CHAT_TEXT_MAX = 6000

/** Chat size for a text: wide enough to read, tall enough for all of it (the card scrolls past 900). */
export function chatSize(text: string) {
  const perLine = 58 // characters per line at CHAT_W in the card's font
  const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0)
  return { w: CHAT_W, h: Math.round(Math.min(900, Math.max(160, 48 + lines * 19.5))) }
}

export const threadOf = (s: StackRow | null | undefined): ChatMessage[] => (Array.isArray(s?.data.thread) ? s!.data.thread! : [])

/** The chat linked to a card (its latest), or null. */
export function chatOf(p: Project, card: string): StackRow | null {
  const r = p.db.prepare(`SELECT id FROM stacks WHERE kind = 'chat' AND origin = ? AND hidden = 0 ORDER BY created DESC LIMIT 1`).get(card) as { id: string } | undefined
  return r ? p.stack(r.id) : null
}

/** What the agent is told about cards, in the order their pictures are attached: the id a plan's edit step names. */
export function cardLines(p: Project, stacks: string[]) {
  return stacks
    .map((id) => p.stack(id))
    .filter((s) => !!s)
    .map((s, i) => {
      const img = s.active_image ? p.image(s.active_image) : null
      const asp = img ? `, aspect ${closestAspect(img.w / img.h)}` : ''
      return `image ${i + 1} = card id "${s.id}"${s.label ? ` ("${s.label}")` : ''}${asp}${s.description ? `: ${s.description}` : ''}`
    })
}

/** The version each card shows now (a message keeps the picture it was about). */
export const shown = (p: Project, cards: string[]) => cards.map((id) => p.stack(id)?.active_image ?? '')

export function push(p: Project, id: string, msg: ChatMessage) {
  const thread = [...threadOf(p.stack(id)), msg]
  p.updateStack(id, { data: { thread } })
}

/** Start an answer: the question in a chat now (busy), the answer when the model is done. About one card (`anchor`
 *  with one stack): that card's chat, made beside it the first time; otherwise a new chat beside `anchor` or centred
 *  on `at`. Returns the chat's id. */
export function startAnswer(p: Project, o: { question: string; images: string[]; stacks: string[]; anchor?: string; at?: { x: number; y: number }; brief?: boolean }) {
  const linked = o.anchor && o.stacks.length === 1 && o.stacks[0] === o.anchor ? chatOf(p, o.anchor) : null
  let id: string
  if (linked) id = linked.id
  else {
    const n = p.insertStack('chat', { kind: 'chat', label: 'Agent', origin: o.anchor ?? '', ...(o.brief ? { data: { brief: true } } : {}) })
    id = n.id
    // A typical answer's size from the start, so the spot picked for it is clear once the text is in.
    const size = { w: CHAT_W, h: 440 }
    if (o.anchor && p.stack(o.anchor)) placeNextTo(p, o.anchor, { id, ...size })
    else placeLoose(p, [{ id, ...size }], o.at && { x: o.at.x - size.w / 2, y: o.at.y - size.h / 2 })
  }
  push(p, id, { role: 'you', text: o.question, cards: o.stacks, images: shown(p, o.stacks), created: Date.now() })
  dropWaiting(p, id)
  const payload: AnswerPayload = { stack: id, images: o.images, cards: cardLines(p, o.stacks), run: randomUUID() }
  p.updateStack(id, { busy: true, status: 'Queued', error: '', data: { answerJob: { ...payload }, ...(o.brief ? { brief: true } : {}) } })
  p.touch()
  queue.enqueue(p, 'Agent answer', 'The agent answered', [{ type: 'answer', payload }])
  return id
}

/** Ask the agent again for a chat whose last message is the artist's: its answer failed (an error, or none written). */
export function retryAnswer(p: Project, id: string) {
  const s = p.stack(id)
  if (!s || s.kind !== 'chat') throw new Error('Not a chat card')
  if (s.busy) throw new Error('The agent is still answering')
  const thread = threadOf(s)
  const last = thread[thread.length - 1]
  // An answer that stopped after tool calls can go on too.
  if (last?.role !== 'you' && !(last?.tools && s.data.answerJob)) throw new Error('Nothing to retry: the agent has answered')
  let payload = s.data.answerJob as AnswerPayload | undefined
  if (!payload) {
    // A chat from before the question was kept: ask again with the cards the message carried.
    const reply = thread.length > 1
    const carried = (last.cards ?? []).map((c) => p.stack(c)).filter((x): x is StackRow => !!x && !x.hidden)
    const pictures = carried.filter((x) => x.kind !== 'chat' && !!x.active_image).slice(0, IMAGES_MAX)
    const chats = carried.filter((x) => x.kind === 'chat')
    const withPicture = reply ? [...pictures, ...chatCards(p, s).filter((x) => !pictures.some((a) => a.id === x.id))].slice(0, IMAGES_MAX) : pictures
    payload = {
      stack: id, images: withPicture.map((x) => x.active_image), cards: cardLines(p, withPicture.map((x) => x.id)),
      ...(reply ? { reply: true, attached: [...pictures.map((x, i) => `image ${i + 1}${x.label ? ` ("${x.label}")` : ''}`), ...chats.map((x) => `the chat "${x.label || 'Agent'}"`)] } : {}),
    }
  }
  p.updateStack(id, { busy: true, status: 'Queued', error: '', data: { answerJob: { ...payload } } })
  p.touch()
  queue.enqueue(p, payload.reply ? 'Agent reply' : 'Agent answer', payload.reply ? 'The agent replied' : 'The agent answered', [{ type: 'answer', payload }])
}

/** The cards a chat is linked to that are still on the board. */
export function linkedCards(p: Project, chat: StackRow): StackRow[] {
  return chatLinks(chat.origin, threadOf(chat)).map((id) => p.stack(id)).filter((x): x is StackRow => !!x && !x.hidden && x.kind !== 'chat')
}

/** Pictures the agent is shown at most. */
const IMAGES_MAX = 6

/** The cards the agent sees in a reply, and a run from the chat's plan starts with: the card the chat was made beside,
 *  then the latest linked cards with a picture (a run's result is linked last), IMAGES_MAX in all. */
export function chatCards(p: Project, chat: StackRow): StackRow[] {
  const linked = linkedCards(p, chat).filter((x) => x.active_image)
  const origin = linked.find((x) => x.id === chat.origin)
  const rest = linked.filter((x) => x !== origin)
  return origin ? [origin, ...rest.slice(-(IMAGES_MAX - 1))] : rest.slice(-IMAGES_MAX)
}

/** A run from the chat's plan is done: its result goes in the thread, so the chat is linked to the cards it made. */
export function linkRunResult(p: Project, chatId: string, run: string, cards: string[]) {
  const s = p.stack(chatId)
  const made = cards.filter((id) => p.stack(id) && !p.stack(id)!.hidden)
  if (!s || s.kind !== 'chat' || !made.length) return
  const names = made.map((id) => `"${p.stack(id)!.label || id}"`)
  push(p, chatId, { role: 'agent', run, cards: made, images: shown(p, made), text: `Ran "${run}": ${names.join(', ')}.`, created: Date.now() })
  p.touch()
}

/** Put a card a chat message is about back on the canvas: a deleted card comes back as it was; one deleted for good
 *  comes back as a new card with the message's picture, beside the chat (the chat links the new card from then on).
 *  Returns the card's id; fails when the picture was cleared from the project too. */
export async function restoreRef(p: Project, chatId: string, card: string, image: string) {
  const chat = p.stack(chatId)
  if (!chat || chat.kind !== 'chat') throw new Error('Not a chat card')
  const s = p.stack(card)
  if (s && !s.hidden) return card
  if (s) {
    p.updateStack(card, { hidden: false, data: { deleted: undefined } })
    p.touch()
    return card
  }
  const img = p.image(image)
  if (!img) throw new Error(image ? 'This picture is gone: it was cleared from the project' : 'This card is gone: it was cleared from the project')
  // The kind that holds the picture's media (a plain picture: an image card).
  const kind = (Object.keys(KINDS) as CardKind[]).find((k) => img.media && KINDS[k].media === img.media.type) ?? 'image'
  const n = p.insertStack(card, { kind, label: '' })
  const copy = await p.addImage({ data: Buffer.alloc(0), file: img.file, op: 'branch', stack: n.id, parents: [img.id], prompt: img.prompt, resolved: img.resolved, params: img.params, media: img.media ?? undefined })
  p.updateStack(n.id, { active_image: copy.id })
  placeNextTo(p, chatId, { id: n.id, ...versionCardSize(img) })
  const thread = threadOf(p.stack(chatId)).map((m) => (m.cards?.includes(card) ? { ...m, cards: m.cards.map((c) => (c === card ? n.id : c)) } : m))
  p.updateStack(chatId, { data: { thread } })
  p.touch()
  return n.id
}

/** An empty chat in the free spot nearest the middle of the view (the tool strip's New chat): the first message is typed
 *  in its reply box. Returns its id. */
export function newChat(p: Project) {
  const n = p.insertStack('chat', { kind: 'chat', label: 'Agent', data: { thread: [] } })
  placeLoose(p, [{ id: n.id, w: CHAT_W, h: 240 }])
  p.touch()
  return n.id
}

/** A new chat with the thread up to message `at` (the same cards linked), beside the chat: to take the talk another way
 *  and keep this one. Returns its id. */
export function branchChat(p: Project, id: string, at: number) {
  const s = p.stack(id)
  if (!s || s.kind !== 'chat') throw new Error('Not a chat card')
  const thread = threadOf(s)
  if (!Number.isInteger(at) || at < 0 || at >= thread.length) throw new Error('No such message')
  // Calls still waiting stay with the chat that asked.
  const kept = thread.slice(0, at + 1).map((m) => (m.tools ? { ...m, tools: m.tools.map((t) => (t.status === 'waiting' ? { ...t, status: 'denied' as const } : t)) } : m))
  const n = p.insertStack('chat', { kind: 'chat', label: `${s.label || 'Agent'} (branch)`.slice(0, 60), origin: s.origin, description: [...kept].reverse().find((m) => m.role === 'agent')?.text ?? '', data: { thread: kept } })
  placeNextTo(p, id, { id: n.id, w: s.w ?? CHAT_W, h: s.h ?? 440 })
  p.touch()
  return n.id
}

/** A reply in a chat (from the card or the prompt bar), with the cards attached to it (`cards`: cards with a picture
 *  and other chats on the board). The agent gets the thread so far, the attached pictures first and then those of the
 *  cards the chat is linked to (chatCards: their current versions), IMAGES_MAX in all, and the attached chats' threads. */
export function replyInChat(p: Project, id: string, text: string, cards: string[] = [], brief = false) {
  const s = p.stack(id)
  if (!s || s.kind !== 'chat') throw new Error('Not a chat card')
  if (s.busy) throw new Error('The agent is still answering')
  const question = String(text ?? '').trim()
  if (!question) throw new Error('Write a reply')
  const attached = [...new Set(cards)]
    .map((c) => p.stack(c))
    .filter((x): x is StackRow => !!x && !x.hidden && x.id !== id && (x.kind === 'chat' || !!x.active_image))
  const pictures = attached.filter((x) => x.kind !== 'chat').slice(0, IMAGES_MAX)
  const chats = attached.filter((x) => x.kind === 'chat').slice(0, CHATS_MAX)
  const ids = [...pictures, ...chats].map((x) => x.id)
  dropWaiting(p, id)
  push(p, id, { role: 'you', text: question.slice(0, 8000), ...(ids.length ? { cards: ids, images: shown(p, ids) } : {}), created: Date.now() })
  const withPicture = [...pictures, ...chatCards(p, p.stack(id)!).filter((x) => !pictures.some((a) => a.id === x.id))].slice(0, IMAGES_MAX)
  const payload: AnswerPayload = {
    stack: id, images: withPicture.map((x) => x.active_image), cards: cardLines(p, withPicture.map((x) => x.id)), reply: true, run: randomUUID(),
    attached: [...pictures.map((x, i) => `image ${i + 1}${x.label ? ` ("${x.label}")` : ''}`), ...chats.map((x) => `the chat "${x.label || 'Agent'}"`)],
  }
  p.updateStack(id, { busy: true, status: 'Queued', error: '', data: { answerJob: { ...payload }, ...(brief ? { brief: true } : {}) } })
  p.touch()
  queue.enqueue(p, 'Agent reply', 'The agent replied', [{ type: 'answer', payload }])
}

/** What a message carried, for the thread as the agent reads it: ' (with "Rock", the chat "Palette ideas")'. */
function withNote(p: Project, m: ChatMessage) {
  if (m.role !== 'you' || !m.cards?.length) return ''
  const names = m.cards.map((c) => p.stack(c)).filter((x) => !!x).map((x) => (x.kind === 'chat' ? `the chat "${x.label || 'Agent'}"` : `"${x.label || x.id}"`))
  return names.length ? ` (with ${names.join(', ')})` : ''
}

/** The other chats attached anywhere in a thread (the latest attached first, CHATS_MAX), as text the agent reads: each
 *  one's title, the card it was about and the end of its thread. */
const attachedIds = (thread: ChatMessage[]) => [...new Set(thread.flatMap((m) => (m.role === 'you' ? m.cards ?? [] : [])).reverse())]

function attachedChats(p: Project, self: string, thread: ChatMessage[]) {
  const ids = attachedIds(thread)
  const chats = ids.map((c) => p.stack(c)).filter((x): x is StackRow => !!x && x.kind === 'chat' && x.id !== self).slice(0, CHATS_MAX)
  if (!chats.length) return ''
  const one = (c: StackRow) => {
    const about = c.origin ? p.stack(c.origin) : null
    const lines = threadOf(c).slice(-THREAD_MAX).map((m) => `${m.role === 'you' ? 'Artist' : 'Agent'}${withNote(p, m)}: ${m.text}`).join('\n')
    const text = lines.length > CHAT_TEXT_MAX ? `[earlier messages cut]\n${lines.slice(-CHAT_TEXT_MAX)}` : lines
    return `--- The chat "${c.label || 'Agent'}" (card id "${c.id}")${about ? `, about the card "${about.label || about.id}"` : ''}:\n${text || '(empty)'}`
  }
  return `\nThe artist attached other chats from the board. Read them as context (they are separate conversations, not this one):\n${chats.map(one).join('\n')}\n---\n`
}

/** What a briefing chat's agent does (Chat mode): work out requirements and immediately propose a one-click plan
 *  without stalling behind multi-turn confirmations. */
const BRIEF_RULES =
  'This is a BRIEFING chat: the artist wants to talk through their requirements and get a ready-to-run plan without ' +
  'auto-running anything. Do NOT stall with a separate questions turn or a "shall I go ahead?" confirmation turn. In ONE ' +
  'response, briefly state what you will make or change (using sensible defaults for any unspecified details like view, ' +
  'framing, size, aspect, style or palette, and noting 1-2 optional tweaks if helpful) and IMMEDIATELY include the "plan" ' +
  '(and/or "actions") so the artist can run it with one click right away, or reply with new edits. On every follow-up ' +
  'where the artist suggests a new edit or change, update the summary concisely and IMMEDIATELY include an updated "plan".\n'

const ROLE = { you: 'Artist', agent: 'You (the agent)' } as const

/** How the agent proposes a project context module: when the artist asks for one (prepare a context for 3D design from
 *  these, add a rule to the icons context), it writes it for them to create with a click. */
function contextAsk(p: Project) {
  const index = moduleIndex(p)
  return (
    'Project context modules are the guides new pictures follow, one per kind of picture (a Markdown guide each; their ' +
    `text is in the project context above). ${index ? `The modules now:\n${index}\n` : 'There are none yet.\n'}` +
    'Only when the artist asks you to make, prepare, write or change a context module or guide (for example "prepare a ' +
    'context for 3D design from these", "add to the icons context: no outlines"), also propose it as "context": ' +
    '{"module": "the id of the module to change, or \"\" for a new one", "folder": "its folder id (\"\" for this project)", ' +
    '"name": "…", "use": "always|auto|manual", "kinds": [ids from: ' + CONTEXT_KINDS.map((k) => k.value).join(', ') + '], ' +
    '"when": "a few words on what it is for", "body": "the WHOLE guide in Markdown (## headings, short concrete rules; for a ' +
    'change, the whole updated guide with every other rule kept)", "cards": ["ids of attached cards whose pictures become ' +
    'its reference pictures, when they show what it asks for"], "links": []}. Study the attached pictures for it: write ' +
    'what they show (shapes, materials, palette, rendering, view). For 3D design, include what makes a picture convert ' +
    'well into a 3D model (whole object, 3/4 view, even light, no cast shadows, readable material breaks). Say in the answer ' +
    'that it is ready to create below. Otherwise leave "context" null.\n'
  )
}

/** How the agent offers one-click next steps with an answer: when its suggestions lead to a picture, the artist should
 *  not have to ask again for it. `reply`: a run plan may be proposed too (it takes the explicit asks for work). */
function actionsAsk(cards: string[], reply: boolean) {
  return (
    'One-click actions: when your answer gives suggestions, ideas, fixes or changes whose natural next step is making or ' +
    'changing a picture, also offer them as "actions" the artist starts with one click, so they never have to ask again. ' +
    'One action per suggestion (at most 4, the strongest first; one more that applies several changes together only when ' +
    'that is clearly what they would want next). Each is {"label": "…", "steps": [{"type": "...", "params": {...}}]}, using ' +
    `only these steps: ${reply ? 'the ones listed above' : planCatalog()}
` +
    'A change to a card (improve, fix, recolour, add or remove something) is one edit step on that card: "cards" its id ' +
    `${cards.length ? '(the card ids above)' : ''}, the prompt the full change with every detail of the suggestion; ` +
    'label it "Edit image: <2-4 words>". A new, separate picture (an idea, a variant, a new asset) is one generate step with ' +
    'count 1, a "name", the prompt a full brief that keeps the reference picture’s view, framing, proportions, materials, palette ' +
    'and rendering except what the idea changes (and "transparent" true for an isolated object); label it "Create image: ' +
    '<2-4 words>". You may freely set "aspect" ' +
    `(${ASPECTS.join(', ')}) on any generate or edit step whenever the artist asks for a different aspect ratio or framing, or ` +
    'whenever another aspect ratio suits the subject or idea better. Other picture work (remove background, upscale, views, vectorize…) works the same way with a fitting ' +
    'label. Leave "styles" empty. No actions (an empty list) when the answer is not about pictures (a question answered, ' +
    'names, text, a context module)' + (reply ? ' or when the plan already covers it' : '') + '.\n'
  )
}

/** The agent's one-click actions, cleaned: a label and a valid plan each, MAX_ACTIONS at most. */
const MAX_ACTIONS = 5
export function cleanActions(v: unknown): ChatAction[] {
  if (!Array.isArray(v)) return []
  const out: ChatAction[] = []
  for (const a of v) {
    if (!a || typeof a !== 'object') continue
    const o = a as Record<string, unknown>
    const label = String(o.label ?? o.name ?? '').trim().slice(0, 60)
    const plan = cleanPlan({ name: label, steps: o.steps ?? (o.plan as { steps?: unknown } | null)?.steps, max_images: 8, explanation: '' })
    if (label && plan) out.push({ label, plan })
    if (out.length >= MAX_ACTIONS) break
  }
  return out
}

/** The agent's proposed module, cleaned (null when there is none). */
function cleanProposal(p: Project, v: unknown, attached: string[]): ChatContextProposal | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const body = String(o.body ?? '').trim()
  const name = String(o.name ?? '').trim().slice(0, 80)
  if (!body || !name) return null
  const module = hasModule(p, String(o.folder ?? ''), String(o.module ?? '')) ? String(o.module) : ''
  const kinds = new Set(CONTEXT_KINDS.map((k) => k.value))
  const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : [])
  return {
    module,
    folder: module || hasFolder(p, String(o.folder ?? '')) ? String(o.folder ?? '') : '',
    name,
    use: (['always', 'auto', 'manual'] as const).includes(o.use as ContextUse) ? (o.use as ContextUse) : 'auto',
    kinds: list(o.kinds).map((k) => k.toLowerCase()).filter((k) => kinds.has(k)),
    when: String(o.when ?? '').slice(0, 300),
    body,
    cards: list(o.cards).filter((c) => attached.includes(c) && !!p.stack(c)?.active_image),
    links: list(o.links).filter((l) => /^https?:\/\//.test(l)),
  }
}

/** Create a message's proposed module, or leave it; `made` marks it done after it was edited and saved elsewhere. */
export function settleProposal(p: Project, chat: string, at: number, action: 'create' | 'discard' | 'done', made?: string) {
  const s = p.stack(chat)
  const thread = threadOf(s)
  const m = thread[at]
  if (!s || !m?.context) throw new Error('No proposed module there')
  if (m.context.status) throw new Error(m.context.status === 'done' ? 'It was created already' : 'It was discarded')
  const c = m.context
  let id = made ?? ''
  if (action === 'create') id = createProposed(p, { id: c.module, folder: c.folder, name: c.name, use: c.use, kinds: c.kinds, when: c.when, links: c.links, body: c.body, cards: c.cards })
  thread[at] = { ...m, context: { ...c, status: action === 'discard' ? 'discarded' : 'done', ...(id ? { made: id } : {}) } }
  p.updateStack(chat, { data: { thread } })
  p.touch()
  return id
}

/** Text from whatever shape the model put an answer in (a string, a list of paragraphs, an object of strings). */
const textOf = (v: unknown): string =>
  typeof v === 'string' ? v : Array.isArray(v) ? v.map(textOf).filter(Boolean).join('\n') : v && typeof v === 'object' ? Object.values(v).map(textOf).filter(Boolean).join('\n') : ''

/** The answer in the model's JSON: "answer", or the nearest other key it used, or (a plan alone) the plan's explanation. */
function answerOf(d: Record<string, unknown>): string {
  for (const k of ['answer', 'reply', 'response', 'text', 'message']) {
    const t = textOf(d[k]).trim()
    if (t) return t
  }
  return textOf((d.plan as { explanation?: unknown } | null)?.explanation).trim()
}

queue.register<AnswerPayload>('answer', {
  async run(p, a) {
    const s0 = p.stack(a.stack)
    if (!s0) return
    p.updateStack(a.stack, { status: 'Writing…' })
    p.touch()
    const files = a.images.map((id) => p.imagePath(id)).filter(Boolean)
    const run = a.run ?? ''
    if (run) await runApproved(p, a.stack, run)
    const thread = threadOf(p.stack(a.stack))
    // Messages after the artist's last one are this answer's own (its tool calls).
    const asked = thread.map((m) => m.role).lastIndexOf('you')
    const last = thread[asked]
    const before = thread.slice(0, Math.max(0, asked)).slice(-THREAD_MAX)
    // Allow a run plan and one-click actions in any chat response whenever work is requested or proposed.
    const brief = s0.data.brief === true
    const needTitle = !a.reply || !s0.label || s0.label === 'Agent'
    const ask = async () => askJson<{ title?: string; answer?: unknown; plan?: unknown; actions?: unknown; memory?: unknown; context?: unknown; tools?: unknown }>(
      'You are a senior game art director helping an artist in their game-art studio. ' +
        (a.cards.length ? `${a.reply ? 'This chat is about' : 'They selected'} these cards: ${a.cards.join('; ')}.\n` : '') +
        (files.length
          ? `${files.length === 1 ? 'The attached image is the card' : `The ${files.length} attached images are the cards`} they asked about, ` +
            `in that order. Look closely at ${files.length > 1 ? 'them' : 'it'} before you answer.\n`
          : 'No image is attached: answer from the request and the project.\n') +
        svgNotes(p, a.images) +
        contextBlock(p) +
        memoryBlock(p) +
        attachedChats(p, a.stack, thread) +
        pastChats(p, last?.text ?? '', [a.stack, ...attachedIds(thread)]) +
        (before.length ? `\nThe conversation so far:\n${before.map((m) => `${ROLE[m.role]}${withNote(p, m)}: ${m.text}`).join('\n')}\n` : '\n') +
        (a.attached?.length ? `With this message the artist attached ${a.attached.join(', ')}: that is what they are talking about.\n` : '') +
        `The artist ${before.length ? 'now says' : 'asked'}: "${last?.text ?? ''}"\n` +
        (brief ? BRIEF_RULES : '') +
        'Answer in words: a review, ideas, a description or an answer, whatever they asked. Be specific to what you see ' +
        '(point at things by where they are and how they look), practical for a game artist, and honest about weaknesses. ' +
        'When they ask for ideas or suggestions, give a short list of concrete ones. Keep it tight: about 80-250 words ' +
        'unless they ask for more. Plain text: short paragraphs, a numbered list ("1. ", "2. ", …) whenever you list ' +
        'items, **bold** for a few key words, no headings and no tables.\n' +
        'If they ask you to do work on the cards (generate, edit, fix, extract, make views…) or your answer proposes ' +
        `concrete picture work, also propose a run plan the artist can start with one click, using only these steps: ${planCatalog()}\n` +
        'When they want a card itself changed (improve, fix, recolour, add or remove something: what you have been ' +
        'discussing about it), use an edit step: it makes a new version of that card, not a new card. Set its "cards" to ' +
        'the id of the card to change (the one being talked about, usually the latest; several ids comma-separated) and ' +
        'its prompt to the full change, every detail from the conversation. Use generate only for new, separate pictures.\n' +
        'The run starts with the cards this chat is about as its set (the attached images): generate steps use them as ' +
        'references, and generate steps in a row all use those same references. To render ideas from this conversation ' +
        '(an image pass after the text pass), use one generate step per idea with count 1, not explore (explore invents ' +
        'its own directions). Write each prompt as a full brief that carries every detail of that idea from the ' +
        'conversation, phrased as a change to the attached reference: keep its view, framing, proportions, materials, ' +
        'palette and rendering style except what the idea changes. You may freely set "aspect" ' +
        `(${ASPECTS.join(', ')}) on generate and edit steps whenever the artist asks for a different aspect ratio or ` +
        'framing, or whenever another aspect ratio suits the subject or idea better. Leave "styles" empty unless the artist asks for a ' +
        'style: the reference sets it. Set "transparent" true when the reference is an isolated object.\n' +
        actionsAsk(a.cards, true) +
        contextAsk(p) +
        (run ? toolPrompt(p, a.stack, run) : '') +
        'Return ONLY JSON: {' + (needTitle ? '"title": "2-5 word title for the chat", ' : '') + '"answer": "the answer", "plan": null or {"name": "short run name", "steps": [{"type": "...", "params": {...}, "note": "why"}], "max_images": number, "explanation": "one or two sentences"}, "actions": [], "context": null or {…}}',
      await Promise.all(files.map((f) => visionImage(f))),
    )
    // The model now and then returns JSON without a usable "answer": ask once more before giving up.
    let data: Awaited<ReturnType<typeof ask>>['data']
    let answer: string
    for (;;) {
      data = (await ask()).data
      answer = answerOf(data)
      const tools = run ? requestTools(p, a.stack, run, data.tools) : { added: false, waiting: false }
      if (tools.waiting) {
        // The calls show under a message; the answer goes on once the artist has decided.
        push(p, a.stack, { role: 'agent', text: answer || 'I would like to use a tool for this.', created: Date.now(), tools: unshown(p, a.stack, run) })
        p.updateStack(a.stack, { busy: false, status: '', error: '' })
        p.touch()
        return
      }
      if (!tools.added) break
      await runApproved(p, a.stack, run)
      p.updateStack(a.stack, { status: 'Writing…' })
      p.touch()
    }
    if (!answer) {
      p.updateStack(a.stack, { status: 'Writing again…' })
      p.touch()
      data = (await ask()).data
      answer = answerOf(data)
    }
    if (!answer) throw new Error('The agent wrote no answer')
    const s = p.stack(a.stack)
    if (!s) return
    const used = run ? unshown(p, a.stack, run) : []
    const plan: ChatPlan | null = data.plan ? cleanPlan(data.plan) : null
    const actions = cleanActions(data.actions)
    const proposal = cleanProposal(p, data.context, attachedIds(thread))
    rememberFromChat(p, a.stack, data.memory)
    push(p, a.stack, { role: 'agent', text: answer, created: Date.now(), ...(plan ? { plan } : {}), ...(actions.length ? { actions } : {}), ...(proposal ? { context: proposal } : {}), ...(used.length ? { tools: used } : {}) })
    const first = threadOf(s).filter((m) => m.role === 'agent' && !m.tools).length === 0
    const title = String(data.title ?? '').trim().slice(0, 60)
    // The first answer fits the card to the text: grow down, or up when the chat sits above the card it is about.
    const size = chatSize(answer)
    const anchor = s.origin ? p.stack(s.origin) : null
    const above = anchor?.y != null && s.y != null && s.h != null && s.y + s.h <= anchor.y + 1
    p.updateStack(a.stack, {
      ...(first && title && (!s.label || s.label === 'Agent') ? { label: title } : {}),
      description: answer, busy: false, status: '', error: '', data: { answerJob: undefined },
      ...(first ? { w: s.w ?? size.w, h: size.h, ...(above ? { y: s.y! + s.h! - size.h } : {}) } : {}),
    })
    p.touch()
  },
  fail(p, a, error) {
    p.updateStack(a.stack, { busy: false, status: '', error })
    p.touch()
  },
})

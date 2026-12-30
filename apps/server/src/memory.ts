/** Project memory: what earlier chats settled, so a new chat knows it (the categories one chat made, a naming rule, an
 *  idea the artist turned down). Project context is the team's fixed brief; memory is learned from the chats.
 *
 *   notes   (project meta 'memory', shared: it is in project.artex and the .artex export, not copied to a project made
 *           from this one) short self-contained notes, each with the chat it came from.
 *   seen    how many messages of each chat have been read, so a chat that goes on is read again from there.
 *
 * A chat is read when it is done: a minute after it is deleted (the Archive still has it; an undo in that minute keeps
 * it from being read), as soon as the artist runs a plan it proposed (running it is agreeing to it; the agent only
 * proposes), or once it has been left alone on the board for IDLE_MS. A run's result message alone isn't worth a read. The chat model keeps only what a later
 * chat would need, and adds, updates or removes notes (a later decision replaces an earlier one). Chats get the notes
 * with their question, and excerpts of other chats (on the board or in the Archive) that mention what is asked; the
 * artist can also ask a chat to remember or forget something. Pictures don't make notes: only what a chat settled.
 */
import { randomBytes } from 'node:crypto'
import type { ChatMessage, MemoryNote, ProjectMemory } from '@studio/core'
import { Project, type StackRow } from './project.ts'
import { askJson } from './ai/index.ts'

/** A deleted chat is read this long after it was deleted. */
const DELETED_MS = 60_000
/** A chat on the board is read once nothing was said in it for this long. */
const IDLE_MS = 60 * 60_000
const TICK_MS = 30_000
/** A chat that failed to be read is tried again after this. */
const RETRY_MS = 10 * 60_000
/** The notes chats are given at most (characters); past it the next read merges notes. */
const BUDGET = 6000
const NOTE_MAX = 600
const NOTES_MAX = 80
/** The most of a chat the model reads (its end). */
const CHAT_MAX = 24_000
/** Excerpts of other chats a chat is given: chats, and characters of each. */
const PAST_CHATS = 3
const PAST_MAX = 1500

interface Store {
  notes: MemoryNote[]
  seen: Record<string, number>
  use: boolean
}

function load(p: Project): Store {
  const m = p.meta<Partial<Store>>('memory', {})
  return {
    notes: Array.isArray(m.notes) ? m.notes.filter((n) => n && typeof n.text === 'string') : [],
    seen: m.seen && typeof m.seen === 'object' ? m.seen : {},
    use: m.use !== false,
  }
}

function save(p: Project, m: Store) {
  p.setMeta('memory', m)
  p.touch()
}

const threadOf = (s: StackRow): ChatMessage[] => (Array.isArray(s.data.thread) ? s.data.thread : [])
const newId = () => `m${randomBytes(3).toString('hex')}`
const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX)

/** Chat ids being read now, per project. */
const reading = new Map<string, string>()
/** Chats whose read failed: not before this time. */
const failed = new Map<string, number>()
/** Chats to read now (a plan of theirs was run), until they are read. */
const soon = new Set<string>()

/** Messages of a chat not read yet, leaving out a run's result (it only links the cards a run made). */
const unread = (s: StackRow, m: Store) => threadOf(s).slice(m.seen[s.id] ?? 0).some((x) => !x.run)

/** The chats due to be read, the longest waiting first. */
function due(p: Project, m: Store) {
  const now = Date.now()
  const out: { s: StackRow; at: number }[] = []
  for (const s of p.stacks({ kind: 'chat', hidden: true })) {
    const thread = threadOf(s)
    if (s.busy || !unread(s, m) || !thread.some((x) => x.role === 'agent')) continue
    if ((failed.get(`${p.id}/${s.id}`) ?? 0) > now) continue
    const at = soon.has(`${p.id}/${s.id}`) ? now : s.hidden ? (s.data.deleted ?? s.created) + DELETED_MS : (thread.at(-1)?.created ?? s.created) + IDLE_MS
    if (at <= now) out.push({ s, at })
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.s)
}

/** The memory as the dialog shows it. */
export function getMemory(p: Project): ProjectMemory {
  const m = load(p)
  const pending = p.stacks({ kind: 'chat', hidden: true }).filter((s) => unread(s, m) && threadOf(s).some((x) => x.role === 'agent')).length
  return { notes: m.notes, use: m.use, pending, reading: reading.has(p.id) }
}

/** Turn the memory on or off, add a note by hand, change or remove one. */
export function setMemory(p: Project, patch: { use?: boolean; add?: string; edit?: { id: string; text: string }; remove?: string }) {
  const m = load(p)
  if (typeof patch.use === 'boolean') m.use = patch.use
  const now = Date.now()
  const add = clean(patch.add)
  if (add) m.notes.push({ id: newId(), text: add, chat: '', title: '', created: now, updated: now })
  if (patch.edit) {
    const text = clean(patch.edit.text)
    m.notes = text ? m.notes.map((n) => (n.id === patch.edit!.id ? { ...n, text, updated: now } : n)) : m.notes.filter((n) => n.id !== patch.edit!.id)
  }
  if (patch.remove) m.notes = m.notes.filter((n) => n.id !== patch.remove)
  save(p, m)
  return getMemory(p)
}

type Op = { op?: string; id?: string; text?: string }

/** A chat's title for its notes ('' while it has the default one). */
const titled = (s: StackRow) => (s.label && s.label !== 'Agent' ? s.label : '')
/** What to call a chat with no title: the start of what the artist first said. */
function opening(s: StackRow) {
  const words = (threadOf(s).find((x) => x.role === 'you')?.text ?? '').split(/\s+/).filter(Boolean)
  return words.length ? `${words.slice(0, 6).join(' ')}${words.length > 6 ? '…' : ''}` : 'Agent'
}

/** Apply the model's changes to the notes; returns how many changed. `chat` is where they came from, `title` what to
 *  call it when it has no title of its own. */
function apply(m: Store, ops: Op[], chat: StackRow | null, title = '') {
  const now = Date.now()
  const from = { chat: chat?.id ?? '', title: chat ? titled(chat) || title.slice(0, 60) || opening(chat) : '' }
  let n = 0
  for (const o of ops) {
    const text = clean(o.text)
    const i = m.notes.findIndex((x) => x.id === o.id)
    if (o.op === 'add' && text && !m.notes.some((x) => x.text === text)) {
      m.notes.push({ id: newId(), text, ...from, created: now, updated: now })
      n++
    } else if (o.op === 'update' && text && i >= 0) {
      m.notes[i] = { ...m.notes[i], text, ...from, updated: now }
      n++
    } else if (o.op === 'delete' && i >= 0) {
      m.notes.splice(i, 1)
      n++
    }
  }
  if (m.notes.length > NOTES_MAX) m.notes = m.notes.slice(-NOTES_MAX)
  return n
}

const noteLines = (notes: MemoryNote[]) => notes.map((n) => `[${n.id}] ${n.text} (from ${n.chat ? `the chat "${n.title}"` : 'the artist'}, ${day(n.updated)})`).join('\n')
const size = (notes: MemoryNote[]) => notes.reduce((a, n) => a + n.text.length + 1, 0)

/** The model reads one chat (from the first message not read yet) and changes the notes. */
async function read(p: Project, chat: StackRow) {
  const m = load(p)
  const thread = threadOf(chat)
  const from = Math.min(m.seen[chat.id] ?? 0, thread.length)
  const line = (x: ChatMessage, i: number) => `${i < from ? '(read before) ' : ''}${x.role === 'you' ? 'Artist' : 'Agent'}: ${x.text}`
  let text = thread.map(line).join('\n')
  if (text.length > CHAT_MAX) text = `[earlier messages cut]\n${text.slice(-CHAT_MAX)}`
  const over = size(m.notes) > BUDGET
  const { data } = await askJson<{ ops?: Op[]; title?: string }>(
    'You keep the memory of a game-art project: short notes that later chats with the studio\'s AI agent read, so the ' +
      'agent knows what earlier chats settled. A chat is finished; decide what from it a later chat would need.\n' +
      'Keep: decisions and choices the artist made or agreed to; things the agent defined or produced that later work ' +
      'builds on (a list of categories, item names, a naming scheme, a roster, numbers); rules, constraints and stated ' +
      'preferences; ideas the artist turned down (so they are not offered again).\n' +
      'Leave out: small talk, one-off questions and reviews, critiques of a single picture, ideas only floated, and ' +
      'anything still being iterated. Pictures change all the time: note a decision about one, never how it looks now. ' +
      'Most chats need no note; nothing is a fine answer.\n' +
      'Each note is one self-contained fact a reader with no other context can act on: name the subject and carry the ' +
      'detail itself (the actual list, names and numbers), under 60 words, no dates.\n' +
      (m.notes.length
        ? `The memory now (id in brackets):\n${noteLines(m.notes)}\n` +
          'Keep it one consistent set: don\'t repeat a note; when the chat changes or extends one (an item added to a ' +
          'list, a number changed), update that note to the whole new state and delete the notes it now covers; delete a ' +
          'note the chat overturned. When the artist asked to forget something, it is gone: don\'t note it again.' +
          (over ? ' The memory is over its size budget: also merge related notes and drop the least useful ones.' : '') +
          '\n'
        : 'The memory is empty.\n') +
      `The chat "${chat.label || 'Agent'}" (${from ? 'messages marked "read before" were read already: take only what the new ones add or change' : 'all of it'}):\n` +
      `"""\n${text}\n"""\n` +
      'Return ONLY JSON: {"ops": [{"op": "add", "text": "…"} | {"op": "update", "id": "…", "text": "…"} | {"op": "delete", "id": "…"}]' +
      `${titled(chat) ? '' : ', "title": "2-5 word title for the chat"'}} (an empty list when nothing is worth keeping).`,
    [],
  )
  // The project may have been closed while the model read, and the notes changed meanwhile.
  const live = Project.opened().find((x) => x.id === p.id) ?? Project.get(p.id)
  const now = load(live)
  const changed = apply(now, Array.isArray(data.ops) ? data.ops : [], live.stack(chat.id) ?? chat, String(data.title ?? '').trim())
  now.seen[chat.id] = thread.length
  save(live, now)
  console.log(`[memory] ${p.id}: read "${chat.label || chat.id}", ${changed} note${changed === 1 ? '' : 's'} changed`)
}

/** Read the project's chats that are due, one at a time. */
async function sweep(p: Project) {
  if (reading.has(p.id)) return
  const m = load(p)
  if (!m.use) return
  // Chats cleared from the project are forgotten here (their notes stay).
  const gone = Object.keys(m.seen).filter((id) => !p.stack(id))
  if (gone.length) {
    for (const id of gone) delete m.seen[id]
    save(p, m)
  }
  for (const s of due(p, m)) {
    reading.set(p.id, s.id)
    try {
      await read(p, s)
      failed.delete(`${p.id}/${s.id}`)
      soon.delete(`${p.id}/${s.id}`)
    } catch (e) {
      failed.set(`${p.id}/${s.id}`, Date.now() + RETRY_MS)
      console.log(`[memory] ${p.id}: couldn't read "${s.label || s.id}": ${(e as Error).message.slice(0, 200)}`)
    } finally {
      reading.delete(p.id)
    }
    if (!load(p).use) break
  }
}

/** The artist ran a plan a chat proposed: read the chat now. */
export function readChatSoon(p: Project, chat: string) {
  soon.add(`${p.id}/${chat}`)
  void sweep(p).catch((e) => console.log(`[memory] ${p.id}: ${(e as Error).message}`))
}

/** Look for chats to read in the open projects every TICK_MS. */
export function startMemory() {
  setInterval(() => {
    for (const p of Project.opened()) void sweep(p).catch((e) => console.log(`[memory] ${p.id}: ${(e as Error).message}`))
  }, TICK_MS).unref()
}

// ---------------------------------------------------------------------------
// What a chat is given
// ---------------------------------------------------------------------------

/** The notes as a block for a chat's prompt, with how to remember and forget ('' when the memory is off). */
export function memoryBlock(p: Project) {
  const m = load(p)
  if (!m.use) return ''
  return (
    (m.notes.length
      ? 'Project memory: notes from earlier chats in this project (what was settled; follow them, build on them and ' +
        'don\'t repeat what they list unless asked). When your answer relies on a note, say where it is from in a few ' +
        `words, e.g. (from "Shop planning", 27 Oct).\n"""\n${noteLines(m.notes)}\n"""\n`
      : '') +
    'Only when the artist asks you to remember something for later chats, or to forget a note, add "memory": ' +
    '{"remember": ["a self-contained note"], "forget": ["note id"]} to your JSON and say in the answer what you remembered or forgot.\n'
  )
}

/** A chat's "memory" answer: notes the artist asked it to remember or forget. */
export function rememberFromChat(p: Project, chat: string, v: unknown) {
  const o = (v && typeof v === 'object' ? v : {}) as { remember?: unknown; forget?: unknown }
  const list = (x: unknown) => (Array.isArray(x) ? x : typeof x === 'string' ? [x] : []).map(String)
  const ops: Op[] = [...list(o.remember).map((text) => ({ op: 'add', text })), ...list(o.forget).map((id) => ({ op: 'delete', id }))]
  if (!ops.length) return
  const m = load(p)
  if (!m.use || !apply(m, ops, p.stack(chat))) return
  save(p, m)
}

const STOP = new Set(
  'about after again also and any are because been before being but can could did does doing done each few for from give have having her here him his how into its just like make many more most much new now off once only other our out over own same she should some such than that the their them then there these they this those through too under until very was were what when where which while who why will with would you your yours more need want please let lets idea ideas'.split(' '),
)

/** Excerpts of other chats in the project (on the board or in the Archive) that mention what the artist asks: the
 *  details behind the notes. `skip`: the chat itself and those attached to it ('' when none match). */
export function pastChats(p: Project, ask: string, skip: string[]) {
  if (!load(p).use) return ''
  const words = [...new Set(ask.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))]
  // A rough stem, so "categories" finds "category".
  const stems = words.map((w) => w.slice(0, Math.max(4, w.length - 3)))
  if (!stems.length) return ''
  const found: { s: StackRow; score: number; lines: string[]; at: number }[] = []
  for (const s of p.stacks({ kind: 'chat', hidden: true })) {
    if (skip.includes(s.id)) continue
    const thread = threadOf(s)
    const all = `${s.label}\n${thread.map((x) => x.text).join('\n')}`.toLowerCase()
    const score = stems.filter((w) => all.includes(w)).length
    if (!score) continue
    // The messages that mention it, each with the answer after it.
    const keep = new Set<number>()
    thread.forEach((x, i) => {
      if (stems.some((w) => x.text.toLowerCase().includes(w))) {
        keep.add(i)
        if (x.role === 'you' && i + 1 < thread.length) keep.add(i + 1)
      }
    })
    let lines = [...keep].sort((a, b) => a - b).map((i) => `${thread[i].role === 'you' ? 'Artist' : 'Agent'}: ${thread[i].text}`)
    let text = lines.join('\n')
    if (text.length > PAST_MAX) lines = [`${text.slice(0, PAST_MAX)}…`]
    found.push({ s, score, lines, at: thread.at(-1)?.created ?? s.created })
  }
  const top = found.sort((a, b) => b.score - a.score || b.at - a.at).slice(0, PAST_CHATS)
  if (!top.length) return ''
  return (
    '\nExcerpts from other chats in this project that mention what the artist asks about (earlier conversations, for ' +
    'reference; say which chat when you use one):\n' +
    top.map((f) => `--- The chat "${f.s.label || 'Agent'}" (${day(f.at)}${f.s.hidden ? ', deleted' : ''}):\n${f.lines.join('\n')}`).join('\n') +
    '\n---\n'
  )
}

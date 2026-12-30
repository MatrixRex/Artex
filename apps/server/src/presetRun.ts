/** Prompt presets run on a card, by their mode: an edit makes a new version (edit.ts), an answer goes in the card's
 *  chat (chat.ts), properties fill in the card's properties (here). A preset with "withNote" adds the latest agent
 *  message in the card's chat (e.g. an AI check) as the fixes to make. */
import { kindsWith, type CardProps, type Preset } from '@studio/core'
import { startAnswer } from './chat.ts'
import { getPresets } from './library.ts'
import type { Project, StackRow } from './project.ts'
import { queue } from './queue.ts'
import { askJson } from './ai/index.ts'
import { visionImage } from './edit.ts'
import { contextBlock } from './context.ts'

const PRESET = /\{\{preset:([\w-]+)\}\}/g

/** The prompt presets named in a text, in order. */
export const presetsIn = (text: string): Preset[] => getPresets([...new Set([...String(text).matchAll(PRESET)].map((m) => m[1]))])

/** The mode a text asks for: the first answer or properties preset in it wins, else an edit. */
export function modeOf(text: string): Preset['mode'] {
  const presets = presetsIn(text)
  return presets.find((p) => p.mode === 'answer')?.mode ?? presets.find((p) => p.mode === 'properties')?.mode ?? 'edit'
}

/** The kinds that hold the agent's answers (the chat card; its description is its latest agent message). */
const ANSWER_KINDS = kindsWith('answers')

/** The latest chat about a card with an answer in it (its origin is the card), or null. */
export function latestNote(p: Project, stack: string): StackRow | null {
  const r = p.db
    .prepare(`SELECT id FROM stacks WHERE kind IN (${ANSWER_KINDS.map(() => '?').join(',')}) AND origin = ? AND hidden = 0 AND description != '' ORDER BY created DESC LIMIT 1`)
    .get(...ANSWER_KINDS, stack) as { id: string } | undefined
  return r ? p.stack(r.id) : null
}

/** The text for the model with the preset chips expanded and, for a withNote preset, the card's latest note added. */
export function withNoteText(p: Project, stack: string, model: string, text: string) {
  if (!presetsIn(text).some((x) => x.options?.withNote)) return model
  const note = latestNote(p, stack)
  if (!note) return model
  return `${model}\n\nFixes to make (from the chat "${note.label}"; the instructions above win where they conflict):\n${note.description.trim()}`
}

/** An answer preset: an answer in the card's chat (made beside it the first time), about its picture. Returns the chat's id. */
export function runAnswer(p: Project, stack: string, question: string, refImages: string[]) {
  const s = p.stack(stack)!
  return startAnswer(p, { question, images: [s.active_image, ...refImages].filter(Boolean), stacks: [s.id], anchor: s.id })
}

interface PropsPayload {
  stack: string
  text: string
}

/** A properties preset: the agent looks at the picture and returns properties, merged into the card's. */
export function runProperties(p: Project, stack: string, text: string) {
  p.updateStack(stack, { busy: true, error: '', status: 'Reading the image…' })
  p.touch()
  queue.enqueue(p, 'Properties', 'Properties filled in', [{ type: 'preset_props', payload: { stack, text } satisfies PropsPayload }], false)
}

queue.register<PropsPayload>('preset_props', {
  async run(p, { stack, text }) {
    const s = p.stack(stack)
    const file = s && p.imagePath(s.active_image)
    if (!s || !file) return
    const { data } = await askJson<{ properties?: Record<string, unknown> }>(
      `The attached image is the card "${s.label || s.id}"${s.description ? `: ${s.description}` : ''}.\n` +
        contextBlock(p) +
        `\n${text}\n` +
        'Return ONLY JSON: {"properties": {"name": value}} with short snake_case names; numbers as numbers (no units), ' +
        'everything else as short text.',
      [await visionImage(file)],
    )
    const props: CardProps = { ...s.data.props }
    for (const [k, v] of Object.entries(data.properties ?? {}).slice(0, 20)) {
      const name = String(k).trim().slice(0, 40)
      if (!name) continue
      if (typeof v === 'number' && Number.isFinite(v)) props[name] = v
      else if (typeof v === 'string' && v.trim()) props[name] = Number.isFinite(Number(v)) && v.trim() !== '' ? Number(v) : v.trim().slice(0, 200)
    }
    if (typeof props.polycount === 'number') props.polycount = Math.max(10, Math.round(props.polycount))
    p.updateStack(stack, { busy: false, status: '', error: '', data: { props } })
    p.touch()
  },
  fail(p, { stack }, error) {
    p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

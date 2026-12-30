/** Split character (/character in the prompt bar): a character picture becomes cards for 3D generation: the main body
 *  redrawn in a T-pose without the parts, and each part or weapon on its own. Parts the artist marked are exactly what
 *  is separated; with no marks the agent decides. Every piece is a NEW drawing made from the picture as a reference
 *  (generateImage), never an edit of it. */
import fs from 'node:fs'
import sharp from 'sharp'
import { boxStr, parseBox, prompts, type Box } from '@studio/core'
import { cropBox, decodeDataUrl } from './imaging.ts'
import { getSettings, systemPrompt } from './library.ts'
import { placeBeside, stackCardSize, versionCardSize } from './layout.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'
import { askJson, generateImage, roleRef } from './ai/index.ts'
import { contextText, pickContext } from './context.ts'

interface PlanItem {
  id?: string
  label?: string
  description?: string
  kind?: string
  bbox?: number[] | null
}

interface Plan {
  character?: { label?: string; description?: string }
  body?: { description?: string }
  parts?: PlanItem[]
}

interface PlanPayload {
  /** The card whose picture is split. */
  from: string
  /** The picture split, and the same picture with the artist's marks on it (none: the agent decides). */
  source: string
  marks?: string
  text: string
  quality?: string
  model?: string
}

interface PiecePayload {
  stack: string
  note?: string
  quality?: string
  model?: string
}

const MAX_PARTS = 12
const WHOLE: Box = [0, 0, 1, 1]

/** A box from the agent: four fractions of the picture, big enough to crop (null otherwise). */
function validBox(b: unknown): Box | null {
  if (!Array.isArray(b) || b.length !== 4) return null
  const v = b.map((n) => Math.max(0, Math.min(1, Number(n))))
  if (!v.every(Number.isFinite)) return null
  const box: Box = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])]
  return box[2] - box[0] >= 0.02 && box[3] - box[1] >= 0.02 ? box : null
}

/** The image size nearest a picture's shape. */
async function sizeFor(img: Buffer) {
  const { width = 1, height = 1 } = await sharp(img).metadata()
  const r = width / height
  return r > 1.25 ? '1536x1024' : r < 0.8 ? '1024x1536' : '1024x1024'
}

const keepCentre = (s: { x?: number | null; w?: number | null }, size: { w: number }) => (s.x != null && s.w ? { x: s.x + (s.w - size.w) / 2 } : {})

// ---------------------------------------------------------------------------
// Plan: what is separated, then a card and a drawing job for each piece
// ---------------------------------------------------------------------------

queue.register<PlanPayload>('character_plan', {
  async run(p, o) {
    const src = p.image(o.source)
    const file = src && p.imagePath(src)
    if (!file || !fs.existsSync(file)) throw new Error('That picture is gone')
    const marksFile = o.marks ? p.imagePath(o.marks) : ''
    const prompt = prompts.characterPlanPrompt(contextText(p), systemPrompt('character'), { marked: !!marksFile, note: o.text })
    const { data } = await askJson<Plan>(prompt, [file, marksFile || null])

    const parts = (Array.isArray(data.parts) ? data.parts : []).filter((x) => x && (x.label || x.id)).slice(0, MAX_PARTS)
    const from = p.stack(o.from)
    const name = String(data.character?.label || from?.label || 'Character').trim().slice(0, 60)
    const made: string[] = []

    // The body's box is the whole picture, so its card shows the picture until it is drawn and Extract draws it again.
    made.push(
      p.insertStack(`${name} body`, {
        kind: 'image', label: `${name} · body`, origin: o.from, busy: true, status: 'Queued',
        description: String(data.body?.description || data.character?.description || from?.description || ''),
        data: {
          box: { image: o.source, rect: boxStr(WHOLE) },
          character: { role: 'body', parts: parts.map((x) => String(x.label || x.id)) },
          props: { category: 'character' }, tags: ['character', 'body'],
        },
      }).id,
    )
    for (const part of parts) {
      const box = validBox(part.bbox)
      const kind = String(part.kind || '').toLowerCase()
      made.push(
        p.insertStack(part.id || part.label || 'part', {
          kind: 'image', label: String(part.label || part.id || '').slice(0, 80), origin: o.from, busy: true, status: 'Queued',
          description: String(part.description || ''),
          data: {
            box: box ? { image: o.source, rect: boxStr(box) } : undefined,
            character: { role: 'part' },
            props: { category: kind && kind !== 'other' ? kind.replace('_', ' ') : 'part' }, tags: ['character', kind === 'weapon' ? 'weapon' : 'part'],
          },
        }).id,
      )
    }
    placeBeside(p, o.from, made.map((id) => ({ id, ...stackCardSize(p, p.stack(id)!) })))
    p.setMeta('summary', `${name}: body and ${parts.length} part${parts.length === 1 ? '' : 's'}`)
    p.touch()
    queue.enqueue(
      p, 'Draw character', '{ok}/{total} character pieces ready: review them',
      made.map((stack) => ({ type: 'character_piece', payload: { stack, quality: o.quality, model: o.model } satisfies PiecePayload })),
    )
    return made
  },
})

// ---------------------------------------------------------------------------
// Draw one piece
// ---------------------------------------------------------------------------

/** Draw a character card (its body or one part) as a new picture: the card's box on the character picture is the
 *  reference, and the version is a new generation. Also what Extract does on these cards (jobs.ts). */
export async function drawPiece(p: Project, stack: string, o: { note?: string; quality?: string; model?: string } = {}) {
  const s = p.stack(stack)
  const role = s?.data.character?.role
  if (!s || !role) return
  const g = getSettings()
  const boxImage = s.data.box?.image || p.conceptImage()?.id
  const sheet = boxImage && p.imagePath(boxImage)
  if (!boxImage || !sheet || !fs.existsSync(sheet)) throw new Error('The character picture is gone')
  const box = parseBox(s.data.box?.rect ?? '')
  const crop = role === 'part' && box ? await cropBox(sheet, box, 0.04) : null
  const kind = role === 'body' ? 'character_body' : 'character_part'
  const prompt = prompts.renderTemplate(
    systemPrompt(kind),
    prompts.characterVars(role, { id: s.id, label: s.label || s.id, description: s.description }, { crop: !!crop, parts: s.data.character?.parts, note: o.note }),
  )
  p.updateStack(stack, { busy: true, status: 'Drawing…', error: '' })
  p.touch()
  const ctx = await pickContext(p, { kinds: ['extract'], stack, prompt: [s.label, s.description, o.note].filter(Boolean).join('. ') })
  const imageModel = roleRef('image', o.model)
  const quality = o.quality || g.quality
  const out = await generateImage({
    prompt, images: [...(crop ? [{ data: crop }, sheet] : [sheet]), ...ctx.refs], model: imageModel, quality, transparent: false, opaque: true, guide: ctx.guide,
    // A part is drawn in a frame shaped like its crop (a long piece squeezed into a square comes back stretched); the
    // body, a T-pose about as wide as it is tall, in a square.
    size: crop ? await sizeFor(crop) : '1024x1024',
  })
  const img = await p.addImage({
    data: out.png, op: 'extract', stack, parents: [boxImage], prompt: o.note ?? '', resolved: prompt,
    params: { character: role, chat_model: roleRef('text'), image_model: imageModel, quality, transparent: false, context: ctx.used.length ? ctx.used : undefined, revised_prompt: out.revisedPrompt, usage: out.usage, approximate: out.approximate },
  })
  const cur = p.stack(stack)!
  const size = versionCardSize(img)
  p.updateStack(stack, { busy: false, status: '', error: '', active_image: img.id, ...size, ...keepCentre(cur, size) })
  p.touch()
}

queue.register<PiecePayload>('character_piece', {
  run: (p, o) => drawPiece(p, o.stack, o),
  fail: (p, { stack }, error) => {
    p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

/** Split the character on a card's picture. `marks` is that picture with the artist's marks painted on (a data URL);
 *  `text` is what the artist said (which parts, what to keep). */
export async function splitCharacter(p: Project, o: { stack: string; text?: string; marks?: string; quality?: string; model?: string }) {
  const s = p.stack(o.stack)
  if (!s?.active_image) throw new Error('This card has no picture')
  const text = (o.text ?? '').trim()
  const marks = o.marks ? (await p.addImage({ data: decodeDataUrl(o.marks), op: 'annotate', parents: [s.active_image], prompt: text })).id : undefined
  return queue.enqueue(p, 'Split character', `${s.label || 'Character'} split`, [
    { type: 'character_plan', payload: { from: s.id, source: s.active_image, marks, text, quality: o.quality, model: o.model } satisfies PlanPayload },
  ])
}

/** Make sheet: draw several cards together on one asset sheet (so they match), then cut each back into its card. */
import sharp from 'sharp'
import { prompts } from '@studio/core'
import { cropBox } from './imaging.ts'
import { cropOf } from './jobs.ts'
import { cardSize, placeBeside } from './layout.ts'
import { getSettings } from './library.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'
import { askJson, generateImage, roleRef } from './ai/index.ts'
import { pickContext } from './context.ts'

const MAX_ITEMS = 12

interface SheetPayload {
  sheet: string
  items: string[]
  unify: boolean
  quality: string
  text: string
}

export interface SheetRequest {
  stacks: string[]
  unify?: boolean
  quality?: string
  text?: string
}

export function runCardSheet(p: Project, r: SheetRequest) {
  const items = (r.stacks ?? []).map((id) => p.stack(id)).filter((s) => s && !s.busy && (s.active_image || s.data.box))
  if (items.length < 2) throw new Error('Select at least two cards with an image or a crop')
  if (items.length > MAX_ITEMS) throw new Error(`A sheet holds up to ${MAX_ITEMS} items; select fewer`)
  const labels = items.map((s) => s!.label || s!.id)
  const sheet = p.insertStack('sheet', { kind: 'image', label: `Sheet: ${labels.join(', ')}`.slice(0, 80), busy: true, status: 'Drawing the sheet…' })
  placeBeside(p, items[0]!.id, [{ id: sheet.id, ...cardSize(1, 1) }])
  for (const s of items) p.updateStack(s!.id, { busy: true, error: '', status: 'On a sheet…' })
  p.touch()
  queue.enqueue(p, 'Make sheet', 'Sheet ready: each card has a new matching version', [
    { type: 'cardsheet', payload: { sheet: sheet.id, items: items.map((s) => s!.id), unify: r.unify !== false, quality: r.quality || getSettings().quality, text: r.text ?? '' } satisfies SheetPayload },
  ])
  return sheet.id
}

queue.register<SheetPayload>('cardsheet', {
  async run(p, j) {
    const items = j.items.map((id) => p.stack(id)).filter((s) => !!s)
    // Each item's reference: its current image, or (a box with no picture yet) its crop of the source.
    const refs: { data: Buffer }[] = []
    for (const s of items) {
      const data = s!.active_image ? await sharp(p.imagePath(s!.active_image)).png().toBuffer() : await cropOf(p, s!)
      if (!data) throw new Error(`No image for ${s!.label || s!.id}`)
      refs.push({ data })
    }
    const prompt = prompts.cardSheetPrompt(items.map((s) => ({ label: s!.label || s!.id, description: s!.description })), j.unify, '', j.text)
    const ctx = await pickContext(p, { kinds: ['sheet'], stack: j.sheet, prompt: items.map((s) => s!.label).join(', '), refRoom: 2 })
    const imageModel = roleRef('image')
    const out = await generateImage({ prompt, images: [...refs, ...ctx.refs], model: imageModel, quality: j.quality, transparent: false, guide: ctx.guide })
    const sheetImg = await p.addImage({
      data: out.png, op: 'generate', stack: j.sheet, parents: items.map((s) => s!.active_image).filter(Boolean), prompt: 'Sheet of matching items', resolved: prompt,
      params: { sheet: true, unify: j.unify, image_model: imageModel, quality: j.quality, context: ctx.used.length ? ctx.used : undefined, usage: out.usage, approximate: out.approximate },
    })
    p.updateStack(j.sheet, { active_image: sheetImg.id, busy: false, status: '', ...cardSize(sheetImg.w, sheetImg.h) })
    p.touch()

    // Box every item on the sheet and cut it into its card as a new version.
    const named = items.map((s, i) => ({ id: `item${i + 1}`, label: s!.label || s!.id }))
    const { data } = await askJson<{ boxes?: Record<string, number[] | null> }>(prompts.locatePrompt(named), [p.imagePath(sheetImg)])
    for (const [i, s] of items.entries()) {
      const b = data.boxes?.[named[i].id]
      if (!Array.isArray(b) || b.length !== 4) {
        p.updateStack(s!.id, { busy: false, status: '', error: 'Not found on the sheet' })
        continue
      }
      const crop = await cropBox(p.imagePath(sheetImg), b.map(Number) as [number, number, number, number], 0.03)
      const img = await p.addImage({ data: crop, op: 'extract', stack: s!.id, parents: [sheetImg.id], prompt: 'From a matching sheet', params: { from_sheet: sheetImg.id, box: b } })
      p.updateStack(s!.id, { active_image: img.id, busy: false, status: '', error: '', ...cardSize(img.w, img.h) })
    }
    p.touch()
  },
  fail: (p, j, error) => {
    p.updateStack(j.sheet, { busy: false, status: '', error })
    for (const id of j.items) p.updateStack(id, { busy: false, status: '' })
    p.touch()
  },
})

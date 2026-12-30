/** 3D models (solid, untextured) from whatever connection holds the 3D role.
 *  - From image card(s), with their turnaround views (front / left / back / right) when present: a model card beside.
 *  - From a text prompt: a model card of its own. */
import sharp from 'sharp'
import { hasPoster } from '@studio/core'
import { generateModel, roleRef, roleStatus } from './ai/index.ts'
import { ProviderError } from './ai/run.ts'
import { cardSize, placeLoose } from './layout.ts'
import { landModel } from './model.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'
import { viewsOf } from './views.ts'

function need3d() {
  if (roleRef('model3d')) return
  const why = roleStatus().model3d.reason
  throw new ProviderError(`No 3D model is set up${why && why !== 'No model is assigned' ? ` (${why})` : ''}. Open AI providers in Settings.`, 400)
}

function polycountOf(v: unknown): number | undefined {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 100 ? Math.min(300_000, n) : undefined
}

interface ImagePayload {
  stack: string
  views: boolean
}

queue.register<ImagePayload>('model3d_image', {
  async run(p, { stack, views }) {
    const s = p.stack(stack)
    if (!s?.active_image) return
    const v = views ? viewsOf(p, s.id) : { images: {} as Record<string, string | undefined> }
    const imageIds = [...new Set([v.images.front || s.active_image, v.images.left, v.images.back, v.images.right].filter((x): x is string => !!x))].slice(0, 4)
    const images = await Promise.all(imageIds.map(async (id) => ({ data: await sharp(p.imagePath(id)).png().toBuffer() })))
    if (!images.length) throw new Error('No image to make a model from')

    const setStatus = (model_status: string) => {
      if (p.stack(stack)?.data.model_status !== model_status) {
        p.updateStack(stack, { data: { model_status } })
        p.touch()
      }
    }
    setStatus('Starting 3D…')
    const made = await generateModel({ prompt: '', images, polycount: polycountOf(s.data.props?.polycount), onProgress: (pct) => setStatus(`Modeling ${pct}%`) })
    const madeId = await landModel(p, {
      source: stack,
      glb: made.glb,
      prompt: `Made with ${made.by} (solid${images.length > 1 ? `, ${images.length} views` : ''})`,
    })
    setStatus('Model ready on the board')
    return madeId ? [madeId] : undefined
  },
  fail(p, { stack }, error) {
    if (p.stack(stack)) {
      p.updateStack(stack, { data: { model_status: `Model failed: ${error}` } })
      p.touch()
    }
  },
})

interface TextPayload {
  stack: string
  prompt: string
}

queue.register<TextPayload>('model3d_text', {
  async run(p, { stack, prompt }) {
    const s = p.stack(stack)
    if (!s) return
    const setStatus = (status: string) => {
      if (p.stack(stack)) {
        p.updateStack(stack, { status })
        p.touch()
      }
    }
    setStatus('Starting 3D…')
    const made = await generateModel({ prompt, onProgress: (pct) => setStatus(`Modeling ${pct}%`) })
    const placeholderPng = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 24, g: 24, b: 27, alpha: 0 } } })
      .png()
      .toBuffer()
    await landModel(p, { stack, glb: made.glb, prompt, placeholderPng })
  },
  fail(p, { stack }, error) {
    if (p.stack(stack)) {
      p.updateStack(stack, { busy: false, status: '', error })
      p.touch()
    }
  },
})

export function run3dImage(p: Project, stackIds: string[], opts: { views?: boolean } = {}) {
  need3d()
  const valid = stackIds.filter((id) => {
    const s = p.stack(id)
    return s && s.active_image && hasPoster(s.kind) && s.kind !== 'model' && s.kind !== 'slides'
  })
  if (!valid.length) throw new Error('Select image cards to turn into 3D models')
  for (const id of valid) p.updateStack(id, { data: { model_status: 'Queued for 3D' } })
  p.touch()
  const title = valid.length === 1 ? `Make 3D: ${p.stack(valid[0])?.label || 'card'}` : `Make ${valid.length} 3D models`
  return queue.enqueue(
    p,
    title,
    '{ok} of {total} 3D models ready',
    valid.map((stack) => ({ type: 'model3d_image', payload: { stack, views: opts.views !== false } })),
  )
}

export function run3dText(p: Project, text: string, opts: { count?: number } = {}) {
  need3d()
  const prompt = text.trim()
  if (!prompt) throw new Error('Describe the 3D model to create')
  const count = Math.max(1, Math.min(8, Math.round(Number(opts.count) || 1)))
  const size = cardSize(512, 512)
  const label = prompt.slice(0, 60)
  const stacks: string[] = []
  for (let i = 0; i < count; i++) {
    const s = p.insertStack(label, { kind: 'model', label, busy: true, status: 'Queued…' })
    stacks.push(s.id)
  }
  placeLoose(p, stacks.map((id) => ({ id, ...size })))
  p.touch()
  const title = count === 1 ? `Make 3D: ${label}` : `Make ${count} 3D models: ${label}`
  return queue.enqueue(
    p,
    title,
    '{ok} of {total} 3D models ready',
    stacks.map((stack) => ({ type: 'model3d_text', payload: { stack, prompt } })),
  )
}

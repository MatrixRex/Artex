/** Free generation: prompt → N images, Explore (N different directions), variations of existing cards. */
import { aspectRatio, assemblePrompt, ASPECTS, type Aspect, type GenerateRequest, type VariationRequest } from '@studio/core'
import sharp from 'sharp'
import { fitAspect, isTransparent, SEAM_VISIBLE, seamScore, sizeForRatio } from './imaging.ts'
import { addToFrame, cardSize, newFrame, placeBeside, placeLoose } from './layout.ts'
import { getPresets, getSettings, systemPrompt } from './library.ts'
import type { ImageOp, Project } from './project.ts'
import { queue } from './queue.ts'
import { askJson, generateImage, roleRef } from './ai/index.ts'
import { resolveRefs } from './refs.ts'
import { contextBlock, kindsOf, pickContext } from './context.ts'
import { runEdit } from './edit.ts'
import { svgNotes, vectorJobs } from './vectorAI.ts'
import { fillKind, isEmpty } from './emptyCard.ts'
import type { AnimGenPayload } from './animation.ts'

export interface GenPayload {
  stack: string
  /** What the artist typed (or the idea Explore wrote). */
  text: string
  styles: string[]
  refs: string[] // image ids
  aspect: Aspect
  quality: string
  model?: string
  transparent: boolean
  op: ImageOp
  /** Extra instruction placed before the text (variations). */
  template?: string
  /** The text as the artist sees it (pasted references as @label). */
  display?: string
  /** The text as typed, chips included (for putting it back in the bar). */
  input?: string
  /** A tileable texture: once made, its seams are repainted (Make seamless) so it tiles exactly. */
  seamless?: boolean
  /** Project context modules picked in the prompt bar, and what the picture is beyond its styles (context.ts). */
  context?: string[]
  kinds?: string[]
  /** Re-prompt metadata: which version this was rewritten from, the user's change request, and the previous prompt. */
  reprompt?: { from: string; request: string; previous: string; thinking?: string }
}

/** Asks for a texture that can tile (the seam fix after it makes the edges match exactly). */
export const SEAMLESS_TEXTURE =
  'A seamless, tileable texture that fills the whole square frame edge to edge, viewed straight on (orthographic, no ' +
  'perspective), with flat, even, shadowless lighting. The pattern continues off every border with nothing cut off at the ' +
  'edges and no single focal object; no border, frame, vignette, gradient across the image, text or logo. When an image is ' +
  'attached, it is where the material comes from: match its look exactly, but show only the material, not the scene.'

const fail = (p: Project, { stack }: { stack: string }, error: string) => {
  p.updateStack(stack, { busy: false, status: '', error })
  p.touch()
}

queue.register<GenPayload>('generate', {
  async run(p, g) {
    const s = p.stack(g.stack)
    if (!s) return
    const styles = getPresets(g.styles)
    const refs = g.refs.map((id) => p.imagePath(id)).filter(Boolean)
    const resolved = assemblePrompt({ template: g.template, text: g.text, styles, aspect: g.aspect, transparent: g.transparent, refs: refs.length })
    // New pictures follow the project context; a variation, Restyle (op variation) or re-render keeps its source's or
    // the style's look.
    const ctx = g.op === 'variation' || g.op === 'rerender'
      ? { guide: '', used: [], refs: [] }
      : await pickContext(p, { kinds: [...kindsOf({ styles: g.styles, seamless: g.seamless }), ...(g.kinds ?? [])], picked: g.context, stack: g.stack, prompt: g.display ?? g.text })
    p.updateStack(g.stack, { status: 'Generating…' })
    p.touch()
    const model = roleRef('image', g.model)
    const out = await generateImage({
      prompt: resolved, images: [...refs, ...ctx.refs], model: model, quality: g.quality, transparent: g.transparent, guide: ctx.guide,
      size: sizeForRatio(aspectRatio(g.aspect)),
    })
    const png = await fitAspect(out.png, aspectRatio(g.aspect), g.transparent ? 'pad' : 'crop')
    const img = await p.addImage({
      data: png, op: g.op, stack: g.stack, parents: g.refs, prompt: g.display ?? g.text, resolved,
      params: { input: g.input, aspect: g.aspect, quality: g.quality, image_model: model, chat_model: roleRef('text'), transparent: g.transparent, styles: g.styles, template: g.template, context: ctx.used.length ? ctx.used : undefined, revised_prompt: out.revisedPrompt, usage: out.usage, approximate: out.approximate, ...(g.reprompt ? { reprompt: g.reprompt } : {}) },
    })
    const size = cardSize(img.w, img.h)
    // Keep the card's centre where the placeholder was.
    const cur = p.stack(g.stack)!
    const x = cur.x != null && cur.w ? cur.x + (cur.w - size.w) / 2 : cur.x
    p.updateStack(g.stack, { active_image: img.id, busy: false, status: '', error: '', ...size, x })
    p.touch()
    if (g.seamless) {
      // The texture prompt often tiles already: repainting the seams then only costs detail, so measure first.
      const seam = await seamScore(png)
      if (Math.max(seam.x, seam.y) > SEAM_VISIBLE) await runEdit(p, { stack: g.stack, kind: 'seamless', quality: g.quality, model: g.model })
    }
  },
  fail,
})

const clampCount = (n: number) => Math.max(1, Math.min(32, Math.round(Number(n) || 1)))
const validAspect = (a: string): Aspect => ((ASPECTS as readonly string[]).includes(a) ? (a as Aspect) : '1:1')
export const optAspect = (a: unknown): Aspect | undefined =>
  typeof a === 'string' && (ASPECTS as readonly string[]).includes(a) ? (a as Aspect) : undefined

/** Placeholder cards for n results of the given aspect: a frame for several, a single card otherwise. */
function placeholders(p: Project, n: number, aspect: Aspect, label: (i: number) => string, frameName: string, at?: { x: number; y: number }, status = 'Queued', kind: 'image' | 'vector' | 'animation' = 'image') {
  const r = aspectRatio(aspect)
  const size = cardSize(r >= 1 ? 1000 : 1000 * r, r >= 1 ? 1000 / r : 1000)
  const ids = Array.from({ length: n }, (_, i) => p.insertStack('gen', { kind, label: label(i), busy: true, status }).id)
  const sized = ids.map((id) => ({ id, ...size }))
  if (n > 1) {
    const cols = Math.min(n, n <= 4 ? n : Math.ceil(Math.sqrt(n * 1.6)))
    const f = newFrame(p, frameName, cols, size)
    addToFrame(p, f.id, sized, cols)
  } else {
    placeLoose(p, sized, at && { x: at.x - size.w / 2, y: at.y - size.h / 2 })
  }
  return ids
}

const shortName = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 40 ? t.slice(0, 38).trimEnd() + '…' : t || 'Generated'
}

/** The listed aspect nearest a pixel size. */
function nearestAspect(w: number, h: number): Aspect {
  const r = Math.log(w / h)
  const off = (a: Aspect) => Math.abs(Math.log(aspectRatio(a)) - r)
  return ASPECTS.reduce((best, a) => (off(a) < off(best) ? a : best), '1:1' as Aspect)
}

/** Empty cards to generate into: each becomes a placeholder of `kind` in place (busy, its label strip back). */
function fillPlaceholders(p: Project, ids: string[], kind: 'image' | 'vector' | 'animation', status: string) {
  const out: { id: string; aspect: Aspect }[] = []
  for (const id of ids) {
    const s = p.stack(id)
    if (!isEmpty(s)) continue
    const size = s.data.size ?? { w: 1024, h: 1024 }
    fillKind(p, s, kind)
    p.updateStack(id, { busy: true, status, error: '' })
    out.push({ id, aspect: nearestAspect(size.w, size.h) })
  }
  return out
}

/** Cards get a name, not their prompt: the one given, else 2-4 words the chat model writes from the prompt (in the
 *  background, so the images do not wait; a card renamed meanwhile keeps its name). */
function nameCards(p: Project, ids: string[], name: string | undefined, text: string) {
  const unnamed = () => ids.filter((id) => ['', 'Card'].includes(p.stack(id)?.label ?? 'x'))
  const set = (n: string) => {
    for (const id of unnamed()) p.updateStack(id, { label: n })
    p.touch()
  }
  const given = String(name ?? '').trim().slice(0, 60)
  if (given) return set(given)
  p.touch()
  if (!text) return
  askJson<{ name?: string }>(
    'Name this piece of game art in 2-4 words saying what it is (e.g. Mossy Cobblestone, Iron Sword), not a description ' +
      `or a sentence. Its image prompt: ${text.slice(0, 1500)}
Return ONLY JSON: {"name": "..."}`,
    [],
  )
    .then(({ data }) => {
      const n = String(data.name ?? '').replace(/[*`"]/g, '').trim().slice(0, 60)
      if (n) set(n)
    })
    .catch((e) => console.error('[name]', (e as Error).message ?? e))
}

export async function runGenerate(p: Project, req: GenerateRequest) {
  const selected = [...new Set([...(req.refs ?? []).map((id) => p.stack(id)?.active_image), ...(req.refImages ?? []).filter((id) => p.image(id))])].filter((x): x is string => !!x)
  // Pasted cards in the prompt are attached after the selected ones.
  const pasted = await resolveRefs(p, String(req.prompt ?? '').trim(), selected.length + 1)
  const text = pasted.model
  const display = pasted.display
  const refs = [...selected, ...pasted.images.filter((id) => !selected.includes(id))]
  if (!text && !refs.length) throw new Error('Write a prompt (or select reference images)')
  const n = clampCount(req.count)
  const seamless = !!req.seamless
  const aspect = seamless ? '1:1' : validAspect(req.aspect)
  const settings = getSettings()
  const common = {
    styles: req.styles ?? [], refs, aspect, quality: req.quality || settings.quality, model: req.model, transparent: seamless ? false : !!req.transparent, display,
    input: String(req.prompt ?? '').trim(), seamless, template: seamless ? SEAMLESS_TEXTURE : undefined, context: req.context?.length ? req.context : undefined,
  }

  // Animation: the image model draws a sprite sheet of cols × rows frames (animation.ts), into empty cards or new ones.
  if (req.animation && req.mode !== 'explore' && !req.vector) {
    if (!text && !refs.length) throw new Error('Describe the animation')
    const cols = Math.max(1, Math.min(8, Math.round(Number(req.animation.cols) || 4)))
    const rows = Math.max(1, Math.min(8, Math.round(Number(req.animation.rows) || 2)))
    const filled = fillPlaceholders(p, (req.into ?? []).filter((id) => isEmpty(p.stack(id))), 'animation', 'Queued').map((c) => c.id)
    const ids = filled.length ? filled : placeholders(p, n, aspect, () => '', shortName(display || 'Animation'), req.at, 'Queued', 'animation')
    nameCards(p, ids, req.name, display)
    queue.enqueue(p, 'Animation', '{ok}/{total} animations ready', ids.map((stack) => ({
      type: 'animation_generate',
      payload: { stack, text: text || 'Animate the subject of the attached image', display, styles: common.styles, refs, cols, rows, quality: common.quality, model: common.model, transparent: common.transparent, context: common.context } satisfies AnimGenPayload,
    })))
    return ids
  }

  // Into empty cards: one result each, at the aspect nearest each card's size, in place of new placeholders.
  const into = (req.into ?? []).filter((id) => isEmpty(p.stack(id)))
  if (into.length && req.mode !== 'explore') {
    if (req.vector === 'icon' || req.vector === 'illustration') {
      if (!text) throw new Error('Describe what to draw')
      const cards = fillPlaceholders(p, into, 'vector', 'Queued')
      nameCards(p, cards.map((c) => c.id), req.name, display)
      const { seamless: _s, template: _t, input: _i, ...rest } = common
      queue.enqueue(p, req.vector === 'icon' ? 'Vector icons' : 'Vector illustrations', '{ok}/{total} vector cards ready', cards.flatMap((c) => vectorJobs([c.id], { kind: req.vector!, text, ...rest, aspect: c.aspect })))
      return cards.map((c) => c.id)
    }
    const cards = fillPlaceholders(p, into, 'image', 'Queued')
    nameCards(p, cards.map((c) => c.id), req.name, display)
    queue.enqueue(p, 'Generate', '{ok}/{total} images ready', cards.map((c) => ({ type: 'generate', payload: { stack: c.id, text, op: 'generate', ...common, aspect: seamless ? '1:1' : c.aspect } satisfies GenPayload })))
    return cards.map((c) => c.id)
  }

  if (req.vector === 'icon' || req.vector === 'illustration') {
    if (!text) throw new Error('Describe what to draw')
    const ids = placeholders(p, n, aspect, () => '', req.name || shortName(display), req.at, 'Queued', 'vector')
    nameCards(p, ids, req.name, display)
    const { seamless: _s, template: _t, input: _i, ...rest } = common
    queue.enqueue(p, req.vector === 'icon' ? 'Vector icons' : 'Vector illustrations', '{ok}/{total} vector cards ready', vectorJobs(ids, { kind: req.vector, text, ...rest }))
    return ids
  }
  if (req.mode === 'explore') {
    if (!text) throw new Error('Explore needs a brief')
    const ids = placeholders(p, n, aspect, () => '', `Explore: ${shortName(display)}`, req.at, 'Writing prompts…')
    p.touch()
    queue.enqueue(p, 'Explore', '', [{ type: 'explore', payload: { stacks: ids, brief: text, ...common } }], false)
    return ids
  }
  const ids = placeholders(p, n, aspect, () => '', req.name || shortName(display || 'From references'), req.at)
  nameCards(p, ids, req.name, display)
  queue.enqueue(p, 'Generate', '{ok}/{total} images ready', ids.map((stack) => ({ type: 'generate', payload: { stack, text, op: 'generate', ...common } satisfies GenPayload })))
  return ids
}

// ---------------------------------------------------------------------------
// Explore: the chat model writes distinct directions, then each is generated
// ---------------------------------------------------------------------------

interface ExplorePayload extends Omit<GenPayload, 'stack' | 'text' | 'op'> {
  stacks: string[]
  brief: string
}

function explorePrompt(brief: string, n: number, style: string) {
  return (
    `You are an art director exploring ideas for a game. Brief: ${brief}\n` +
    (style ? `Art direction to keep across all ideas: ${style}\n` : '') +
    `Write ${n} clearly DIFFERENT directions for this brief: vary form, silhouette, materials, era, mood and composition so ` +
    'no two look alike. Each prompt is self-contained (it will be sent alone to an image model), concrete and visual, ' +
    '40-80 words, no numbering, no text or logos in the image. ' +
    `You may optionally set "aspect" on an idea (one of ${ASPECTS.join(', ')}) when the brief or that direction calls for a specific frame shape. ` +
    'Return ONLY JSON: {"ideas": [{"title": "2-4 word name", "prompt": "...", "aspect": "optional aspect"}]} ' +
    `with exactly ${n} ideas.`
  )
}

queue.register<ExplorePayload>('explore', {
  async run(p, e) {
    const styles = getPresets(e.styles)
    const { data } = await askJson<{ ideas?: { title?: string; prompt?: string; aspect?: string }[] }>(
      contextBlock(p) + explorePrompt(e.brief, e.stacks.length, styles.map((s) => s.prompt).join('; ')) + svgNotes(p, e.refs),
      e.refs.map((id) => p.imagePath(id)),
    )
    const ideas = (data.ideas ?? []).filter((i) => i.prompt)
    if (!ideas.length) throw new Error('The model wrote no ideas')
    const { stacks, brief: _brief, ...common } = e
    stacks.forEach((stack, i) => {
      const idea = ideas[i % ideas.length]
      const aspect = optAspect(idea.aspect) ?? common.aspect
      const r = aspectRatio(aspect)
      const size = aspect !== common.aspect ? cardSize(r >= 1 ? 1000 : 1000 * r, r >= 1 ? 1000 / r : 1000) : {}
      p.updateStack(stack, { label: String(idea.title ?? '').slice(0, 60), status: 'Queued', ...size })
    })
    p.touch()
    queue.enqueue(p, 'Explore', '{ok}/{total} directions ready', stacks.map((stack, i) => {
      const idea = ideas[i % ideas.length]
      const aspect = optAspect(idea.aspect) ?? common.aspect
      return {
        type: 'generate',
        payload: { stack, text: String(idea.prompt), op: 'generate', ...common, aspect } satisfies GenPayload,
      }
    }))
  },
  fail: (p, e, error) => {
    for (const stack of e.stacks) p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

// ---------------------------------------------------------------------------
// Variations
// ---------------------------------------------------------------------------

export const VARIATION = {
  subtle: 'Create a close variation of the attached image: same subject, design language, art style, palette, view and level of detail. Change only small details, proportions and surface features so it reads as a sibling of the original.',
  strong: 'Create a bold variation of the attached image: keep the subject type and the art style, but rethink the shapes, silhouette, materials and composition so it is a clearly different take.',
  /** The artist named what changes (a different colour, pose…): that changes, the rest stays. */
  directed: 'Create a variation of the attached image: the same subject in the same art style and level of detail. Change what the instruction asks for and keep everything else as in the original.',
}

interface VariationPlanPayload extends Omit<GenPayload, 'stack' | 'text' | 'op' | 'template'> {
  stacks: string[]
  source: string // image id
  strength: 'subtle' | 'strong'
  /** What the artist typed in the bar: a direction for all the variations. */
  direction: string
}

/** The vision model looks at the image and plans each variation as its own idea (what exactly changes), so the set is
 *  varied on purpose instead of n rolls of the same instruction. A direction typed in the bar ("different colour",
 *  "different pose") is the axis: every variation takes a different option along it and keeps the rest; strength is
 *  then how far each one goes. */
function variationPlanPrompt(n: number, strength: 'subtle' | 'strong', direction: string, context: string, aspect: Aspect) {
  const head =
    'You are an art director making variations of the attached game art image. ' +
    (context ? `${context} ` : '') +
    `The source image's aspect ratio is ${aspect}. Look closely at it first: subject, design, shapes, materials, colours, pose, view, framing and art style.\n`
  const tail =
    `Supported aspect ratios are ${ASPECTS.join(', ')}. If the direction asks for a different aspect ratio, framing or orientation (or "a different aspect"), ` +
    'or if a variation idea benefits from a different frame shape to fit the subject well, set "aspect" on that variation (and when the direction is about aspect/framing, change the aspect ratio as well as adapting the composition to fit it); ' +
    `otherwise omit "aspect" to keep ${aspect}.\n` +
    'Each prompt is a self-contained instruction for an image model that gets the original as reference: concrete and ' +
    'visual, 40-90 words, no text or logos.\n' +
    `Return ONLY JSON: {"variations": [{"title": "2-4 word name of what is different", "prompt": "...", "aspect": "optional aspect"}]} with exactly ${n} items.`
  if (direction)
    return (
      head +
      `The artist wants ${n} variation${n > 1 ? 's' : ''} in this direction: "${direction}".\n` +
      'Change ONLY what that direction is about; keep everything else (subject, design, art style, and whatever the ' +
      'direction does not touch) as in the original. ' +
      (n > 1 ? 'Give each variation a different, specific option along that direction (for "different colour": a different named palette each), so the set covers a real range. ' : 'Pick one specific, concrete option along that direction. ') +
      (strength === 'strong' ? 'Go far: options that are clearly, boldly different from the original. ' : 'Stay close: options that are noticeably but modestly different from the original. ') +
      'If the direction names several things, change all of them in each. Say exactly what changes and what stays. ' +
      tail
    )
  return (
    head +
    (strength === 'strong'
      ? `Plan ${n} BOLD variations: each keeps the subject type and the art style, but is a clearly different design: rethink ` +
        'the silhouette, proportions, construction, materials and details. '
      : `Plan ${n} CLOSE variations: each keeps the same design language, view, palette, framing and art style, and changes a ` +
        'few specific things (details, trims, materials, wear, small shapes, ornaments). ') +
    'Make every variation clearly different from the others, and say exactly what changes and what stays. ' +
    tail
  )
}

queue.register<VariationPlanPayload>('variations_plan', {
  async run(p, v) {
    const { stacks, source, strength, direction, ...common } = v
    const img = p.image(source)
    if (!img) throw new Error('The source image is gone')
    for (const stack of stacks) p.updateStack(stack, { status: 'Planning…' })
    p.touch()
    const src = p.stack(img.stack ?? '')
    const context = src?.label ? `It is "${src.label}"${src.description ? `: ${src.description}` : ''}.` : ''
    let ideas: { title?: string; prompt?: string; aspect?: string }[] = []
    try {
      const { data } = await askJson<{ variations?: { title?: string; prompt?: string; aspect?: string }[] }>(
        variationPlanPrompt(stacks.length, strength, direction, context, common.aspect),
        [{ data: await sharp(p.imagePath(img)).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() }],
      )
      ideas = (data.variations ?? []).filter((i) => i.prompt?.trim())
    } catch (err) {
      console.log(`[variations] planning failed, plain variations instead: ${(err as Error).message}`)
    }
    const template = direction ? VARIATION.directed : VARIATION[strength === 'strong' ? 'strong' : 'subtle']
    stacks.forEach((stack, i) => {
      const idea = ideas[i % Math.max(1, ideas.length)]
      const aspect = optAspect(idea?.aspect) ?? common.aspect
      const r = aspectRatio(aspect)
      const size = aspect !== common.aspect ? cardSize(r >= 1 ? 1000 : 1000 * r, r >= 1 ? 1000 / r : 1000) : {}
      if (idea?.title) {
        const base = p.stack(stack)?.label.replace(/ variation$/, '') ?? ''
        p.updateStack(stack, { label: `${base ? `${base} · ` : ''}${String(idea.title).slice(0, 40)}`, status: 'Queued', ...size })
      } else p.updateStack(stack, { status: 'Queued', ...size })
    })
    p.touch()
    queue.enqueue(p, 'Variations', '{ok}/{total} variations ready', stacks.map((stack, i) => {
      const idea = ideas.length ? ideas[i % ideas.length] : null
      const text = [idea?.prompt?.trim(), idea ? '' : direction].filter(Boolean).join(' ')
      const aspect = optAspect(idea?.aspect) ?? common.aspect
      return { type: 'generate', payload: { stack, text, template, op: 'variation', ...common, aspect } satisfies GenPayload }
    }))
  },
  fail: (p, v, error) => {
    for (const stack of v.stacks) p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

export async function runVariations(p: Project, req: VariationRequest) {
  const n = clampCount(req.count)
  const settings = getSettings()
  const sources = (req.stacks ?? []).map((id) => p.stack(id)).filter((s) => s?.active_image)
  if (!sources.length) throw new Error('Select cards with an image')
  const all: string[] = []
  const jobs: { type: string; payload: VariationPlanPayload }[] = []
  for (const src of sources) {
    const img = p.image(src!.active_image)!
    const size = cardSize(img.w, img.h)
    const ids = Array.from({ length: n }, () => p.insertStack(`${src!.id}_var`, { kind: 'image', label: src!.label ? `${src!.label} variation` : '', busy: true, status: 'Queued', origin: src!.id }).id)
    placeBeside(p, src!.id, ids.map((id) => ({ id, ...size })))
    jobs.push({
      type: 'variations_plan',
      payload: {
        stacks: ids, source: img.id, strength: req.strength === 'strong' ? 'strong' : 'subtle', direction: req.prompt?.trim() ?? '', styles: req.styles ?? [],
        refs: [img.id], aspect: closestAspect(img.w / img.h), quality: req.quality || settings.quality, model: req.model, transparent: await isTransparent(p.imagePath(img)),
      },
    })
    all.push(...ids)
  }
  p.touch()
  queue.enqueue(p, 'Plan variations', 'Variations planned', jobs, false)
  return all
}

/** Variations keep the source's framing: the nearest supported aspect ratio. */
export function closestAspect(r: number): Aspect {
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(aspectRatio(a) / r)) < Math.abs(Math.log(aspectRatio(best) / r)) ? a : best), '1:1' as Aspect)
}


/** Style sweep: every card redrawn in each style, placed next to its source. */
export function runRestyle(p: Project, stackIds: string[], styleIds: string[], quality?: string) {
  const settings = getSettings()
  const all: string[] = []
  const jobs: { type: string; payload: GenPayload }[] = []
  for (const src of stackIds.map((id) => p.stack(id)).filter((s) => s?.active_image)) {
    const img = p.image(src!.active_image)!
    const size = cardSize(img.w, img.h)
    const styles = getPresets(styleIds)
    const ids = styles.map((st) => p.insertStack(`${src!.id}_style`, { kind: 'image', label: `${src!.label || 'Image'} · ${st.name}`, busy: true, status: 'Queued', origin: src!.id }).id)
    placeBeside(p, src!.id, ids.map((id) => ({ id, ...size })))
    styles.forEach((st, i) =>
      jobs.push({
        type: 'generate',
        payload: { stack: ids[i], text: '', template: systemPrompt('restyle'), styles: [st.id], refs: [img.id], aspect: closestAspect(img.w / img.h), quality: quality || settings.quality, transparent: false, op: 'variation' },
      }),
    )
    all.push(...ids)
  }
  if (!jobs.length) throw new Error('Nothing to restyle')
  p.touch()
  queue.enqueue(p, 'Style sweep', '{ok}/{total} restyled images ready', jobs)
  return all
}

// ---------------------------------------------------------------------------
// Enhance: rewrite a prompt (answered directly, not queued)
// ---------------------------------------------------------------------------

export async function enhancePrompt(text: string, styleIds: string[] = []) {
  const styles = getPresets(styleIds)
  const { data } = await askJson<{ prompt?: string }>(
    'Rewrite this image prompt so an image model produces exactly what the artist means: name the subject, its form and ' +
      'proportions, materials and colours, lighting, camera / view and background. Keep the intent and any specific details; ' +
      'do not add text or logos; 40-90 words. Keep every [[REF1]]-style marker exactly as written, next to the words it belongs to. ' +
      (styles.length ? `The art direction is added separately (${styles.map((s) => s.name).join(', ')}), so do not restate style. ` : '') +
      `Prompt: ${text}\nReturn ONLY JSON: {"prompt": "..."}`,
    [],
  )
  return String(data.prompt ?? text).trim()
}

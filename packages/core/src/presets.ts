// Presets: saved prompt pieces, and how a final prompt is put together from them.
import { ACTION_NAMES, ACTION_TEMPLATES, type ActionKind } from './prompts.ts'

export type PresetKind = 'style' | 'snippet' | 'action'

/** What a prompt preset does to a card: edit its picture (a new version), answer in its chat, or fill in its
 *  properties. */
export type PresetMode = 'edit' | 'answer' | 'properties'
export const PRESET_MODES: { value: PresetMode; label: string; hint: string }[] = [
  { value: 'edit', label: 'Edit', hint: 'A new version of the picture' },
  { value: 'answer', label: 'Answer', hint: "An answer in the card's chat (beside it); the picture stays as it is" },
  { value: 'properties', label: 'Properties', hint: "Fills in the card's properties" },
]

export interface Preset {
  id: string
  kind: PresetKind
  name: string
  /** style: added as the art direction; snippet (prompt preset): text inserted as a chip; action: the prompt template. */
  prompt: string
  /** style: things to avoid. */
  avoid?: string
  /** style: generation defaults applied when the style is picked. */
  defaults?: { aspect?: Aspect; quality?: string; transparent?: boolean; model?: string }
  builtin?: boolean
  sort?: number
  /** Favourites come first everywhere; favourite prompt presets are quick buttons in the bar. */
  favorite?: boolean
  /** Prompt presets used in an edit: attach the card's original (source crop or first version) as a reference,
   *  on transparent images keep the original outline, and add the card's latest note (e.g. an AI check) as the
   *  fixes to make. */
  options?: { attachOriginal?: boolean; keepOutline?: boolean; withNote?: boolean }
  /** Prompt presets: edit (default), answer or properties. */
  mode?: PresetMode
}

export const ASPECTS = ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'] as const
export type Aspect = (typeof ASPECTS)[number]

export function aspectRatio(a: Aspect | string): number {
  const [w, h] = String(a).split(':').map(Number)
  return w > 0 && h > 0 ? w / h : 1
}

export interface GenerateRequest {
  prompt: string
  /** The cards' name; without one the chat model names them from the prompt. */
  name?: string
  count: number
  aspect: Aspect
  quality: string
  model?: string
  transparent: boolean
  styles: string[] // preset ids
  /** Cards whose current image is sent as reference. */
  refs: string[]
  /** Images (ids) sent as references after the cards' (recipes: pictures from the run's start, originals). */
  refImages?: string[]
  mode: 'plain' | 'explore'
  /** Vector cards instead of pictures: icons and logos as SVG written by the chat model, or illustrations drawn as flat
   *  art by the image model and traced. */
  vector?: 'icon' | 'illustration'
  /** A tileable texture (square): made as one, then its seams are repainted so it tiles exactly. */
  seamless?: boolean
  /** Where to put the results if not in a new frame (page coordinates). */
  at?: { x: number; y: number }
  /** Empty cards to fill, one result each (count is then their number; each takes the aspect nearest its size). */
  into?: string[]
  /** Animation cards: the image model draws a sprite sheet of cols × rows frames. */
  animation?: { cols: number; rows: number }
  /** Project context modules picked in the prompt bar (server context.ts pickContext). */
  context?: string[]
}

export interface VariationRequest {
  stacks: string[]
  count: number
  strength: 'subtle' | 'strong'
  prompt?: string
  styles?: string[]
  quality?: string
  model?: string
}

/** Final prompt: [action template] → your text → styles → things to avoid → framing. */
export function assemblePrompt(o: { template?: string; text: string; styles?: Preset[]; aspect?: Aspect | string; transparent?: boolean; refs?: number }) {
  const parts: string[] = []
  if (o.template) parts.push(o.template.trim())
  if (o.text.trim()) parts.push(o.text.trim())
  if (o.refs) parts.push(o.refs === 1 ? 'Use the attached image as the reference.' : `Use the ${o.refs} attached images as references.`)
  const styles = (o.styles ?? []).filter((s) => s.prompt.trim())
  if (styles.length) parts.push(`Art direction: ${styles.map((s) => s.prompt.trim().replace(/\.$/, '')).join('; ')}.`)
  const avoid = (o.styles ?? []).map((s) => s.avoid?.trim()).filter(Boolean)
  if (avoid.length) parts.push(`Avoid: ${avoid.join('; ')}.`)
  if (o.transparent) parts.push('Isolated subject on a fully transparent background, nothing else in frame, no ground shadow.')
  if (o.aspect && o.aspect !== '1:1') {
    const r = aspectRatio(o.aspect)
    parts.push(`Compose for a ${o.aspect} ${r > 1 ? 'landscape' : 'portrait'} frame, keeping the subject inside it.`)
  } else if (o.aspect === '1:1' && (o.refs || o.template)) {
    parts.push('Compose for a 1:1 square frame, keeping the subject inside it.')
  }
  return parts.join('\n\n')
}

export const BUILTIN_PRESETS: Preset[] = [
  {
    id: 'style-handpainted', kind: 'style', name: 'Hand-painted stylised', builtin: true,
    prompt: 'stylised hand-painted game art, soft painterly textures, chunky readable shapes, warm rim light, 3/4 isometric view',
    avoid: 'photorealism, noise, text',
  },
  {
    id: 'style-asset', kind: 'style', name: '3D asset reference', builtin: true,
    prompt: 'clean game asset reference for image-to-3D: single object, centered, whole object visible with margin, even lighting, crisp material boundaries, 3/4 view',
    avoid: 'cast shadows, glow, background props, motion blur, text',
    defaults: { transparent: true, aspect: '1:1' },
  },
  {
    id: 'style-concept', kind: 'style', name: 'Concept painting', builtin: true,
    prompt: 'environment concept painting, atmospheric depth, strong value structure, cinematic lighting, loose confident brushwork',
    defaults: { aspect: '16:9' },
  },
  {
    id: 'style-lowpoly', kind: 'style', name: 'Low-poly', builtin: true,
    prompt: 'low-poly stylised 3D render, flat-shaded facets, limited palette, soft studio lighting',
  },
  {
    id: 'style-sheet', kind: 'style', name: 'Turnaround sheet', builtin: true,
    prompt: 'character/prop turnaround sheet: front, side, back and 3/4 views in a row, same scale, neutral pose, plain light background',
    defaults: { aspect: '16:9' },
  },
  {
    id: 'snip-match-colors', kind: 'snippet', name: 'Match colors', builtin: true, favorite: true, options: { attachOriginal: true, keepOutline: true },
    prompt:
      "Bring the colours back to the original reference image: give the object the same hue, saturation, brightness and contrast " +
      "for each material as in the original (wood with wood, metal with metal). Only the object's own material colours change; ignore " +
      "the original's background, scene, glow, fog and lighting colour, and keep every shape, detail and change of the current image.",
  },
  {
    id: 'snip-top-light', kind: 'snippet', name: 'Top light', builtin: true, favorite: true, options: { keepOutline: true },
    prompt:
      'Re-light with soft, even light coming from directly above (top-down). No tilted or side directional light, no strong cast ' +
      'shadows to one side, no rim light; shading falls straight down evenly. Keep the exact design, shapes, colours, materials, ' +
      'composition, view and framing.',
  },
  { id: 'snip-mood', kind: 'snippet', name: 'Moody lighting', builtin: true, prompt: 'moody low-key lighting, volumetric light shafts, deep shadows' },
  { id: 'snip-materials', kind: 'snippet', name: 'Clear materials', builtin: true, prompt: 'clearly separated materials (wood, metal, stone, cloth) with crisp boundaries' },
  { id: 'snip-silhouette', kind: 'snippet', name: 'Strong silhouette', builtin: true, prompt: 'strong, instantly readable silhouette' },
  {
    id: 'snip-ai-check', kind: 'snippet', name: 'AI check', builtin: true, mode: 'answer',
    prompt:
      'Check this picture for what the project needs (its art direction and concept). List what is wrong or would cause ' +
      'trouble later, most important first, as a short list of concrete fixes, each written as an instruction ("- Make the ' +
      'left plank ends clean and square"). Point at the exact part. At most 6, skip minor style nitpicks. If nothing ' +
      'important is wrong, say it is ready.',
  },
  {
    id: 'snip-make-solid', kind: 'snippet', name: 'Make solid', builtin: true, mode: 'edit', options: { withNote: true },
    prompt:
      'Redraw this so it is structurally solid and clearly readable: every part a distinct, clearly separated piece with ' +
      'clean edges; no melted, smeared or merged details; materials never blend into each other; joints, supports and ' +
      'connections physically plausible; symmetric parts consistent; ambiguous areas replaced by simple, readable forms. ' +
      'Keep the overall design, proportions, colours, art style, background and framing.',
  },
  {
    id: 'snip-3d-metadata', kind: 'snippet', name: '3D metadata', builtin: true, mode: 'properties',
    prompt:
      'Estimate what this object needs as a game-ready 3D model: polycount (a triangle budget), size_m (its real-world ' +
      'height in metres) and category (prop, tile, structure, foliage, tool, character, and so on).',
  },
  ...(Object.keys(ACTION_TEMPLATES) as ActionKind[]).map((k): Preset => ({ id: `action-${k}`, kind: 'action', name: ACTION_NAMES[k], builtin: true, prompt: ACTION_TEMPLATES[k] })),
]

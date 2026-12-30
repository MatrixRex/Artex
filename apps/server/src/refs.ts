/** Image references inside prompt text: {{ref:<card id>}} tokens (pasted cards, shown as inline thumbnails in the UI).
 *
 * For the model each token becomes "reference image N ("label")" and the card's current image is attached in that
 * position; an asset without an image yet is attached as its crop of the source. For display it becomes "@label".
 */
import { cropOf } from './jobs.ts'
import { getPresets } from './library.ts'
import type { Project } from './project.ts'

const TOKEN = /\{\{ref:([\w-]+)\}\}/g
const PRESET = /\{\{preset:([\w-]+)\}\}/g

/** Prompt-preset chips: their text, and what they ask of an edit (attach the original, keep the outline). */
export function presetFlags(text: string) {
  const presets = getPresets([...new Set([...String(text).matchAll(PRESET)].map((m) => m[1]))])
  return {
    attachOriginal: presets.some((p) => p.options?.attachOriginal),
    keepOutline: presets.some((p) => p.options?.keepOutline),
  }
}

/** Replace prompt-preset chips with their text (for the model) or their name (for display). */
export function expandPresets(text: string, mode: 'model' | 'display') {
  const all = new Map(getPresets([...new Set([...String(text).matchAll(PRESET)].map((m) => m[1]))]).map((p) => [p.id, p]))
  return String(text).replace(PRESET, (_, id) => {
    const p = all.get(id)
    return p ? (mode === 'model' ? p.prompt.trim().replace(/\.?$/, '.') : `[${p.name}]`) : ''
  })
}

export function refIds(text: string) {
  return [...new Set([...String(text).matchAll(TOKEN)].map((m) => m[1]))]
}

/** firstIndex: the attachment number the first reference will have (e.g. 2 when image 1 is the one being edited). */
export async function resolveRefs(p: Project, text: string, firstIndex: number) {
  const ids = refIds(text)
  const images: string[] = []
  const names = new Map<string, { n: number; label: string }>()
  for (const id of ids) {
    const s = p.stack(id)
    if (!s) continue
    let image = s.active_image
    if (!image) {
      const crop = await cropOf(p, s)
      if (!crop) continue
      image = (await p.addImage({ data: crop, op: 'crop', parents: s.data.box ? [s.data.box.image] : [] })).id
    }
    const label = (s.label || p.image(image)?.prompt || s.id).slice(0, 40)
    names.set(id, { n: firstIndex + images.length, label })
    images.push(image)
  }
  const model = expandPresets(text, 'model').replace(TOKEN, (_, id) => {
    const r = names.get(id)
    return r ? `reference image ${r.n} ("${r.label}")` : ''
  })
  const display = expandPresets(text, 'display').replace(TOKEN, (_, id) => (names.has(id) ? `@${names.get(id)!.label}` : ''))
  return { model, display, images }
}

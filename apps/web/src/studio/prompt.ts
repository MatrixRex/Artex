import { create } from 'zustand'
import type { Aspect, Preset } from '../lib/types'
import { api } from '../lib/api'
import { useStudio } from './store'

export interface Draft {
  text: string
  styles: string[]
  count: number
  aspect: Aspect
  quality: string
  model: string
  transparent: boolean
  mode: 'plain' | 'explore' | 'agent' | 'chat'
  /** Card edits: the agent reads the image and writes the instruction from a short request. */
  agentEdit: boolean
  /** Generate tileable textures (square, seams repainted). */
  seamless: boolean
  /** Generate vector cards: icons and logos as SVG from the chat model, or illustrations drawn flat and traced. */
  vector: '' | 'icon' | 'illustration'
  /** Generate animation cards: the image model draws a sprite sheet of this grid ('4x2'), '' for pictures. */
  animation?: string
  /** Variations from the bar: how many of each card, and how far they go. */
  varyCount: number
  varyStrength: 'subtle' | 'strong'
  /** Make-animation mode: the sprite-sheet grid ('4x2'). */
  animGrid: string
  /** Project context modules picked for new pictures (server context.ts); none: they are picked for each picture. */
  context: string[]
}

const DEFAULT_DRAFT: Draft = { text: '', styles: [], count: 1, aspect: '1:1', quality: 'medium', model: '', transparent: false, mode: 'plain', agentEdit: true, seamless: false, vector: '', varyCount: 4, varyStrength: 'subtle', animGrid: '4x2', context: [] }

const key = (project: string) => `studio.draft.${project}`

function loadDraft(project: string): Draft {
  try {
    return { ...DEFAULT_DRAFT, ...JSON.parse(localStorage.getItem(key(project)) ?? '{}') }
  } catch {
    return DEFAULT_DRAFT
  }
}

interface PromptState {
  project: string
  draft: Draft
  /** Selected cards the artist took out of the references. */
  excluded: string[]
  /** Selected cards the bar edits; the other selected pictures are its references (set as the selection changes, below;
   *  a chip's ⇄ swaps a card between the two). */
  editing: string[]
  presets: Preset[]
  /** The bar makes variations of the selected card(s) instead of editing or generating (reset when the selection changes). */
  vary: boolean
  /** Make-animation mode: the bar animates the selected image card(s), or draws a new animation from the text (stays on
   *  until you leave it, like a mode). */
  animate: boolean
  /** Slides mode: the bar makes a slide card of the selected picture cards (and their variations), the text saying what
   *  the page is for (stays on until left, like Make animation). */
  slides: boolean
  /** Split-character mode: the bar splits the selected character picture(s) into a T-pose body and its parts and weapons
   *  (the text says which, marks on the picture are separated; stays on until left). */
  character: boolean
  /** Re-prompt mode: the bar edits the selected card's previous prompt with the agent and runs the previous action
   *  again, instead of editing the output image (stays on until left). */
  reprompt: boolean
  /** 3D model mode: creates solid (untextured) 3D models from the prompt or selected image cards. */
  model3d: boolean
  /** Seamless texture extractor mode: extracts a seamless 1:1 texture from the marked area, or suggests textures in chat. */
  texture: boolean
}

export const usePrompt = create<PromptState>(() => ({ project: '', draft: DEFAULT_DRAFT, excluded: [], editing: [], presets: [], vary: false, animate: false, slides: false, character: false, reprompt: false, model3d: false, texture: false }))

export function openDraft(project: string) {
  usePrompt.setState({ project, draft: loadDraft(project), excluded: [] })
}

/** Roles from how the selection changed: one card selected is edited; a card Shift-clicked onto the selection is the
 *  one edited (the cards before it become references); a box selection makes every card a reference. Taking cards off
 *  the selection keeps the others' roles. The bar's text stays as it is. */
useStudio.subscribe((s, prev) => {
  if (s.selected === prev.selected) return
  const now = s.selected
  const added = now.filter((id) => !prev.selected.includes(id))
  const kept = prev.selected.every((id) => now.includes(id))
  const { editing, excluded } = usePrompt.getState()
  const keep = (ids: string[]) => ids.filter((id) => now.includes(id))
  usePrompt.setState({
    editing: now.length === 1 ? [...now] : kept && added.length === 1 ? added : !added.length ? keep(editing) : [],
    excluded: kept && added.length > 1 ? [] : keep(excluded),
    vary: false,
  })
})

/** Edit a selected card, or use it as a reference instead (the bar's chips). */
export function setEditing(id: string, on: boolean) {
  const { editing } = usePrompt.getState()
  usePrompt.setState({ editing: on ? [...editing.filter((x) => x !== id), id] : editing.filter((x) => x !== id) })
}

export function setDraft(patch: Partial<Draft>) {
  const { project, draft } = usePrompt.getState()
  const next = { ...draft, ...patch }
  usePrompt.setState({ draft: next })
  try {
    localStorage.setItem(key(project), JSON.stringify(next))
  } catch {
    /* storage unavailable */
  }
}

export async function loadPresets() {
  try {
    usePrompt.setState({ presets: sortPresets((await api.presets()).presets) })
  } catch {
    /* shown elsewhere */
  }
}

/** Toggle a style on the prompt; picking one applies its defaults (aspect, background, quality). */
export function toggleStyle(p: Preset) {
  const { draft } = usePrompt.getState()
  if (draft.styles.includes(p.id)) return setDraft({ styles: draft.styles.filter((id) => id !== p.id) })
  setDraft({ styles: [...draft.styles, p.id], ...(p.defaults ?? {}) })
}

/** Pick a project context module for the next pictures, or put it back. */
export function toggleContext(id: string) {
  const { draft } = usePrompt.getState()
  setDraft({ context: draft.context.includes(id) ? draft.context.filter((x) => x !== id) : [...draft.context, id] })
}

/** Favourites first, then the saved order. */
export function sortPresets(list: Preset[]) {
  return list.map((p, i) => ({ p, i })).sort((a, b) => Number(!!b.p.favorite) - Number(!!a.p.favorite) || a.i - b.i).map((x) => x.p)
}

export async function toggleFavorite(p: Preset) {
  usePrompt.setState((s) => ({ presets: sortPresets(s.presets.map((x) => (x.id === p.id ? { ...x, favorite: !x.favorite } : x))) }))
  try {
    await api.savePreset({ ...p, favorite: !p.favorite })
  } finally {
    await loadPresets()
  }
}

/** Set by the bar: inserts a prompt-preset chip into whatever text the bar is showing. */
export const presetInserter: { current: ((id: string) => void) | null } = { current: null }

/** Prompt-preset chips as their text (for places that take plain words). */
export function expandPresetText(text: string) {
  const all = usePrompt.getState().presets
  return text.replace(/\{\{preset:([\w-]+)\}\}/g, (_, id) => {
    const p = all.find((x) => x.id === id)
    return p ? p.prompt.trim().replace(/\.?$/, '.') : ''
  })
}

/** Directions offered under the bar in Variations mode; a click adds one to the text (or takes it out). */
export const VARY_HINTS = ['different color', 'different pose', 'different expression', 'different outfit', 'different material', 'different angle', 'different lighting', 'different shape', 'worn / damaged', 'cleaner / simpler']

/** Put the bar in Variations mode for the selected card(s) and focus it (Shift+G). */
export function focusVariations() {
  usePrompt.setState({ vary: true, animate: false, character: false, slides: false, reprompt: false, model3d: false, texture: false })
  focusPrompt()
}

/** What to animate, offered under the bar in Make-animation mode; a click adds one to the text (or takes it out). */
export const ANIM_HINTS = ['idle loop', 'walk cycle', 'run cycle', 'jump', 'attack', 'hit / hurt', 'death', 'cast a spell', 'wave', 'blink']

/** Put the bar in Make-animation mode and focus it (the image card's Make animation, the /animate command). */
export function focusAnimate() {
  usePrompt.setState({ animate: true, vary: false, character: false, slides: false, reprompt: false, model3d: false, texture: false })
  focusPrompt()
}

/** Put the bar in Slides mode and focus it (a picture card's Make slides…, the /slides command). */
export function focusSlides() {
  usePrompt.setState({ slides: true, animate: false, vary: false, character: false, reprompt: false, model3d: false, texture: false })
  focusPrompt()
}

/** Put the bar in Split-character mode and focus it (a picture card's Split character…, the /character command). */
export function focusCharacter() {
  usePrompt.setState({ character: true, slides: false, animate: false, vary: false, reprompt: false, model3d: false, texture: false })
  focusPrompt()
}

/** Put the bar in Re-prompt mode and focus it (edit the previous prompt with the agent and re-run the previous action). */
export function focusReprompt() {
  usePrompt.setState({ reprompt: true, vary: false, animate: false, slides: false, character: false, model3d: false, texture: false })
  focusPrompt()
}

/** Put the bar in Extract-texture mode and focus it (the /texture command). */
export function focusTexture() {
  usePrompt.setState({ texture: true, vary: false, animate: false, slides: false, character: false, reprompt: false, model3d: false })
  focusPrompt()
}

/** Commands typed as `/name` in the bar (listed above the snippets): each switches what the bar does. */
export const BAR_COMMANDS: { name: string; what: string; run: () => void }[] = [
  // Runs at once on the selected cards (no mode); what is left in the bar is read as notes, after it has updated.
  { name: 'composite', what: 'Composite the selected layered cards into one new picture the size of the bottom one: the others lit by its light, casting shadows into it', run: () => void setTimeout(() => void import('./composite').then((m) => m.compositeSelected())) },
  { name: 'texture', what: 'Extract seamless texture: make a tileable 1:1 texture of the marked area, or let the AI suggest surfaces from the reference', run: () => usePrompt.setState({ texture: true, vary: false, animate: false, slides: false, character: false, reprompt: false, model3d: false }) },
  { name: '3d', what: '3D model mode: create solid (untextured) 3D models from text or selected images', run: () => usePrompt.setState({ model3d: true, vary: false, animate: false, slides: false, character: false, reprompt: false, texture: false }) },
  { name: 'reprompt', what: 'Re-prompt mode: tell the agent what to change in the prompt and run the previous action again', run: () => usePrompt.setState({ reprompt: true, vary: false, animate: false, slides: false, character: false, model3d: false, texture: false }) },
  { name: 'animate', what: 'Make animation mode: say what the selected image does (walk, attack…), or describe a new animation', run: () => usePrompt.setState({ animate: true, vary: false, slides: false, character: false, reprompt: false, model3d: false, texture: false }) },
  { name: 'slides', what: 'Slides mode: an ideation page of the selected cards and their variations; say what it is for', run: () => usePrompt.setState({ slides: true, animate: false, vary: false, character: false, reprompt: false, model3d: false, texture: false }) },
  { name: 'character', what: 'Split character mode: a T-pose body and each part or weapon on its own, for 3D; marked parts are separated, else the AI decides', run: () => usePrompt.setState({ character: true, slides: false, animate: false, vary: false, reprompt: false, model3d: false, texture: false }) },
]

/** Put the caret in the prompt bar (Ctrl+K, Shift+E, the selection toolbar's Edit); nothing while a card is open. */
export function focusPrompt() {
  setTimeout(() => document.querySelector<HTMLElement>('[data-prompt-input]')?.focus())
}

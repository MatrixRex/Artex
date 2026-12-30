// Recipes: saved chains of steps that run on their own. Each step works on the run's current set of cards
// and replaces it with its result (e.g. generate → the new cards, pick_top → the best few).

export type StepType =
  | 'generate' | 'edit' | 'explore' | 'variations' | 'restyle' | 'vectorize' | 'detect' | 'extract' | 'run_preset'
  | 'remove_bg' | 'score' | 'pick_top' | 'mark_final' | 'make_views' | 'ask_me' | 'collect' | 'plan_assets' | 'sheets'
  | 'check_redo' | 'make_slides'

export interface Step {
  type: StepType
  /** Step parameters; text fields may use {{input}} (the run's text input). */
  params?: Record<string, unknown>
  /** Optional short note shown in the run log. */
  note?: string
}

export type RecipeInput = 'text' | 'selection' | 'both'

export interface Recipe {
  id: string
  name: string
  description: string
  input: RecipeInput
  steps: Step[]
  builtin?: boolean
}

export interface StepInfo {
  label: string
  /** What the step needs as its set. */
  needs: 'nothing' | 'images' | 'assets' | 'any'
  params: { key: string; label: string; type: 'text' | 'number' | 'boolean' | 'select' | 'styles' | 'preset'; options?: string[]; default?: unknown }[]
  help: string
}

export const STEPS: Record<StepType, StepInfo> = {
  generate: {
    label: 'Generate', needs: 'nothing',
    help: 'Make images from a prompt. "refs" picks the reference pictures: "set" the set\'s current pictures, "start" ' +
      'the pictures the run started with, "none" no references; "original" also attaches each card\'s original (the crop ' +
      'of its source box, or its first version). "into": "new cards" makes count new cards; "new version" draws each card ' +
      'of the set again as a new version of that same card, from its own pictures (its current one, or the one at the ' +
      'start), using "aspect" when explicitly set (otherwise keeping each card\'s aspect), and ignores count, vector and name. ' +
      '"aspect" chooses the frame aspect ratio to fit the subject or request. "vector" makes vector cards (real ' +
      'editable shapes) instead of pictures: "icon" for icons, logos, symbols and simple flat drawings (drawn as SVG), ' +
      '"illustration" for fuller flat-colour art (drawn flat and traced); "none" for pictures. "seamless" makes a flat, ' +
      'tileable 1:1 texture (and repairs any visible seams). "name" is the cards\' name: ' +
      '2-4 words for what is drawn (e.g. Mossy Cobblestone), not the prompt; left empty, one is written from the prompt.',
    params: [
      { key: 'prompt', label: 'Prompt', type: 'text', default: '{{input}}' },
      { key: 'into', label: 'Into', type: 'select', options: ['new cards', 'new version'], default: 'new cards' },
      { key: 'refs', label: 'References', type: 'select', options: ['set', 'start', 'none'], default: 'set' },
      { key: 'original', label: 'Attach originals', type: 'boolean', default: false },
      { key: 'name', label: 'Name', type: 'text', default: '' },
      { key: 'count', label: 'Count', type: 'number', default: 4 },
      { key: 'aspect', label: 'Aspect', type: 'select', options: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'], default: '1:1' },
      { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'medium' },
      { key: 'seamless', label: 'Seamless', type: 'boolean', default: false },
      { key: 'transparent', label: 'Transparent', type: 'boolean', default: false },
      { key: 'styles', label: 'Styles', type: 'styles', default: [] },
      { key: 'vector', label: 'Vector', type: 'select', options: ['none', 'icon', 'illustration'], default: 'none' },
    ],
  },
  edit: {
    label: 'Edit', needs: 'images',
    help: 'Change cards of the set as the prompt says: each gets a new version (the same card, not a new one). "cards" ' +
      'picks which (ids of cards in the set, comma-separated); empty, or none of them in the set: every card in the set. ' +
      '"aspect" can change the card\'s aspect ratio (or "keep" to keep its current one). The set after it is the edited cards.',
    params: [
      { key: 'prompt', label: 'Prompt', type: 'text', default: '{{input}}' },
      { key: 'cards', label: 'Cards', type: 'text', default: '' },
      { key: 'aspect', label: 'Aspect', type: 'select', options: ['keep', '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'], default: 'keep' },
      { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'medium' },
    ],
  },
  vectorize: {
    label: 'Vectorize', needs: 'images', help: 'Trace each picture in the set into a new vector card (editable shapes), as it is.',
    params: [
      { key: 'colors', label: 'Colours', type: 'number', default: 16 },
      { key: 'detail', label: 'Detail', type: 'select', options: ['low', 'medium', 'high'], default: 'medium' },
      { key: 'redraw', label: 'Redraw flat first', type: 'boolean', default: false },
    ],
  },
  explore: {
    label: 'Explore', needs: 'nothing', help: 'The AI writes different directions for the brief and renders each.',
    params: [
      { key: 'brief', label: 'Brief', type: 'text', default: '{{input}}' },
      { key: 'count', label: 'Directions', type: 'number', default: 8 },
      { key: 'aspect', label: 'Aspect', type: 'select', options: ['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'], default: '1:1' },
      { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'low' },
      { key: 'styles', label: 'Styles', type: 'styles', default: [] },
    ],
  },
  variations: {
    label: 'Variations', needs: 'images', help: 'Variations of every card in the set.',
    params: [
      { key: 'count', label: 'Per card', type: 'number', default: 4 },
      { key: 'strength', label: 'Strength', type: 'select', options: ['subtle', 'strong'], default: 'subtle' },
      { key: 'prompt', label: 'Extra direction', type: 'text', default: '' },
      { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'medium' },
    ],
  },
  restyle: {
    label: 'Style sweep', needs: 'images', help: 'Redraw every card in each chosen style (empty = all styles).',
    params: [
      { key: 'styles', label: 'Styles', type: 'styles', default: [] },
      { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'medium' },
    ],
  },
  detect: { label: 'Detect objects', needs: 'images', help: 'Box each distinct element in each image (as the project brief asks), one card per box.', params: [] },
  extract: { label: 'Extract', needs: 'assets', help: 'Draw each box (and each planned card) as its own picture.', params: [] },
  run_preset: {
    label: 'Run preset', needs: 'images',
    help: 'Run a prompt preset on each card: an edit (a new version), an answer (in its chat) or its properties.',
    params: [{ key: 'preset', label: 'Preset', type: 'preset', default: 'snip-ai-check' }],
  },
  remove_bg: { label: 'Remove background', needs: 'images', help: 'Isolate the subject of each card.', params: [] },
  score: {
    label: 'Score', needs: 'images', help: 'The AI rates each image against the criteria (0-10).',
    params: [{ key: 'criteria', label: 'Criteria', type: 'text', default: '{{input}}' }],
  },
  check_redo: {
    label: 'Check, redo the misses', needs: 'images',
    help: 'The AI checks each card\'s current picture against the goal and a reference picture ("against": "previous" ' +
      'the card\'s picture before the step before this one, "start" its picture when the run started, "original" its ' +
      'source crop or first version, "none" the goal alone). A card that misses is made again the way its picture was ' +
      'made (same prompt and references) with what was wrong added, up to "retries" times; one that never passes keeps ' +
      'its best try. Works on pictures made by Generate, Variations, Edit, Run preset (edits) and Remove background.',
    params: [
      { key: 'goal', label: 'Goal', type: 'text', default: '{{input}}' },
      { key: 'against', label: 'Compare with', type: 'select', options: ['previous', 'start', 'original', 'none'], default: 'previous' },
      { key: 'retries', label: 'Retries', type: 'number', default: 2 },
    ],
  },
  pick_top: { label: 'Keep best', needs: 'images', help: 'Keep the best-scored cards.', params: [{ key: 'k', label: 'How many', type: 'number', default: 3 }] },
  mark_final: { label: 'Mark final', needs: 'any', help: 'Mark the cards with a picture final.', params: [] },
  make_views: {
    label: 'Make views', needs: 'images',
    help: "Draw the front, left, back and right of each card (4 images each). They belong to the card, and Make 3D model uses them.",
    params: [{ key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'high' }],
  },
  ask_me: {
    label: 'Ask me', needs: 'any', help: 'Pause and let you pick which cards go on.',
    params: [
      { key: 'question', label: 'Question', type: 'text', default: 'Pick the ones to keep' },
      { key: 'pick', label: 'Suggested count', type: 'number', default: 3 },
    ],
  },
  make_slides: {
    label: 'Make slides', needs: 'images',
    help: 'A slide card (16:9 ideation page for review) of the set, with the variations made from those cards; the brief says what it is for (one slide, show the prompts…).',
    params: [
      { key: 'brief', label: 'What it is for', type: 'text', default: '{{input}}' },
      { key: 'variations', label: 'With their variations', type: 'boolean', default: true },
      { key: 'versions', label: 'With their versions', type: 'boolean', default: false },
      { key: 'prompts', label: 'Show the prompts', type: 'boolean', default: false },
    ],
  },
  collect: { label: 'Collect into frame', needs: 'any', help: 'Gather the set into one new frame.', params: [{ key: 'name', label: 'Frame name', type: 'text', default: 'Results' }] },
  plan_assets: {
    label: 'Plan a list', needs: 'nothing', help: 'The AI lists every separate piece the brief needs, one card each (reference images help).',
    params: [{ key: 'brief', label: 'Brief', type: 'text', default: '{{input}}' }],
  },
  sheets: {
    label: 'Sheets', needs: 'assets', help: 'Draw the planned cards on sheets (grouped by size) and box each one.',
    params: [{ key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], default: 'high' }],
  },
}

/** Steps of older saved recipes: the AI check and Make Solid are Run preset steps, Approve is Mark final, and the
 *  removed send step is dropped. */
export function upgradeSteps(steps: unknown): Step[] {
  if (!Array.isArray(steps)) return []
  return steps.flatMap((s: Step): Step[] => {
    const t = (s?.type ?? '') as string
    if (t === 'check') return [{ type: 'run_preset', params: { preset: 'snip-ai-check' }, note: s.note }]
    if (t === 'solid_until_clean')
      return [{ type: 'run_preset', params: { preset: 'snip-ai-check' }, note: s.note }, { type: 'run_preset', params: { preset: 'snip-make-solid' } }]
    if (t === 'approve') return [{ type: 'mark_final', note: s.note }]
    if (t === 'send_to_blender') return []
    return [s]
  })
}

/** Names the built-in recipes shipped with before: a stored built-in still called that gets the current name. */
export const OLD_RECIPE_NAMES: Record<string, string> = { 'recipe-concept-3d': 'Concept → 3D-ready assets', 'recipe-asset-sheet': 'Asset sheet → assets' }

/** True when steps use a step type that is gone. */
export const hasOldSteps = (steps: unknown) =>
  Array.isArray(steps) && steps.some((s) => ['check', 'solid_until_clean', 'approve', 'send_to_blender'].includes((s as Step)?.type as string))

/** Re-render: a picture drawn fresh from its own current version (the design) and its original (the detail), so the
 *  softening of many edits in a row is gone, and nothing of the design drifts. */
const RERENDER =
  'Draw image 1 again from scratch as a clean, full-quality render. Keep exactly the same object, design, parts, ' +
  'shapes, proportions, colours, materials, view, framing and composition as image 1, including every change it has. ' +
  'Render it with crisp edges and fine, sharp surface detail, at the level of detail and rendering quality of image 2 ' +
  'when one is attached. No smearing, blur, muddy textures, noise or compression artefacts; nothing added or removed.'
const RERENDER_GOAL =
  'The same picture as image 1: the same object, design, parts, shapes, proportions, colours, materials, view and ' +
  'framing, nothing missing, added or moved; but drawn sharper and cleaner, with full fine detail and no smearing or blur.'

export const BUILTIN_RECIPES: Recipe[] = [
  {
    id: 'recipe-concept-3d', name: 'Concept → 3D-ready pieces', builtin: true, input: 'selection',
    description: "Select a concept image. Detects every element, extracts each, checks it, makes it solid with the check's fixes, marks them final.",
    steps: [
      { type: 'detect' }, { type: 'extract' }, { type: 'run_preset', params: { preset: 'snip-ai-check' } },
      { type: 'run_preset', params: { preset: 'snip-make-solid' } }, { type: 'mark_final' },
    ],
  },
  {
    id: 'recipe-explore', name: 'Explore a brief', builtin: true, input: 'text',
    description: '8 different directions, scored against the brief; the best 3 get 4 close variations each, gathered in one frame.',
    steps: [
      { type: 'explore', params: { count: 8, quality: 'low' } },
      { type: 'score' },
      { type: 'pick_top', params: { k: 3 } },
      { type: 'variations', params: { count: 4, strength: 'subtle', quality: 'medium' } },
      { type: 'collect', params: { name: 'Explore: {{input}}' } },
    ],
  },
  {
    id: 'recipe-style-sweep', name: 'Style sweep', builtin: true, input: 'selection',
    description: 'Select images. Each is redrawn in every style from the Library.',
    steps: [{ type: 'restyle', params: { styles: [] } }, { type: 'collect', params: { name: 'Style sweep' } }],
  },
  {
    id: 'recipe-asset-sheet', name: 'Brief → sheets → pieces', builtin: true, input: 'both',
    description: 'Describe what you need (optionally select a reference). Plans the list, draws it on sheets, extracts and checks every piece.',
    steps: [{ type: 'plan_assets' }, { type: 'sheets' }, { type: 'extract' }, { type: 'run_preset', params: { preset: 'snip-ai-check' } }],
  },
  {
    id: 'recipe-multi-view', name: 'Multi-view turnaround', builtin: true, input: 'selection',
    description: "Select images. Draws the front, left, back and right of each (4 images per card).",
    steps: [{ type: 'make_views' }],
  },
  {
    id: 'recipe-rerender', name: 'Re-render', builtin: true, input: 'selection',
    description: 'Select pictures that went soft over many edits. Each is drawn fresh as a new version (its current picture for the design, its original for detail), checked against the picture it had, and drawn again (up to twice) when the design drifted.',
    steps: [
      { type: 'generate', params: { into: 'new version', refs: 'set', original: true, prompt: RERENDER, quality: 'high' } },
      { type: 'check_redo', params: { goal: RERENDER_GOAL, against: 'previous', retries: 2 } },
    ],
  },
]

export interface RunLog {
  t: number
  text: string
}

export interface RecipeRunView {
  id: number
  project: string
  name: string
  status: 'running' | 'waiting' | 'done' | 'failed' | 'cancelled'
  step: number
  steps: Step[]
  set: string[]
  log: RunLog[]
  images: number
  maxImages: number
  question?: { text: string; pick: number; choices: string[] }
  created: number
  updated: number
}

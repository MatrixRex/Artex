/** Actions for the selected cards: one list (cardActions), so what a card can do is decided once: for one card its
 *  kind adds its own entries (kinds/, KindView.actions) to the shared ones; for several, the shared ones go by the
 *  kinds' specs (hasPoster, caps). The right-click
 *  menu and the selection toolbar's ⋯ show all of it; the toolbar
 *  shows the few flagged `toolbar` as buttons. Export (Image, Vector) is in the list too, and the Project
 *  menu's Export finals uses the same submenu for every final card. The Inspector only shows information. */
import { type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { Blend, Box, Check, Layers, Presentation, RotateCcw, Scissors } from 'lucide-react'
import { api, currentProjectId } from '../lib/api'
import { caps, gridOf, hasPoster, kindSpec, type BoardStack, type Preset } from '../lib/types'
import { ImageEditor, type EditorMode } from '../components/ImageEditor'
import { attempt, studio, useStudio } from './store'
import { useAi } from './ai'
import { compositeSelected, layerable } from './composite'
import { expandPresetText, focusReprompt, focusSlides, usePrompt } from './prompt'
import { exportUrl } from './Shortcuts'
import { marksOn } from './boardView'
import { VectorizeDialog, vectorizeCards, vectorizeOptions } from '../panels/VectorizePanel'
import { exportFile, fileName, PNG_SCALES, savedSource, vectorSource, type ExportKind } from '../leafer/vector/exporter'
import { kindView } from '../kinds'
import { slidesExportUrl } from '../kinds/slides'

/** Model, quality and styles from the bar apply to every action. */
export function common() {
  const d = usePrompt.getState().draft
  return { styles: d.styles, quality: d.quality, model: d.model || undefined }
}

/** The text in the bar: the instructions that go with a card's actions (the bar keeps it whatever is selected). */
export const barText = () => usePrompt.getState().draft.text

/** The text as plain words for the Extract prompt (pasted references become their names). */
export function plainInstructions(text: string) {
  return expandPresetText(text)
    .replace(/\{\{ref:([\w-]+)\}\}/g, (_, id) => {
      const r = studio.get().stacks[id]
      return r ? `"${r.label || r.id}"` : ''
    })
    .trim()
}

/** Extract a card's box, with the bar's text as the artist's instructions. */
export async function runExtract(s: BoardStack, text: string) {
  return api.run('extract', { ids: [s.id], text: plainInstructions(text) })
}

/** Run a prompt preset on cards (with a card's own text in the bar, when one card is picked): an edit, an answer in a
 *  answer in each one's chat, or their properties, by the preset's mode. */
export async function runPreset(stacks: BoardStack[], p: Preset) {
  const one = stacks.length === 1 ? barText().trim() : ''
  for (const s of stacks) await api.edit({ ...common(), stack: s.id, kind: 'edit', text: `{{preset:${p.id}}}${one ? ` ${one}` : ''}` })
}

/** The prompt presets as a submenu, favourites first (the store keeps them sorted). */
export function presetItems(stacks: BoardStack[]): CardAction | null {
  const presets = usePrompt.getState().presets.filter((p) => p.kind === 'snippet')
  const cards = stacks.filter((s) => s.image && !s.busy && hasPoster(s.kind) && kindSpec(s.kind).media !== 'slides')
  if (!presets.length || !cards.length) return null
  const n = cards.length > 1 ? ` (${cards.length})` : ''
  return {
    label: `Presets${n}`,
    sub: presets.map((p) => ({
      label: p.name,
      hint: p.mode === 'answer' ? "Answers in the card's chat" : p.mode === 'properties' ? "Fills in the card's properties" : 'A new version',
      run: () => attempt(() => runPreset(cards, p)),
    })),
  }
}

/** The editors and dialogs an action opens (Masked edit, Extend, Vectorize options), shown by CardDialogs. */
export const useCardDialog = create<{ editor: { id: string; mode: EditorMode } | null; vectorize: string[] | null }>(() => ({
  editor: null,
  vectorize: null,
}))

export function CardDialogs() {
  const { editor, vectorize } = useCardDialog()
  const stacks = useStudio((s) => s.stacks)
  const es = editor && stacks[editor.id]
  // On <body>: a full-screen overlay inside a transformed element would be squeezed into it.
  return (
    <>
      {es && createPortal(<ImageEditor stack={es} mode={editor.mode} onClose={() => useCardDialog.setState({ editor: null })} />, document.body)}
      {vectorize && createPortal(<VectorizeDialog stacks={vectorize} onClose={() => useCardDialog.setState({ vectorize: null })} />, document.body)}
    </>
  )
}

export const openEditor = (id: string, mode: EditorMode) => useCardDialog.setState({ editor: { id, mode } })

/** One entry of the action list. `sub` makes it a submenu; `sep` draws a line before it. `toolbar` also makes it a
 *  button on the selection toolbar (with `icon`; `ai` makes it amber); `id` names the ones the toolbar draws its own
 *  way (Make sheet opens a small panel there), with the cards they work on in `ids`. */
export interface CardAction {
  label: string
  icon?: ComponentType<{ className?: string }>
  hint?: string
  keys?: string
  disabled?: boolean
  /** The current choice in its submenu. */
  on?: boolean
  sep?: boolean
  run?: () => unknown
  href?: string
  sub?: CardAction[]
  toolbar?: boolean
  ai?: boolean
  id?: 'sheet'
  ids?: string[]
  /** Where it goes among the shared entries when a kind adds it (kinds/types.ts KindActions). */
  order?: number
}

/** Edit a card with the marks drawn on it (the prompt bar's Edit does this when the card has marks). The marks stay
 *  on this version's drawing layer (the result is a new version, shown without them). */
export async function applyMarks(s: BoardStack, text = barText()) {
  const marks = marksOn(s)
  const data = await marks.flatten()
  // Written notes among the marks join the instructions.
  const full = [text.trim(), marks.text].filter(Boolean).join('. ')
  const ok = await attempt(() => api.edit({ ...common(), stack: s.id, kind: 'marks', text: full, marks: data, agent: usePrompt.getState().draft.agentEdit }))
  marks.pin()
  return ok
}

/** Re-render: the built-in recipe of that name on the cards (drawn fresh as a new version, checked, redone on drift). */
export function rerenderItem(stacks: BoardStack[]): CardAction | null {
  const ids = stacks.filter((s) => s.image && !s.busy && caps(s.kind).pictureEdits).map((s) => s.id)
  if (!ids.length) return null
  return {
    label: `Re-render${ids.length > 1 ? ` ${ids.length}` : ''}`,
    hint: 'Draw it fresh as a new version at full detail (its original for detail), checked and redone if the design drifts',
    run: () => attempt(() => api.startRun({ recipe: 'recipe-rerender', selection: ids })),
  }
}

export const makeSheet = (ids: string[], unify: boolean) => attempt(() => api.makeSheet(ids, unify, usePrompt.getState().draft.quality))
export const setFinal = (stacks: BoardStack[], on: boolean) => attempt(() => api.patchBoard({ stacks: stacks.map((s) => ({ id: s.id, final: on })) }))
export const extractAsset = (s: BoardStack) => attempt(() => runExtract(s, barText()))

/** Cards a selection's sheet can be made of (pictures, or boxes on a source not drawn yet). */
export const sheetable = (stacks: BoardStack[]) => stacks.filter((s) => !s.busy && (s.image || s.box))

/** Export for cards with a picture: Image (files in a format, every version, a contact sheet) and, for vector cards, Vector (SVG, PNG at a scale, PDF), for slide cards
 *  Slides (the HTML page). Null: nothing to export. */
export function exportAction(stacks: BoardStack[], label = 'Export'): CardAction | null {
  const pics = stacks.filter((s) => s.image && hasPoster(s.kind))
  if (!pics.length) return null
  const ids = pics.map((s) => s.id)
  const n = ids.length > 1 ? ` ${ids.length}` : ''
  const vectors = pics.filter((s) => kindSpec(s.kind).exports.includes('vector') && s.image?.svg)
  const anims = pics.filter((s) => kindSpec(s.kind).exports.includes('animation') && gridOf(s.image?.media))
  const videos = pics.filter((s) => kindSpec(s.kind).exports.includes('video') && s.image?.media?.type === 'video')
  const models = pics.filter((s) => kindSpec(s.kind).exports.includes('model') && s.image?.media?.type === 'model')
  const decks = pics.filter((s) => kindSpec(s.kind).exports.includes('slides') && s.image?.media?.type === 'slides')
  const animUrl = (format: string) => `/api/p/${encodeURIComponent(currentProjectId())}/animation-export?stacks=${anims.map((s) => encodeURIComponent(s.id)).join(',')}&format=${format}`
  const vector = (kind: ExportKind, scale = 1) => () => attempt(() => exportVectors(vectors, kind, scale))
  return {
    label,
    sub: [
      ...(decks.length
        ? [
            {
              label: `Slides${decks.length < pics.length ? ` (${decks.length})` : ''}`,
              sub: [{ label: decks.length > 1 ? `HTML files (${decks.length})` : 'HTML file', hint: 'One page with the pictures inside: opens in any browser, offline', href: slidesExportUrl(decks.map((s) => s.id)) }],
            },
          ]
        : []),
      ...unityItems(pics),
      {
        label: 'Image',
        sub: [
          { label: `Files${n}`, keys: 'Shift+X', hint: 'The current version of each, as made', href: exportUrl(ids, 'zip') },
          ...(['png', 'webp', 'jpg'] as const).map((f) => ({ label: f === 'jpg' ? 'JPG' : f === 'webp' ? 'WebP' : 'PNG', hint: 'The current version of each', href: exportUrl(ids, 'zip', false, f) })),
          { label: 'All versions', sep: true, href: exportUrl(ids, 'zip', true) },
          { label: 'Contact sheet', hint: 'One PNG with every card and its name', href: exportUrl(ids, 'sheet') },
        ],
      },
      ...(models.length
        ? [
            {
              label: `Model${models.length < pics.length ? ` (${models.length})` : ''}`,
              sub: [
                {
                  label: models.length > 1 ? `Model files (${models.length})` : 'Model file',
                  hint: 'As imported (.glb / .gltf)',
                  href: `/api/p/${encodeURIComponent(currentProjectId())}/model-export?stacks=${models.map((s) => encodeURIComponent(s.id)).join(',')}`,
                },
              ],
            },
          ]
        : []),
      ...(videos.length
        ? [
            {
              label: `Video${videos.length < pics.length ? ` (${videos.length})` : ''}`,
              sub: [
                {
                  label: videos.length > 1 ? `Video files (${videos.length})` : 'Video file',
                  hint: 'As imported (.mp4 / .webm)',
                  href: `/api/p/${encodeURIComponent(currentProjectId())}/video-export?stacks=${videos.map((s) => encodeURIComponent(s.id)).join(',')}`,
                },
              ],
            },
          ]
        : []),
      ...(anims.length
        ? [
            {
              label: `Animation${anims.length < pics.length ? ` (${anims.length})` : ''}`,
              sub: [
                { label: 'GIF', hint: 'Looping, at its fps (ping-pong played out)', href: animUrl('gif') },
                { label: 'Animated WebP', href: animUrl('webp') },
                { label: 'Sheet + JSON', hint: 'The sheet PNG and its frame rects and fps (Unity, Godot, Phaser)', href: animUrl('sheet') },
                { label: 'Frames (PNGs)', href: animUrl('frames') },
              ],
            },
          ]
        : []),
      ...(vectors.length
        ? [
            {
              label: `Vector${vectors.length < pics.length ? ` (${vectors.length})` : ''}`,
              sub: [
                { label: 'SVG', run: vector('svg') },
                ...PNG_SCALES.map((k) => ({ label: `PNG ${k}x`, run: vector('png', k) })),
                { label: 'PDF', run: vector('pdf') },
              ],
            },
          ]
        : []),
    ],
  }
}

/** Where a linked texture is in its Unity project ("Assets/Textures/Wall.png"). */
export const unityAsset = (u: NonNullable<BoardStack['unity']>) => u.path.slice(u.root.length + 1).replace(/\\/g, '/')

/** Unity (server unity.ts): link one card to a texture in a Unity project, which Artex then writes over (Unity reimports
 *  it and sends back the game camera's picture, as a version on the card's "· Unity" card); send linked cards again; the
 *  link's options. */
function unityItems(pics: BoardStack[]): CardAction[] {
  const one = pics.length === 1 ? pics[0] : null
  const linked = pics.filter((s) => s.unity)
  const u = one?.unity
  const pick = (s: BoardStack) =>
    attempt(async () => {
      const path = await api.dialog({
        kind: 'open',
        title: 'The texture in your Unity project that this card replaces',
        filter: 'Textures (*.png;*.jpg;*.tga)|*.png;*.jpg;*.jpeg;*.tga',
        initial: s.unity ? s.unity.path.replace(/[\\/][^\\/]*$/, '') : undefined,
      })
      if (path) await api.unityLink(s.id, { path })
    })
  if (one && u) {
    return [{
      label: 'Unity',
      hint: `${unityAsset(u)}${u.status ? `: ${u.status}` : ''}`,
      sub: [
        { label: 'Send now', hint: `Write over ${unityAsset(u)}; Unity reimports it and sends back the Game view`, run: () => attempt(() => api.unitySend(one.id)) },
        { label: 'Send each new version', on: u.auto, hint: 'Whenever the current version changes', run: () => attempt(() => api.unityLink(one.id, { auto: !u.auto })) },
        {
          label: `Auto-iterate${u.rounds ? ` · ${u.rounds} left` : ''}`,
          hint: "Each capture goes to the chat and the edit it proposes runs by itself, until the rounds are used up or the chat proposes no edit",
          sub: [
            { label: 'Off', on: !u.rounds, run: () => attempt(() => api.unityLink(one.id, { rounds: 0 })) },
            ...[3, 5, 10].map((n) => ({ label: `${n} rounds`, on: u.rounds === n, hint: 'Starts now with a fresh capture', run: () => attempt(() => api.unityLink(one.id, { rounds: n })) })),
            {
              label: 'Hold colours',
              sep: true,
              on: u.hold,
              hint: "Pull each new version back to the start version's overall colour before it is sent (image models drift warm and yellow)",
              run: () => attempt(() => api.unityLink(one.id, { hold: !u.hold })),
            },
          ],
        },
        { label: 'Ask the chat about each capture', on: u.review, hint: "The card's chat compares the Game view with what you are going for and proposes the next edit", run: () => attempt(() => api.unityLink(one.id, { review: !u.review })) },
        { label: 'Change texture…', sep: true, hint: u.path, run: () => pick(one) },
        { label: 'Unlink', hint: 'The texture keeps the last version sent (the original is in the project folder, unity/originals)', run: () => attempt(() => api.unityLink(one.id, { path: null })) },
      ],
    }]
  }
  if (one) {
    return [{
      label: 'Unity',
      sub: [{ label: 'Link to texture…', hint: 'Pick a texture in a Unity project: this card is written over it, and Unity sends back how the game camera sees it', run: () => pick(one) }],
    }]
  }
  if (!linked.length) return []
  return [{ label: 'Unity', sub: [{ label: `Send ${linked.length} linked`, hint: 'Write each over its texture again', run: () => attempt(async () => { for (const s of linked) await api.unitySend(s.id) }) }] }]
}

/** Vector cards to files (an open card exports its live document). */
async function exportVectors(stacks: BoardStack[], kind: ExportKind, scale: number) {
  for (const s of stacks) {
    const src = (await vectorSource.live?.(s.id)) ?? (await savedSource(s.image!.svg!, fileName(s.label)))
    await exportFile(src, kind, scale)
  }
}

export function vectorizeItem(ids: string[]): CardAction {
  const o = vectorizeOptions()
  return {
    label: 'Vectorize',
    sub: [
      { label: 'Trace', hint: `${o.colors ? `${o.colors} colours` : 'auto colours'}, ${o.detail} detail`, run: () => vectorizeCards(ids, { redraw: false }) },
      { label: 'Redraw flat, then trace', hint: 'AI image', run: () => vectorizeCards(ids, { redraw: true }) },
      { label: 'Options…', hint: 'Colours, detail and redraw, kept for the next trace', run: () => useCardDialog.setState({ vectorize: ids }) },
    ],
  }
}

/** Every action for the selected cards, in groups (a line between groups). Empty for no cards. */
export function cardActions(stacks: BoardStack[]): CardAction[][] {
  if (!stacks.length) return []
  const all = stacks.every((s) => s.final)
  const final: CardAction = {
    label: `${all ? 'Not final' : 'Mark final'}${stacks.length > 1 ? ` ${stacks.length}` : ''}`, keys: 'Shift+A', icon: Check,
    hint: all ? undefined : 'Done: picked for a batch export (Project menu › Export finals)', run: () => setFinal(stacks, !all),
    toolbar: stacks.length > 1,
  }
  const exp = exportAction(stacks)
  if (stacks.length === 1) return singleActions(stacks[0], final, exp)

  // Pictures that can be traced into vector cards.
  const traceable = stacks.filter((s) => caps(s.kind).trace && s.image).map((s) => s.id)
  const toExtract = stacks.filter((s) => s.box && !s.image && !s.busy).map((s) => s.id)
  const sheet = sheetable(stacks).map((s) => s.id)
  const ai: CardAction[] = []
  if (sheet.length >= 2)
    ai.push({
      label: `Make sheet of ${sheet.length}`,
      icon: Layers,
      toolbar: true,
      id: 'sheet',
      ids: sheet,
      disabled: sheet.length > 12,
      hint: 'Draw them together on one sheet so they match, then give each card its matching version (up to 12)',
      sub: [
        { label: 'One family', hint: 'Shared materials, colours and rendering; each keeps its own differences', run: () => makeSheet(sheet, true) },
        { label: 'Separate items', run: () => makeSheet(sheet, false) },
      ],
    })
  const layers = stacks.filter(layerable)
  if (layers.length >= 2)
    ai.push({
      label: `Composite ${layers.length}`,
      icon: Blend,
      toolbar: true,
      ai: true,
      hint: 'Layered cards become one new picture the size of the bottom one: the others lit by its light and casting shadows into it (notes in the bar: where the sun is…)',
      run: () => void compositeSelected(),
    })
  const slidable = slidesOf(stacks)
  if (slidable.length) ai.push(makeSlidesItem(slidable.length))
  const modelable = modelableOf(stacks)
  if (modelable.length) ai.push(make3DItem(modelable.map((s) => s.id)))
  if (toExtract.length) ai.push({ label: `Extract ${toExtract.length}`, icon: Scissors, ai: true, toolbar: true, run: () => attempt(() => api.run('extract', { ids: toExtract })) })
  const presets = presetItems(stacks)
  if (presets) ai.push(presets)
  const rerender = rerenderItem(stacks)
  if (rerender) ai.push(rerender)
  const out: CardAction[] = [final]
  if (traceable.length) out.push(vectorizeItem(traceable))
  if (exp) out.push(exp)
  return [ai, out].filter((g) => g.length)
}

/** Pictures a slide card can show (not other slide cards). */
export const slidesOf = (stacks: BoardStack[]) => stacks.filter((s) => s.image && hasPoster(s.kind) && kindSpec(s.kind).media !== 'slides')

/** Cards that can be turned into a 3D model (pictures, not models or slides). */
export const modelableOf = (stacks: BoardStack[]) => stacks.filter((s) => s.image && hasPoster(s.kind) && s.kind !== 'model' && s.kind !== 'slides')

const make3DItem = (ids: string[], disabled = false): CardAction => {
  const none = useAi.getState().state?.status.model3d.ready === false
  return {
    label: ids.length > 1 ? `Make 3D (${ids.length})` : 'Make 3D model',
    icon: Box,
    ai: true,
    order: 42,
    disabled: disabled || none,
    hint: none ? 'No 3D model is set up: open AI providers in Settings' : 'Generate a solid (untextured) 3D model (uses turnaround views when present)',
    run: () => attempt(() => api.make3D({ stacks: ids }), ids.length > 1 ? `Making ${ids.length} 3D models` : 'Making 3D model'),
  }
}

/** Make slides: the prompt bar in Slides mode with the selection on it (say what the page is for, then Make slides). */
const makeSlidesItem = (n: number): CardAction => ({
  label: 'Make slides…', icon: Presentation, ai: true, order: 45,
  hint: `An ideation page of ${n > 1 ? `these ${n} cards` : 'this card'} and their variations for review: say what it is for in the bar`,
  run: focusSlides,
})

/** Stable by `order` (default 100): a kind's entries among the shared ones. */
const byOrder = (list: CardAction[]) => list.map((x, i) => ({ x, i })).sort((a, b) => (a.x.order ?? 100) - (b.x.order ?? 100) || a.i - b.i).map((e) => e.x)

const repromptable = (s: BoardStack) =>
  !!s.image && s.kind === 'image' && ['generate', 'variation', 'rerender', 'edit', 'inpaint', 'remove_bg', 'branch'].includes(s.image.op) && !!s.image.prompt

/** One card: the shared entries (Extract, Final, Export) and its kind's own. */
function singleActions(s: BoardStack, final: CardAction, exp: CardAction | null): CardAction[][] {
  const busy = s.busy
  const own = kindView(s.kind).actions?.(s) ?? {}
  const ai: CardAction[] = [...(own.ai ?? [])]
  if (repromptable(s))
    ai.push({
      label: 'Re-prompt…',
      icon: RotateCcw,
      ai: true,
      order: 40,
      disabled: busy,
      hint: 'Edit the prompt with the agent and run the previous action again instead of editing the image',
      run: () => {
        studio.set({ selected: [s.id] })
        focusReprompt()
      },
    })
  if (slidesOf([s]).length) ai.push(makeSlidesItem(1))
  if (modelableOf([s]).length) ai.push(make3DItem([s.id], busy))
  if (s.box && !s.image) ai.push({ label: 'Extract', icon: Scissors, ai: true, toolbar: true, disabled: busy, hint: 'Cut it out of its source, with your text in the bar as instructions', run: () => extractAsset(s), order: 20 })
  const out: CardAction[] = [final]
  if (exp) out.push(exp)
  return [byOrder(ai), byOrder(own.tools ?? []), out].filter((g) => g.length)
}

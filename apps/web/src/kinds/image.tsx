/** Image card: each version a picture (generated, imported, edited, cut from a box on another image). Edited as a
 *  picture: AI edits, Masked edit, Adjust, presets, Detect, paint layers, crop. */
import { Brush, Image as ImageIcon, Wand2 } from 'lucide-react'
import { api } from '../lib/api'
import type { BoardStack, HistoryImage } from '../lib/types'
import { attempt, studio } from '../studio/store'
import { useAi } from '../studio/ai'
import { focusAnimate, focusCharacter } from '../studio/prompt'
import { barText, common, extractAsset, openEditor, presetItems, rerenderItem, vectorizeItem, type CardAction } from '../studio/CardActions'
import type { KindActions, KindView } from './types'
import { imageEdit } from './imageEdit'
import { CANVAS } from '../lib/palette'

export const imageView: KindView = {
  icon: ImageIcon,
  look: { fill: null, stroke: CANVAS.cardEdge },
  labelRow: true,
  actions: imageActions,
  inspector: [ConvertSection],
  open: imageEdit,
}

/** The grids offered for a new animation (columns × rows). */
export const ANIM_GRIDS: [number, number][] = [[4, 1], [4, 2], [3, 3], [4, 4]]

/** Edits work on the picture. A text edit is typed in the prompt bar with the card selected; Masked edit is on the toolbar. */
function imageActions(s: BoardStack): KindActions {
  if (!s.image) return {}
  const busy = s.busy
  // Picture actions need an image editing model; the notice strip and the prompt bar link to setting one up.
  const off = busy || useAi.getState().state?.status.imageEdit.ready === false
  const ai: CardAction[] = [
    { label: 'Masked edit…', icon: Brush, toolbar: true, disabled: off, hint: 'Paint over an area and say what it becomes', run: () => openEditor(s.id, 'brush'), order: 50 },
  ]
  const presets = presetItems([s])
  if (presets) ai.push({ ...presets, disabled: off, order: 60 })
  const quick = (kind: 'remove_bg' | 'seamless') => attempt(() => api.edit({ ...common(), stack: s.id, kind, ...(kind === 'remove_bg' ? { text: barText() } : {}) }))
  const tools: CardAction[] = [
    {
      label: 'Adjust',
      sub: [
        { label: 'Extend…', disabled: off, run: () => openEditor(s.id, 'extend') },
        { label: 'Remove background', disabled: off, run: () => quick('remove_bg') },
        { label: 'Make seamless', disabled: off, hint: 'Shift by half a tile and repaint where the edges meet', run: () => quick('seamless') },
        { label: 'Upscale 2×', disabled: busy, hint: '2× resample (Lanczos), not an AI upscale', run: () => attempt(() => api.upscale(s.id, 2)) },
        {
          label: 'Black & white',
          on: !!s.effects?.bw,
          sep: true,
          hint: 'Live black-and-white effect (applied on export)',
          run: () => attempt(() => api.patchBoard({ stacks: [{ id: s.id, effects: s.effects?.bw ? null : { ...s.effects, bw: true } }] })),
        },
        { ...rerenderItem([s])!, label: 'Re-render', disabled: off, sep: true },
      ],
    },
    vectorizeItem([s.id]),
    {
      label: 'Make animation…',
      hint: 'Make animation mode in the prompt bar: say what it does (walk cycle, attack…) and pick the frames; a new animation card goes beside it',
      disabled: busy,
      run: () => {
        studio.set({ selected: [s.id] })
        focusAnimate()
      },
    },
    { label: 'Use as sprite sheet', hint: 'A new animation card from this picture, its grid guessed from the gaps between cells', run: () => attempt(() => api.asSheet(s.id)) },
  ]
  if (s.box) tools.push({ label: 'Re-extract from source', disabled: busy, run: () => extractAsset(s) })
  tools.push({
    label: 'Split character…',
    hint: 'Split character mode in the prompt bar: a T-pose body and each part or weapon on its own, new images for 3D. The parts you marked are separated; with no marks the AI decides',
    disabled: busy,
    run: () => {
      studio.set({ selected: [s.id] })
      focusCharacter()
    },
  })
  tools.push({ label: 'Detect objects', hint: 'The AI boxes each distinct element (props, UI pieces, icons, characters…), one card per box', run: () => attempt(() => api.run('detect', { source: s.id })) })
  return { ai, tools }
}

function ConvertSection({ s, history }: { s: BoardStack; history: HistoryImage[] }) {
  return s.image ? <ConvertCallout ids={[s.id]} imported={history[0]?.op === 'import'} described={!!s.description} /> : null
}

/** Images made outside the studio have no information: the AI names, describes and tags them, and a single
 *  element also gets its category. */
export function ConvertCallout({ ids, imported, described }: { ids: string[]; imported: boolean; described: boolean }) {
  if (!imported && described) return null
  const n = ids.length > 1 ? ` ${ids.length}` : ''
  return (
    <section className="flex items-center gap-2 border-b border-line bg-raised px-3 py-2 text-callout text-fg-muted">
      <div className="min-w-0 flex-1">{imported ? 'Imported image: it has no information yet.' : 'No description yet.'}</div>
      <button
        className="btn-ai btn-sm shrink-0"
        title="The AI looks at the image: renames it, writes a description and tags; a single element also gets its category"
        onClick={() => attempt(() => api.run('convert', { ids }), `Converting ${ids.length === 1 ? 'it' : `${ids.length} cards`}`)}
      >
        <Wand2 className="size-3" /> Convert{n}
      </button>
    </section>
  )
}

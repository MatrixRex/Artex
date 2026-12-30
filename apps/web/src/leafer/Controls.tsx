/** The tool strip and the mark options on the Leafer board: the same colours, sizes and fills as on the tldraw
 *  canvas. Style changes apply to the selected marks (one undo step) and to the next mark or vector shape. */
import { Fragment, useEffect, useState } from 'react'
import { ArrowUpRight, Circle, Eraser, Frame, Hand, ImagePlus, MessageSquarePlus, Minus, MousePointer2, MoveUpRight, Paintbrush, PenTool, Pencil, PencilLine, Spline, Square, SquareDashed, Star, Triangle, Type } from 'lucide-react'
import clsx from 'clsx'
import { EditorEvent, type App, type IUI } from 'leafer-editor'
import { COLORS, SWATCH, applyStyle, isMark, kindOf, type MarkStyle } from './marks'
import { cardOf, type LeaferSync } from './sync'
import { STRIP } from './card'
import { ANNOTATE_TOOLS, MARK_TOOLS, slotsOf, useTools, type Tool, type ToolDef } from './tools'
import { CARD_TOOLS } from './vector/cardTools'
import { useOpenView } from './openViews'
import { api } from '../lib/api'
import { studio, useStudio } from '../studio/store'
import type { BoardCtx } from './boardCtx'
import type { StripTool } from '../kinds'
import { Segmented, ToolSlot, type SlotTool } from '../components/ui'
import { BarSep } from '../studio/contextBar'

/** The board's tools, grouped in slots and the slots in sections (docs/ui-redesign.md §3.2). Vector's shapes and pen
 *  draw into a vector card (a new one on an empty spot or an image card); the Notes tools make marks, which are notes
 *  for the AI. Every one answers to its key; the strip shows only STRIP_TOOLS (and the Notes ones while an image or
 *  vector card is selected). Paint is not in the strip: it is the selected card's Edit (or B), see KEY_TOOLS. */
export const TOOLS: ToolDef[] = [
  { id: 'select', icon: MousePointer2, name: 'Select', keys: 'V', slot: 'Move' },
  { id: 'hand', icon: Hand, name: 'Hand', keys: 'H', slot: 'Move' },
  { id: 'frame', icon: Frame, name: 'Frame', keys: 'Shift+F', slot: 'Frame' },
  { id: 'card', icon: SquareDashed, name: 'Card', keys: 'C', hint: 'an empty card to fill', slot: 'Frame' },
  { id: 'rect', icon: Square, name: 'Rectangle', keys: 'R', slot: 'Shape', group: 'Vector' },
  { id: 'ellipse', icon: Circle, name: 'Ellipse', keys: 'O', slot: 'Shape', group: 'Vector' },
  { id: 'line', icon: Minus, name: 'Line', keys: 'L', slot: 'Shape', group: 'Vector' },
  { id: 'arrow', icon: MoveUpRight, name: 'Arrow', keys: 'Shift+L', slot: 'Shape', group: 'Vector' },
  { id: 'polygon', icon: Triangle, name: 'Polygon', slot: 'Shape', group: 'Vector' },
  { id: 'star', icon: Star, name: 'Star', slot: 'Shape', group: 'Vector' },
  { id: 'pen', icon: PenTool, name: 'Pen', keys: 'P', hint: 'vector paths', slot: 'Pen', group: 'Vector' },
  { id: 'pencil', icon: PencilLine, name: 'Pencil', keys: 'Shift+P', hint: 'freehand vector paths', slot: 'Pen', group: 'Vector' },
  { id: 'draw', icon: Pencil, name: 'Marker', keys: 'D', slot: 'Annotate', group: 'Notes' },
  { id: 'markArrow', icon: ArrowUpRight, name: 'Arrow mark', keys: 'A', slot: 'Annotate', group: 'Notes' },
  { id: 'text', icon: Type, name: 'Text', keys: 'T', slot: 'Text', group: 'Notes' },
  { id: 'eraser', icon: Eraser, name: 'Eraser', keys: 'E', hint: 'rub out marks', slot: 'Eraser', group: 'Notes' },
]

/** Board tools with a key but no button: Paint (B) works on the selected image card, whose toolbar has it too. */
export const KEY_TOOLS: ToolDef[] = [{ id: 'paint', icon: Paintbrush, name: 'Paint', keys: 'B', hint: 'paint on a card', slot: 'Paint' }]

/** What each section's heading says when hovered, and the colour of its icons. */
const GROUPS: Record<string, { title: string; tone?: string }> = {
  Vector: { title: 'Vector: shapes and paths go into a vector card' },
  Notes: { title: 'Notes for the AI: marks and text it reads when you apply them', tone: 'text-note' },
}

/** The board's strip: Select and Frame, then buttons that make a card in the middle of the view, then Notes. */
const STRIP_TOOLS: Tool[] = ['select', 'frame']
const NOTES = TOOLS.filter((t) => t.group === 'Notes')

/** The strip's New buttons: a card in the free spot nearest the middle of the view, selected (a chat with its reply box
 *  focused; a vector card opens to draw in). */
const NEW: (StripTool & { run: (b: BoardCtx) => void })[] = [
  {
    id: 'newChat', icon: MessageSquarePlus, name: 'New chat', hint: 'ask the agent', slot: 'Chat', group: 'New',
    run: (b) => made(b, api.newChat(), (id) => setTimeout(() => document.querySelector<HTMLElement>(`[data-chat-reply="${id}"]`)?.focus(), 60)),
  },
  {
    id: 'newImage', icon: ImagePlus, name: 'New image', hint: 'an empty card to generate, paint or drop a picture into', slot: 'Image', group: 'New',
    run: (b) => made(b, api.newEmpty({ size: { w: 1024, h: 1024 }, w: 290, h: 290, label: 'Card' })),
  },
  { id: 'newVector', icon: Spline, name: 'New vector card', hint: 'opens to draw in', slot: 'Vector', group: 'New', run: (b) => void b.vector.newCard(freeNear(middle(b), 400, STRIP)) },
]

const middle = (b: BoardCtx) => {
  const { width, height } = b.app.tree.canvas.bounds
  return b.app.tree.getPagePoint({ x: width / 2, y: height / 2 })
}

/** The centre of the free square of `size` page units (and `below` more under it: a card's name strip) nearest `at`,
 *  16 from other cards, searched in rings. */
function freeNear(at: { x: number; y: number }, size: number, below = 0) {
  const gap = 16
  const cards = Object.values(studio.get().stacks).filter((s) => s.x != null && s.y != null)
  const free = (x: number, y: number) =>
    !cards.some((c) => x - size / 2 - gap < c.x! + c.w && c.x! < x + size / 2 + gap && y - size / 2 - gap < c.y! + c.h && c.y! < y + size / 2 + below + gap)
  const step = size / 2
  for (let r = 0; r <= 12; r++)
    for (let i = -r; i <= r; i++)
      for (const [dx, dy] of [[i, -r], [i, r], [-r, i], [r, i]])
        if (free(at.x + dx * step, at.y + dy * step)) return { x: at.x + dx * step, y: at.y + dy * step }
  return at
}

function made(b: BoardCtx, req: Promise<{ id: string }>, then?: (id: string) => void) {
  b.tools.set('select')
  void req.then(
    ({ id }) => b.tools.selectWhenThere(id, () => then?.(id)),
    (e) => studio.set({ error: (e as Error).message }),
  )
}

const BASE_SLOTS = slotsOf<StripTool>([...TOOLS.filter((t) => STRIP_TOOLS.includes(t.id)), ...NEW])
const NOTES_SLOTS = slotsOf<StripTool>(NOTES)
const ALL_SLOTS = [...BASE_SLOTS, ...NOTES_SLOTS]

/** The Notes tools show while an image or vector card is selected (or one of them is on). */
function useBoardSlots() {
  const card = useStudio((s) => s.selected.some((id) => ['image', 'vector'].includes(s.stacks[id]?.kind ?? '')))
  const notes = useTools((s) => NOTES.some((t) => t.id === s.tool))
  return card || notes ? ALL_SLOTS : BASE_SLOTS
}

const slotKey = (strip: string, slot: string) => `studio.toolSlot.${strip}.${slot}`

function readSlots(strip: string, slots: { id: string }[]) {
  const out: Record<string, string> = {}
  for (const s of slots) {
    try {
      const v = localStorage.getItem(slotKey(strip, s.id))
      if (v) out[s.id] = v
    } catch {
      /* storage unavailable */
    }
  }
  return out
}

const BOARD_STRIP: { id: string; useSlots(): { id: string; tools: StripTool[] }[]; allSlots?: { id: string }[]; useTool(): string; pick(b: BoardCtx, id: string): void } = {
  id: 'board',
  useSlots: useBoardSlots,
  // The slots it can show, so a slot that is hidden for now still has its remembered tool.
  allSlots: ALL_SLOTS,
  useTool: () => useTools((s) => s.tool) as string,
  pick: (b: BoardCtx, id: string) => {
    const n = NEW.find((t) => t.id === id)
    if (n) n.run(b)
    else b.tools.set(id as Tool)
  },
}

/** The tool strip: the board's slots, or the open view's (an open vector card's tools, Image edit's paint tools and
 *  Crop). Each slot shows its family's last used tool (kept in this browser), so a key press shows up on its slot too. */
export function ToolStrip({ b }: { b: BoardCtx }) {
  const open = useOpenView()
  const strip = open?.view.strip ?? BOARD_STRIP
  // Keyed by the strip, so its hooks and remembered slots start over when another view opens.
  return <Strip key={strip.id} b={b} strip={strip} />
}

function Strip({ b, strip }: { b: BoardCtx; strip: typeof BOARD_STRIP }) {
  const slots = strip.useSlots()
  const tool = strip.useTool()
  const [last, setLast] = useState(() => readSlots(strip.id, strip.allSlots ?? slots))
  const slot = slots.find((s) => s.tools.some((t) => t.id === tool))
  useEffect(() => {
    if (!slot || slot.tools.length < 2 || last[slot.id] === tool) return
    setLast((l) => ({ ...l, [slot.id]: tool }))
    try {
      localStorage.setItem(slotKey(strip.id, slot.id), tool)
    } catch {
      /* storage unavailable */
    }
  }, [slot, strip, tool, last])
  return (
    // Over an open view's overlay (Image edit's crop handles close on a click outside them).
    <div className="absolute left-3 top-1/2 z-[360] flex -translate-y-1/2 material-bar flex-col gap-0.5 p-1" data-strip={strip.id}>
      {slots.map((s, i) => {
        const on = s === slot
        const shown = on ? tool : (s.tools.find((t) => t.id === last[s.id]) ?? s.tools[0]).id
        const group = s.tools[0].group
        const starts = group !== slots[i - 1]?.tools[0].group
        const g = group ? GROUPS[group] : undefined
        return (
          <Fragment key={s.id}>
            {starts && i > 0 && <div className="mx-1 my-0.5 h-px bg-line" />}
            {starts && g && (
              <div className={clsx('cursor-default select-none text-center text-caption font-medium', g?.tone ?? 'text-fg-faint')} title={g?.title}>
                {group}
              </div>
            )}
            <ToolSlot label={s.id} tools={s.tools as SlotTool[]} shown={shown} on={on} tone={g?.tone} onPick={(id) => strip.pick(b, id)} />
          </Fragment>
        )
      })}
    </div>
  )
}

const SIZES: { v: MarkStyle['size']; px: number }[] = [
  { v: 's', px: 2 },
  { v: 'm', px: 4 },
  { v: 'l', px: 6 },
  { v: 'xl', px: 9 },
]

/** Colour, thickness and fill for the mark tools and for selected marks, in the context bar. Shows `fallback`
 *  when no mark tool is on and no mark is selected. Annotate tools and marks say that marks are notes for the AI. (The
 *  vector tools have their own fill and stroke: vector/VectorOverlay.tsx VectorStyleBar.) */
export function DrawControls({ app, sync, fallback = null }: { app: App; sync: LeaferSync; fallback?: React.ReactNode }) {
  const tool = useTools((s) => s.tool)
  const next = useTools((s) => s.style)
  const [selected, setSelected] = useState<IUI[]>([])
  useEffect(() => {
    const update = () => setSelected(app.editor.list.filter(isMark))
    const id = app.editor.on_(EditorEvent.SELECT, update)
    return () => app.editor.off_(id)
  }, [app])
  if (!selected.length && !MARK_TOOLS.includes(tool)) return <>{fallback}</>

  // Selected marks: their shared style (or "mixed"); otherwise what the next mark will get.
  const shared = <K extends keyof MarkStyle>(k: K): MarkStyle[K] | null => {
    if (!selected.length) return next[k]
    const vals = new Set(selected.map((m) => (m.data?.style as MarkStyle | undefined)?.[k]))
    return vals.size === 1 ? ([...vals][0] as MarkStyle[K]) : null
  }
  const kinds = new Set(selected.length ? selected.map(kindOf) : [({ draw: 'pen', markArrow: 'arrow' } as Record<string, string>)[tool]])
  const marks = selected.length > 0 || MARK_TOOLS.includes(tool)
  const hasFill = kinds.has('rect') || kinds.has('ellipse')

  const set = <K extends keyof MarkStyle>(k: K, v: MarkStyle[K]) => {
    useTools.setState({ style: { ...next, [k]: v } })
    if (!selected.length) return
    sync.history.record(selected, () => {
      for (const m of selected) applyStyle(m, { ...(m.data?.style as MarkStyle), [k]: v })
    })
    for (const m of selected) {
      const card = cardOf(m)
      if (card) sync.touchLayer(card)
      else sync.touchFree()
    }
  }

  return (
    <>
      <span className="shrink-0 text-fg-2">{selected.length ? `${selected.length} mark${selected.length > 1 ? 's' : ''} selected` : TOOL_NAMES[tool] ?? 'Marks'}</span>
      {marks && <NoteForAI />}
      <BarSep />
      <div className="flex shrink-0 items-center gap-1" role="radiogroup" aria-label="Colour">
        {COLORS.map((c) => (
          <button
            key={c}
            title={c}
            aria-label={c}
            role="radio"
            aria-checked={shared('color') === c}
            onClick={() => set('color', c)}
            className={clsx('size-4 rounded-full border-2 transition', shared('color') === c ? 'border-fg' : 'border-transparent hover:border-fg-faint')}
            style={{ background: SWATCH[c] }}
          />
        ))}
      </div>
      <BarSep />
      <Segmented
        className="w-36 shrink-0"
        value={shared('size')}
        onChange={(v) => set('size', v)}
        options={SIZES.map((z) => ({ value: z.v, title: `Thickness ${z.v.toUpperCase()}`, label: <span className="w-4 rounded-full bg-current" style={{ height: z.px }} /> }))}
      />
      {hasFill && (
        <>
          <span className="ml-1 shrink-0 text-fg-faint">Fill</span>
          <Segmented
            className="w-36 shrink-0"
            value={shared('fill')}
            onChange={(f) => set('fill', f)}
            options={[
              { value: 'none', label: 'None' },
              { value: 'semi', label: 'Light' },
              { value: 'solid', label: 'Solid' },
            ]}
          />
        </>
      )}
    </>
  )
}

/** Said in the context bar for the vector tools on the board. */
export const VECTOR_HINT = 'Draw on an empty spot or an image card for a new vector card · on a vector card to draw into it'

/** Said wherever Annotate's options show: its marks are instructions, not artwork. */
const NoteForAI = () => <span className="shrink-0 text-note">Marks are notes for the AI</span>

/** What the context bar calls each tool. */
export const TOOL_NAMES: Partial<Record<Tool, string>> = Object.fromEntries([...CARD_TOOLS, ...TOOLS, ...KEY_TOOLS].map((t) => [t.id, t.name]))

const TOOL_HINTS: Partial<Record<Tool, string>> = {
  select: 'Click a card to select it · drag on the board to select several · double-click a card to open it (crop and paint an image, edit a vector card)',
  hand: 'Drag to move around the board (or hold Space with any tool)',
  frame: 'Drag to draw a frame · cards dropped in it go with it',
  card: 'Drag (or click) for an empty card · paint, draw, drop a file or generate into it',
  eraser: 'Drag across marks to rub them out',
  paint: 'Click a card’s picture to paint it (or select an image card and pick Edit)',
}

/** The context bar when the tool has no options: its name and what it does. */
export function ToolHint() {
  const tool = useTools((s) => s.tool)
  return (
    <>
      <span className="shrink-0 text-fg-2">{TOOL_NAMES[tool] ?? tool}</span>
      {ANNOTATE_TOOLS.includes(tool) && <NoteForAI />}
      {TOOL_HINTS[tool] && <span className="truncate text-fg-faint">{TOOL_HINTS[tool]}</span>}
    </>
  )
}

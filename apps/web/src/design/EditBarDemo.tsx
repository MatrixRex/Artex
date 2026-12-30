/** The catalogue's edit bar (the context bar of an open card; live: PaintBar, VectorEditBar): the Design panel's rules in a 32 px row.
 *  Every control 24 px; things that belong together share one box or one strip (the menus, a brush's size and
 *  hardness, its opacity and flow, the two colours, pressure, the point tools, the handle modes, Join and Split,
 *  snapping); groups 8 px apart, a hairline between the menus and the tool. Static values. */
import { useState, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, Combine, Grid3x3, Lasso, Magnet, MousePointer2, PaintBucket, Paintbrush, PenTool, Ruler, Scissors, SlidersHorizontal, SquareDashed, X } from 'lucide-react'
import clsx from 'clsx'
import { ColorPicker, IconButton } from '../components/ui'
import { Box, Num } from '../components/PropGrid'

const RED = '#E8483A' // ui-allow: a demo swatch
const WHITE = '#FFFFFF' // ui-allow: a demo swatch
const GREY = '#D9D9D9' // ui-allow: a demo swatch

/** A number inside a Box, with its own state, for the demo. */
function M(p: Omit<Parameters<typeof Num>[0], 'onChange'>) {
  const [v, setV] = useState(p.value)
  return <Num fixed {...p} value={v} onChange={setV} />
}

const Bar = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2">
    <span className="t-hint">{label}</span>
    <div className="overflow-x-auto rounded-pop border border-line bg-panel">
      <div className="flex h-8 w-max min-w-full items-center gap-2 px-3 text-callout text-fg-muted">{children}</div>
    </div>
  </div>
)

const Sep = () => <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />

/** The two menus in one strip: the card (its name) and Selection. */
const Menus = ({ icon: I, name }: { icon: typeof Paintbrush; name: string }) => (
  <span className="btn-group">
    <button className="btn-ghost btn-sm max-w-48 rounded-none">
      <I className="size-3.5 shrink-0 text-fg-faint" />
      <span className="truncate font-medium text-fg">{name}</span>
      <ChevronDown className="size-3 shrink-0 text-fg-faint" />
    </button>
    <button className="btn-ghost btn-sm rounded-none">
      <SquareDashed className="size-3.5" /> Selection <ChevronDown className="size-3 text-fg-faint" />
    </button>
  </span>
)

/** Toggles that belong together, in one strip; the one on is filled. */
function Strip({ items, start = 0, icons }: { items: { label?: string; icon?: typeof Paintbrush; title: string }[]; start?: number | null; icons?: boolean }) {
  const [on, setOn] = useState(start)
  return (
    <span className="btn-group">
      {items.map((it, i) =>
        icons && it.icon ? (
          <IconButton key={i} size="sm" icon={it.icon} label={it.title} on={on === i} onClick={() => setOn(i)} />
        ) : (
          <button key={i} className={clsx('btn-ghost btn-sm rounded-none', on === i && 'bg-control-on text-fg')} title={it.title} onClick={() => setOn(i)}>
            {it.icon && <it.icon className="size-3" />} {it.label}
          </button>
        ),
      )}
    </span>
  )
}

/** Independent switches in one strip (each on or off). */
function Switches({ items }: { items: { icon: typeof Paintbrush; title: string; on: boolean }[] }) {
  const [on, setOn] = useState(items.map((i) => i.on))
  return (
    <span className="btn-group">
      {items.map((it, i) => (
        <IconButton key={i} size="sm" icon={it.icon} label={it.title} on={on[i]} onClick={() => setOn(on.map((x, j) => (j === i ? !x : x)))} />
      ))}
    </span>
  )
}

const Done = () => <button className="btn-primary btn-sm shrink-0">Done</button>

const SNAPS = [
  { icon: Magnet, title: 'Snap to points', on: true },
  { icon: Ruler, title: 'Smart guides', on: true },
  { icon: Grid3x3, title: 'Snap to the pixel grid', on: false },
]

export function EditBarDemo() {
  return (
    <div className="flex flex-col gap-4">
      <Bar label="Image edit, Brush">
        <Menus icon={Paintbrush} name="gen_3 v2" />
        <Sep />
        <span className="shrink-0 text-fg-2">Brush</span>
        <button className="select-box inline-flex w-auto max-w-40 shrink-0 items-center gap-1 px-2" title="The brush: pick another, import, or edit it (catalogue: Brush library)">
          <span className="truncate">Studio Pen</span> <ChevronDown className="size-3 shrink-0 text-fg-faint" />
        </button>
        <Box className="w-auto shrink-0 items-center gap-1 divide-x-0 px-0.5">
          <ColorPicker inset value={RED} onChange={() => {}} />
          <button className="grid size-4 place-items-center text-fg-faint hover:text-fg" title="Swap the colours (X)">
            <ArrowLeftRight className="size-3" />
          </button>
          <ColorPicker inset value={WHITE} onChange={() => {}} />
        </Box>
        <Box className="w-auto shrink-0">
          <M label="Size" unit="px" value={40} />
          <M label="Hardness" unit="%" value={0} />
        </Box>
        <Box className="w-auto shrink-0">
          <M label="Opacity" unit="%" value={100} />
          <M label="Flow" unit="%" value={100} />
        </Box>
        <button className="btn-outline btn-sm shrink-0">
          <SlidersHorizontal className="size-3" /> Brush Studio
        </button>
        <span className="ml-auto" />
        <Done />
      </Bar>

      <Bar label="Vector edit, Rectangle (the next shape's style)">
        <Menus icon={PenTool} name="Garden Sign" />
        <Sep />
        <span className="shrink-0 text-fg-2">Rectangle</span>
        <span className="shrink-0 text-fg-faint">Next shape</span>
        <Box className="w-auto shrink-0">
          <label className="flex items-center gap-1 pr-2 pl-0.5">
            <ColorPicker inset value={GREY} onChange={() => {}} />
            <span className="text-fg-faint">Fill</span>
          </label>
          <label className="flex items-center gap-1 pr-2 pl-0.5">
            <ColorPicker inset value={WHITE} onChange={() => {}} />
            <span className="text-fg-faint">Stroke</span>
          </label>
          <M label="Width" value={1} />
        </Box>
        <span className="min-w-0 truncate text-fg-faint">Drag to draw · Shift for a square</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <Switches items={SNAPS} />
        </span>
        <Done />
      </Bar>

      <Bar label="Vector edit, editing points">
        <Menus icon={PenTool} name="Garden Sign" />
        <Sep />
        <button className="chip chip-on shrink-0" title="Stop editing points (Esc)">
          Points <X className="size-3" />
        </button>
        <Strip
          icons
          items={[
            { icon: MousePointer2, title: 'Move points (V)' },
            { icon: PenTool, title: 'Pen (P)' },
            { icon: Lasso, title: 'Lasso select points (Q)' },
            { icon: PaintBucket, title: 'Paint bucket: click an area to fill or empty it (K)' },
          ]}
        />
        <span className="flex shrink-0 items-center gap-1">
          <span className="text-fg-faint">Handles</span>
          <Strip items={[{ label: 'Free', title: 'Handles move on their own' }, { label: 'Angle', title: 'Handles stay in line' }, { label: 'Angle + length', title: 'In line and the same length' }]} start={1} />
        </span>
        <Box className="w-auto shrink-0">
          <M label="Radius" value={0} />
        </Box>
        <span className="btn-group">
          <button className="btn-ghost btn-sm rounded-none" title="Join two open ends, or close a path (Ctrl+J)">
            <Combine className="size-3" /> Join
          </button>
          <button className="btn-ghost btn-sm rounded-none" title="Cut the outline at the selected points">
            <Scissors className="size-3" /> Split
          </button>
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <Switches items={SNAPS} />
        </span>
        <Done />
      </Bar>
    </div>
  )
}

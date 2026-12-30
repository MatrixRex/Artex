/** The catalogue's Brush library and Brush Studio (leafer/paint/BrushPicker.tsx, BrushStudio.tsx), with the
 *  built-in brushes' strokes drawn by the real engine. */
import { useState } from 'react'
import { Copy, Eraser, ImagePlus, Plus, SlidersHorizontal, Upload, X } from 'lucide-react'
import clsx from 'clsx'
import { ColorPicker, IconButton, Segmented, SliderField, Toggle } from '../components/ui'
import { BUILTIN, BUILTIN_SETS } from '../leafer/paint/brushLibrary'
import { StrokeImage } from '../leafer/paint/BrushPicker'
import { SHAPES } from '../leafer/paint/brushImages'
import { CANVAS } from '../lib/palette'

export function BrushLibraryDemo() {
  const [set, setSet] = useState('Inking')
  const [pick, setPick] = useState('pen-studio')
  const sets = [...BUILTIN_SETS, 'Gouache Set']
  const shown = BUILTIN.filter((b) => b.set === set)
  return (
    <div className="popover flex h-[420px] w-[520px] flex-row gap-0 p-0">
      <div className="flex w-36 shrink-0 flex-col border-r border-line">
        <div className="px-3 pt-3 pb-2 t-title">Brushes</div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {sets.map((s) => (
            <button key={s} className={clsx('flex w-full items-center gap-2 py-1 pr-2 pl-3 text-left text-callout text-fg-2 hover:bg-hover', s === set && 'bg-sel/15 text-fg')} onClick={() => setSet(s)}>
              <span className="truncate">{s}</span>
            </button>
          ))}
        </div>
        <div className="border-t border-line p-1">
          <button className="btn-ghost btn-sm w-full justify-start">
            <Upload className="size-3" /> Import…
          </button>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-2 pl-3">
          <span className="min-w-0 flex-1 truncate text-body font-semibold text-fg">{set}</span>
          <IconButton size="sm" icon={Plus} label="New brush (opens Brush Studio)" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {shown.map((x, i) => (
            <div key={x.id} className={clsx('group flex cursor-default items-center gap-2 py-1 pr-2 pl-3 hover:bg-hover', x.id === pick && 'bg-sel/15')} onClick={() => setPick(x.id)}>
              <StrokeImage brush={x} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-callout text-fg">{x.name}</span>
                {i === 1 && <span className="truncate text-caption text-fg-faint">Changed</span>}
              </span>
              <span className="hidden shrink-0 group-hover:flex">
                <IconButton size="sm" icon={SlidersHorizontal} label="Edit in Brush Studio" />
                <IconButton size="sm" icon={Copy} label="Duplicate" />
              </span>
            </div>
          ))}
          {!shown.length && <div className="px-3 py-2 text-body text-fg-faint">No brushes in this set.</div>}
        </div>
      </div>
    </div>
  )
}

const SECTIONS = ['Stroke path', 'Stabilisation', 'Taper', 'Shape', 'Grain', 'Dynamics', 'Pen', 'Properties', 'About']

export function BrushStudioDemo() {
  const [section, setSection] = useState('Shape')
  const [v, setV] = useState({ roundness: 0.55, rotation: 0, scatter: 0.2, count: 1 })
  const [mode, setMode] = useState<'moving' | 'texture'>('texture')
  return (
    <div className="material-sheet flex h-[520px] w-[980px] max-w-full flex-col p-4">
      <div className="mb-4 flex items-center gap-2">
        <span className="text-title3 font-semibold text-fg">Brush Studio</span>
        <span className="truncate text-body text-fg-faint">Brush Pen</span>
        <IconButton className="ml-auto" icon={X} label="Cancel (Esc)" />
      </div>
      <div className="flex min-h-0 flex-1 gap-4">
        <nav className="flex w-36 shrink-0 flex-col">
          {SECTIONS.map((s) => (
            <button key={s} className={clsx('rounded-inner px-3 py-1 text-left text-callout text-fg-2 hover:bg-hover', s === section && 'bg-sel/15 text-fg')} onClick={() => setSection(s)}>
              {s}
            </button>
          ))}
        </nav>
        <div className="flex w-72 shrink-0 flex-col gap-3 overflow-y-auto pr-1">
          <div className="flex flex-col gap-2">
            <div className="text-caption font-medium text-fg-2">Shape source</div>
            <div className="grid grid-cols-6 gap-1">
              {SHAPES.map((x, i) => (
                <button key={x.id} title={x.label} className={clsx('grid size-10 place-items-center rounded-xs bg-canvas ring-1 ring-line transition hover:ring-line-strong', i === 2 && 'ring-2 ring-sel hover:ring-sel')}>
                  <span className="text-caption text-fg-faint">{x.label.slice(0, 2)}</span>
                </button>
              ))}
            </div>
            <button className="btn-outline btn-sm self-start">
              <ImagePlus className="size-3" /> Import image…
            </button>
          </div>
          <div className="flex flex-col gap-2">
            <div className="text-caption font-medium text-fg-2">Shape</div>
            <SliderField label="Roundness" value={v.roundness} min={0.05} max={1} step={0.01} format={(x) => `${Math.round(x * 100)}%`} onChange={(roundness) => setV({ ...v, roundness })} />
            <SliderField label="Rotation" value={v.rotation} min={-1} max={1} step={0.01} format={(x) => `${Math.round(x * 100)}%`} onChange={(rotation) => setV({ ...v, rotation })} />
            <SliderField label="Scatter" value={v.scatter} min={0} max={1} step={0.01} format={(x) => `${Math.round(x * 100)}%`} onChange={(scatter) => setV({ ...v, scatter })} />
            <SliderField label="Count" value={v.count} min={1} max={16} onChange={(count) => setV({ ...v, count })} />
          </div>
          <div className="flex flex-col gap-2">
            <div className="text-caption font-medium text-fg-2">Grain behaviour</div>
            <Segmented
              options={[
                { value: 'moving', label: 'Moving' },
                { value: 'texture', label: 'Texturised' },
              ]}
              value={mode}
              onChange={setMode}
            />
            <div className="flex gap-1">
              <Toggle on onChange={() => {}}>
                Randomised
              </Toggle>
              <Toggle on={false} onChange={() => {}}>
                Azimuth
              </Toggle>
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden rounded-pop bg-canvas ring-1 ring-line">
            <StrokeImage brush={{ ...BUILTIN.find((b) => b.id === 'pen-brush')!, size: 30 }} className="h-20 w-80" />
            <span className="pointer-events-none absolute top-2 left-3 t-hint">Drawing pad</span>
          </div>
          <div className="flex items-center gap-2">
            <ColorPicker value={CANVAS.fg} alpha={false} onChange={() => {}} />
            <span className="t-hint">Try the brush here; nothing on the pad is kept.</span>
            <button className="btn-ghost btn-sm ml-auto">
              <Eraser className="size-3" /> Clear
            </button>
          </div>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn">Cancel</button>
        <button className="btn-primary">Done</button>
      </div>
    </div>
  )
}

/** Brush Studio (docs/brush-engine.md; catalogue: Brush Studio): a dialog with the brush's sections at the left, the
 *  section's settings in the middle and a drawing pad at the right that paints with the brush as it is being changed.
 *  Done keeps the changes (a built-in becomes changed, and Reset in the library puts it back), Cancel drops them. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Eraser, ImagePlus, X } from 'lucide-react'
import clsx from 'clsx'
import { create } from 'zustand'
import { ColorPicker, IconButton, Segmented, SliderField, Toggle } from '../../components/ui'
import { useModal } from '../../components/useModal'
import { studio } from '../../studio/store'
import { penPoint, StrokePath, type Brush, type BrushOptions, type GrainMode } from './brush'
import { GRAINS, imageThumb, SHAPES } from './brushImages'
import { brushById, isBuiltin, saveBrushes, uploadBrushFile } from './brushLibrary'
import { grayOf, pngOf, squareGrain, squareShape } from './import/images'
import { drawStroke, Pad } from './pad'
import { setColor, usePaint } from './state'

const useDialog = create<{ id: string | null }>(() => ({ id: null }))

/** Open Brush Studio on a brush. */
export const openBrushStudio = (id: string) => useDialog.setState({ id })

/** Brush Studio while it is open (over everything, in the page's body). */
export function BrushStudioHost() {
  const id = useDialog((s) => s.id)
  return id ? createPortal(<BrushStudio key={id} id={id} onClose={() => useDialog.setState({ id: null })} />, document.body) : null
}

const SECTIONS = ['Stroke path', 'Stabilisation', 'Taper', 'Shape', 'Grain', 'Dynamics', 'Pen', 'Properties', 'About'] as const
type SectionId = (typeof SECTIONS)[number]

const pct = (v: number) => `${Math.round(v * 100)}%`
const signed = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`

function BrushStudio({ id, onClose }: { id: string; onClose: () => void }) {
  const modal = useModal(onClose)
  const [draft, setDraft] = useState<Brush>(() => brushById(id))
  const [section, setSection] = useState<SectionId>('Stroke path')
  const [saving, setSaving] = useState(false)
  const set = (patch: Partial<Brush>) => setDraft((d) => ({ ...d, ...patch }))
  const done = async () => {
    setSaving(true)
    try {
      const before = brushById(id)
      await saveBrushes([draft])
      // A new size or opacity here replaces the one set in the bar.
      if (draft.size !== before.size || draft.opacity !== before.opacity)
        usePaint.setState((s) => {
          const { [id]: _, ...rest } = s.sizes
          return { sizes: rest }
        })
      onClose()
    } catch (e) {
      studio.set({ error: `Could not keep the brush: ${(e as Error).message}` })
      setSaving(false)
    }
  }
  return (
    <div className="fixed inset-0 z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div {...modal} className="material-sheet flex h-[640px] max-h-full w-[980px] max-w-full flex-col p-4 outline-none">
        <div className="mb-4 flex items-center gap-2">
          <span className="text-title3 font-semibold text-fg">Brush Studio</span>
          <span className="truncate text-body text-fg-faint">{draft.name}</span>
          <IconButton className="ml-auto" icon={X} label="Cancel (Esc)" onClick={onClose} />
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
            <Settings section={section} b={draft} set={set} />
          </div>
          <DrawingPad brush={draft} />
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={saving} onClick={() => void done()}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}

/** A group of settings under a caption. */
const Group = ({ title, children }: { title?: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2">
    {title && <div className="text-caption font-medium text-fg-2">{title}</div>}
    {children}
  </div>
)

/** On/off settings side by side. */
const Switches = ({ children }: { children: ReactNode }) => <div className="flex gap-1">{children}</div>

function Settings({ section, b, set }: { section: SectionId; b: Brush; set: (p: Partial<Brush>) => void }) {
  const slider = (label: string, key: keyof Brush, min: number, max: number, format = pct, title?: string, step = 0.01) => (
    <SliderField label={label} title={title} value={b[key] as number} min={min} max={max} step={step} format={format} onChange={(v) => set({ [key]: v } as Partial<Brush>)} />
  )
  switch (section) {
    case 'Stroke path':
      return (
        <Group>
          {slider('Spacing', 'spacing', 0.01, 2, pct, 'Distance between dabs, as a part of their size')}
          {slider('Jitter', 'jitter', 0, 2, pct, 'How far dabs stray across the stroke, in brush sizes')}
          {slider('Fall off', 'falloff', 0, 1, pct, 'The stroke fades out along its length: more fades sooner')}
        </Group>
      )
    case 'Stabilisation':
      return (
        <Group>
          {slider('StreamLine', 'streamline', 0, 1, pct, 'The brush trails the pointer on a string and catches up at the end: smoother lines')}
          {slider('Stabilisation', 'stabilize', 0, 1, pct, 'An average of the last points: steadier the higher it is, with more lag')}
        </Group>
      )
    case 'Taper':
      return (
        <Group>
          {slider('Start', 'taperStart', 0, 1, pct, 'How long the taper at the start of a stroke is')}
          {slider('End', 'taperEnd', 0, 1, pct, 'How long the taper at the end is (put on when the pen lifts)')}
          {slider('Size', 'taperSize', 0, 1, pct, 'How thin the tips get')}
          {slider('Opacity', 'taperOpacity', 0, 1, pct, 'How faint the tips get')}
        </Group>
      )
    case 'Shape':
      return (
        <>
          <Group title="Shape source">
            <ImagePicker kind="shape" value={b.shape} onChange={(shape) => set({ shape: shape ?? 'round' })} />
            <Switches>
              <Toggle on={b.shapeInvert} title="Paint where the shape image is dark" onChange={(shapeInvert) => set({ shapeInvert })}>
                Invert
              </Toggle>
            </Switches>
          </Group>
          <Group title="Shape">
            {b.shape === 'round' && slider('Hardness', 'hardness', 0, 1, pct, 'Soft (0) to hard (100) edge')}
            {slider('Roundness', 'roundness', 0.05, 1, pct, 'Squash the shape (100: as it is)')}
            <SliderField label="Angle" value={Math.round((b.angle * 180) / Math.PI)} min={-180} max={180} format={(v) => `${v}°`} onChange={(v) => set({ angle: (v * Math.PI) / 180 })} />
            {slider('Rotation', 'rotation', -1, 1, signed, '0: the shape keeps its angle; 100%: it turns with the stroke; −100%: against it')}
            {slider('Scatter', 'scatter', 0, 1, pct, 'A random turn for each dab')}
            <SliderField label="Count" value={b.count} min={1} max={16} onChange={(count) => set({ count })} title="Stamps for each dab" />
            {slider('Count jitter', 'countJitter', 0, 1, pct, 'Fewer stamps at random')}
          </Group>
          <Group title="Shape behaviour">
            <Switches>
              <Toggle on={b.randomize} title="A random angle for each stroke" onChange={(randomize) => set({ randomize })}>
                Randomised
              </Toggle>
              <Toggle on={b.azimuth} title="The shape turns with the way the pen leans" onChange={(azimuth) => set({ azimuth })}>
                Azimuth
              </Toggle>
            </Switches>
            <Switches>
              <Toggle on={b.flipX} title="Mirror dabs left to right at random" onChange={(flipX) => set({ flipX })}>
                Flip X
              </Toggle>
              <Toggle on={b.flipY} title="Mirror dabs top to bottom at random" onChange={(flipY) => set({ flipY })}>
                Flip Y
              </Toggle>
            </Switches>
          </Group>
        </>
      )
    case 'Grain':
      return (
        <>
          <Group title="Grain source">
            <ImagePicker kind="grain" value={b.grain} onChange={(grain) => set({ grain })} />
          </Group>
          {b.grain && (
            <>
              <Group title="Grain behaviour">
                <Segmented<GrainMode>
                  options={[
                    { value: 'moving', label: 'Moving', title: 'The grain rolls with the brush' },
                    { value: 'texture', label: 'Texturised', title: 'The grain stays put on the picture, like paper' },
                  ]}
                  value={b.grainMode}
                  onChange={(grainMode) => set({ grainMode })}
                />
                <SliderField label="Scale" value={b.grainScale} min={0.05} max={8} step={0.01} format={pct} onChange={(grainScale) => set({ grainScale })} title="The grain's size" />
                {b.grainMode === 'moving' && slider('Zoom', 'grainZoom', 0, 1, pct, 'The grain grows with the brush size')}
                {b.grainMode === 'moving' && slider('Movement', 'grainMovement', 0, 1, pct, 'How far the grain rolls with the brush (100%: part of each dab)')}
                {b.grainMode === 'moving' && slider('Rotation', 'grainRotation', -1, 1, signed, 'The grain turns with the stroke')}
                {slider('Depth', 'grainDepth', 0, 1, pct, 'How much the grain takes away')}
                {slider('Depth jitter', 'grainDepthJitter', 0, 1, pct, 'Less depth at random, dab by dab')}
                <Switches>
                  <Toggle on={b.grainOffsetJitter} title="Start the grain somewhere else in each stroke" onChange={(grainOffsetJitter) => set({ grainOffsetJitter })}>
                    Offset jitter
                  </Toggle>
                  <Toggle on={b.grainInvert} title="Paint where the grain is dark" onChange={(grainInvert) => set({ grainInvert })}>
                    Invert
                  </Toggle>
                </Switches>
              </Group>
              <Group title="Grain image">
                {slider('Brightness', 'grainBrightness', -1, 1, signed)}
                {slider('Contrast', 'grainContrast', -1, 1, signed)}
              </Group>
            </>
          )}
        </>
      )
    case 'Dynamics':
      return (
        <>
          <Group title="Speed">
            {slider('Size', 'speedSize', -1, 1, signed, 'Fast strokes get thinner (below 0: thicker)')}
            {slider('Opacity', 'speedOpacity', -1, 1, signed, 'Fast strokes get fainter (below 0: stronger)')}
          </Group>
          <Group title="Jitter">
            {slider('Size', 'jitterSize', 0, 1, pct, 'A random size for each dab')}
            {slider('Opacity', 'jitterOpacity', 0, 1, pct, 'A random opacity for each dab')}
          </Group>
        </>
      )
    case 'Pen':
      return (
        <>
          <Group title="Pressure">
            {slider('Size', 'pressureSize', 0, 1, pct, 'Pressing harder makes the brush bigger')}
            {slider('Opacity', 'pressureOpacity', 0, 1, pct, 'Pressing harder covers more')}
            {slider('Flow', 'pressureFlow', 0, 1, pct, 'Pressing harder adds more with each dab')}
            {slider('Smallest size', 'minSize', 0, 1, pct, 'The size at the lightest touch, as a part of the full size')}
            {slider('Faintest opacity', 'minOpacity', 0, 1, pct, 'The opacity at the lightest touch')}
          </Group>
          <Group title="Tilt">
            {slider('Size', 'tiltSize', 0, 1, pct, 'Leaning the pen makes the brush bigger')}
            {slider('Opacity', 'tiltOpacity', 0, 1, pct, 'Leaning the pen makes it fainter')}
          </Group>
        </>
      )
    case 'Properties':
      return (
        <Group>
          <SliderField label="Size" value={b.size} min={1} max={1000} onChange={(size) => set({ size })} format={(v) => `${v}px`} title="The brush's size when picked" />
          {slider('Opacity', 'opacity', 0.01, 1, pct, 'The most one stroke covers')}
          {slider('Flow', 'flow', 0.01, 1, pct, 'How much each dab adds: lower builds up like an airbrush')}
        </Group>
      )
    case 'About':
      return (
        <Group>
          <label className="lbl">
            Name
            <input className="field" value={b.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="lbl">
            Set
            <input className="field" value={b.set} disabled={isBuiltin(b.id)} onChange={(e) => set({ set: e.target.value || 'My brushes' })} />
          </label>
          <p className="t-hint">
            {isBuiltin(b.id) ? 'Comes with Artex.' : b.source === 'procreate' ? 'Imported from Procreate.' : b.source === 'photoshop' ? 'Imported from Photoshop.' : 'Made here.'}
          </p>
          {!!b.notes?.length && (
            <div className="flex flex-col gap-1">
              <div className="text-caption font-medium text-fg-2">Not carried over</div>
              {b.notes.map((n) => (
                <p key={n} className="t-hint">
                  {n}
                </p>
              ))}
            </div>
          )}
        </Group>
      )
  }
}

function Thumb({ kind, id }: { kind: 'shape' | 'grain'; id: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    imageThumb(kind, id).then(
      (s) => live && setSrc(s),
      () => {},
    )
    return () => {
      live = false
    }
  }, [kind, id])
  return src ? <img src={src} alt="" draggable={false} className="size-full object-cover" /> : null
}

/** The built-in shapes or grains, the brush's own image, and Import image… */
function ImagePicker({ kind, value, onChange }: { kind: 'shape' | 'grain'; value: string | null; onChange: (id: string | null) => void }) {
  const list = kind === 'shape' ? SHAPES : GRAINS
  const own = value && value.startsWith('file:') ? value : null
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const pick = async (f: File) => {
    setBusy(true)
    try {
      const g = await grayOf(new Uint8Array(await f.arrayBuffer()))
      onChange(await uploadBrushFile(await pngOf(kind === 'shape' ? squareShape(g) : squareGrain(g))))
    } catch (e) {
      studio.set({ error: `Could not use ${f.name}: ${(e as Error).message}` })
    } finally {
      setBusy(false)
    }
  }
  const tile = (id: string | null, label: string, body: ReactNode) => (
    <button
      key={id ?? 'none'}
      title={label}
      aria-pressed={value === id}
      className={clsx('grid size-10 place-items-center overflow-hidden rounded-xs bg-canvas ring-1 ring-line transition hover:ring-line-strong', value === id && 'ring-2 ring-sel hover:ring-sel')}
      onClick={() => onChange(id)}
    >
      {body}
    </button>
  )
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-6 gap-1">
        {kind === 'grain' && tile(null, 'No grain', <span className="text-caption text-fg-faint">None</span>)}
        {list.map((x) => tile(x.id, x.label, <Thumb kind={kind} id={x.id} />))}
        {own && tile(own, 'This brush’s own image', <Thumb kind={kind} id={own} />)}
      </div>
      <button className="btn-outline btn-sm self-start" disabled={busy} title={kind === 'shape' ? 'A picture whose white is paint (it is made grey and square)' : 'A picture whose white lets paint through; tiles best when it repeats'} onClick={() => file.current?.click()}>
        <ImagePlus className="size-3" /> {busy ? 'Adding…' : 'Import image…'}
      </button>
      <input
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void pick(f)
        }}
      />
    </div>
  )
}

/** A sample stroke, so the pad isn't empty when a brush is opened. */
const sample = (w: number, h: number) =>
  Array.from({ length: 80 }, (_, i) => {
    const k = i / 79
    return { x: w * (0.15 + 0.7 * k), y: h * 0.5 + Math.sin(k * Math.PI * 2) * h * 0.12, pressure: 0.2 + 0.8 * Math.sin(Math.PI * k), t: i * 12 }
  })

/** Brush Studio's drawing pad: paints with the brush as it is in the dialog (pen pressure and tilt too). */
function DrawingPad({ brush }: { brush: Brush }) {
  const color = usePaint((s) => s.color)
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const pad = useRef<Pad | null>(null)
  const latest = useRef<BrushOptions>({ ...brush, color })
  latest.current = { ...brush, color }
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setSize({ w: Math.max(1, Math.floor(el.clientWidth)), h: Math.max(1, Math.floor(el.clientHeight)) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const show = () => {
    const c = canvas.current
    if (c && pad.current) pad.current.show(c.getContext('2d')!)
  }

  useEffect(() => {
    if (!size) return
    const p = new Pad(size.w, size.h)
    pad.current = p
    void drawStroke(p, latest.current, sample(size.w, size.h)).then(show)
    return () => {
      p.dispose()
      if (pad.current === p) pad.current = null
    }
  }, [size])

  const stroke = useRef<{ path: StrokePath; ready: Promise<void>; queue: ReturnType<typeof penPoint>[] | null } | null>(null)
  const at = (e: React.PointerEvent | PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const feed = (pts: ReturnType<typeof penPoint>[]) => {
    const s = stroke.current
    const p = pad.current
    if (!s || !p) return
    if (s.queue) return void s.queue.push(...pts)
    p.dabs(pts.flatMap((q) => s.path.to(q)))
    show()
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden rounded-pop bg-canvas ring-1 ring-line">
        {size && (
          <canvas
            ref={canvas}
            width={size.w}
            height={size.h}
            className="absolute inset-0 size-full touch-none"
            onPointerDown={(e) => {
              const p = pad.current
              if (!p || e.button !== 0) return
              try {
                e.currentTarget.setPointerCapture(e.pointerId)
              } catch {
                /* a pointer the browser no longer tracks: paint without capture */
              }
              const b = latest.current
              const s = { path: new StrokePath(b, (Math.random() * 2 ** 31) | 0), ready: p.begin(b), queue: [] as ReturnType<typeof penPoint>[] | null }
              stroke.current = s
              void s.ready.then(() => {
                const q = s.queue ?? []
                s.queue = null
                feed(q)
              })
              const { x, y } = at(e)
              feed([penPoint(x, y, e, e.nativeEvent)])
            }}
            onPointerMove={(e) => {
              if (!stroke.current) return
              const list = e.nativeEvent.getCoalescedEvents?.() ?? []
              feed((list.length ? list : [e.nativeEvent]).map((c) => penPoint(at(c).x, at(c).y, c, c)))
            }}
            onPointerUp={() => {
              const s = stroke.current
              stroke.current = null
              if (!s) return
              void s.ready.then(() => {
                const p = pad.current
                if (!p) return
                p.dabs(s.path.finish())
                const tapered = s.path.tapered()
                if (tapered) p.replay(tapered)
                p.end()
                show()
              })
            }}
          />
        )}
        <span className="pointer-events-none absolute top-2 left-3 t-hint">Drawing pad</span>
      </div>
      <div className="flex items-center gap-2">
        <ColorPicker value={color} alpha={false} title="Brush colour" onChange={setColor} />
        <span className="t-hint">Try the brush here; nothing on the pad is kept.</span>
        <button
          className="btn-ghost btn-sm ml-auto"
          title="Clear the pad"
          onClick={() => {
            pad.current?.clear()
            show()
          }}
        >
          <Eraser className="size-3" /> Clear
        </button>
      </div>
    </div>
  )
}

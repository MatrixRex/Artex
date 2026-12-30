/** The open vector card's Design panel (catalogue: Design panel), in the Inspector: what the selection is set by, after
 *  Figma. The align row, then Position, the live shape's own section (Polygon, Star, Ellipse), a selected repeat's or
 *  text on a path's settings, Appearance (opacity, blend, corners, mask), Fill and Stroke (paint.ts), Effects
 *  (effects.ts) and Actions (booleans, flatten, group, mask, outline stroke, text on a path, repeats, Make brush).
 *  Laid out on components/PropGrid.tsx: fields that belong together share one box, boxes 4 px apart, groups 8 px. Each
 *  change is one undo step. */
import { useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { Group, IUI, Path } from 'leafer-editor'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalDistributeCenter, Bold, ChevronDown, ChevronRight, Droplet, Eye, EyeOff, FlipHorizontal2, FlipVertical2, Group as GroupIcon, Image as ImageIcon,
  Italic, Layers, Link2, Minus, Paintbrush, Plus, Repeat, RotateCw, Shuffle, SlidersHorizontal, Spline, SquareDashed, SquareRoundCorner, SquaresExclude,
  SquaresIntersect, SquaresSubtract, SquaresUnite, Type, Ungroup, Unlink2, Waypoints, X,
} from 'lucide-react'
import clsx from 'clsx'
import { ColorPicker, IconButton, Section, Toggle } from '../../components/ui'
import { Box, Choice, Grid, ItemRow, Num, Pick, PlusMenu, Prop, PropRow } from '../../components/PropGrid'
import { usePopover } from '../../components/usePopover'
import { repeatGuideIn, type VectorController } from './session'
import { useVector } from './state'
import * as G from './geometry'
import type { BoolOp } from './geometry'
import { isBoolGroup, resultOf } from './booleans'
import { isVectorPath } from './doc'
import { MASK_TYPES, isPlainGroup, maskOf, type Align, type MaskType } from './structure'
import { LINE_STROKE, SHAPE_FILL, setNextStyle, type StyleFamily, type VectorStyle } from './nextStyle'
import {
  FILL_KINDS, PATTERNS, STROKE_KINDS, blendOf, colorOf, first, isGradient, kindOf, loadImageFile, makePaint, opacityOf, parseColor, patternOf, placeOf,
  stopsOf, toHex, withImage, withPattern, withPlace, withProps, withStops, type PaintKind, type PatternPreset, type Stop,
} from './paint'
import { EFFECT_COLOR, EFFECT_COLOR2, EFFECT_LABELS, EFFECT_TYPES, addEffect, effectsOf, removeEffect, setEffect, type EffectRef, type EffectType } from './effects'
import { hasCorners, radiusOf, setRadius, setShape, setSmoothing, shapeOf, sourceOf } from './shapes'
import { canOutline } from './outline'
import { isRepeat, setSpec as setRepeatSpec, sourceOf as repeatSource, specOf as repeatSpecOf, type RepeatSpec } from './repeat'
import { FONTS, isTextPath, setSpec as setTextSpec, specOf as textSpecOf, type TextPathSpec } from './textPath'
import { BUILT_IN_PROFILES, deleteProfile, profileOf, saveProfile, setWidths, useProfiles, widthsOf } from './widths'
import { builtInBrushes, brushOf, deleteBrush, sameBrush, setBrush, useBrushes, SCATTER_DEFAULTS, type Brush } from './brushes'

type Icon = ComponentType<{ className?: string }>
export type SetStyle = (fn: (p: Path) => void) => void

const stop = (e: React.PointerEvent) => e.stopPropagation()
const r2 = (v: number) => Math.round(v * 100) / 100
const opts = (l: [string, string][]) => l.map(([v, label]) => ({ v, label }))
const BLACK = { r: 0, g: 0, b: 0, a: 1 }
const L = 100000

/** One value when every item has the same, else null (mixed). */
function shared<T, U>(items: T[], f: (x: T) => U): U | null {
  const vs = new Set(items.map(f))
  return vs.size === 1 ? [...vs][0] : null
}

/** The paths whose style the panel shows: selected paths, and the results of selected boolean groups (a repeat: its
 *  item). Operands in an opened group draw nothing of their own, so they have none. */
export function styleTargets(sel: IUI[]): Path[] {
  const out: Path[] = []
  for (const u of sel) {
    if (isRepeat(u)) {
      const src = repeatSource(u)
      if (src) out.push(...styleTargets([src]))
    } else if (isBoolGroup(u)) {
      const r = resultOf(u)
      if (r) out.push(r)
    } else if (isVectorPath(u) && !isBoolGroup(u.parent) && !isTextPath(u.parent)) out.push(u)
  }
  return out
}

/** The tool family a path was drawn with: shapes, lines, or the pen. */
function pathFamily(p: Path): StyleFamily {
  const s = shapeOf(p)
  return s ? (s.kind === 'line' ? 'line' : 'shape') : 'pen'
}

/** A change in the panel is the last used style of the kind of item it was made on (nextStyle.ts): the next one drawn
 *  takes it. Only plain colours carry over (a gradient or image stays where it is). */
function rememberStyle(targets: Path[]) {
  const p = targets[0]
  if (!p) return
  const paint = (v: unknown) => {
    const f = first(v)
    const k = kindOf(f)
    return k === 'none' ? null : k === 'solid' ? toHex(colorOf(f) ?? BLACK) : undefined
  }
  const fill = paint(p.fill)
  const stroke = paint(p.stroke)
  setNextStyle(pathFamily(p), {
    ...(fill !== undefined ? { fill } : {}),
    ...(stroke !== undefined ? { stroke } : {}),
    strokeWidth: (p.strokeWidth as number) ?? 1,
    strokeAlign: (p.strokeAlign as VectorStyle['strokeAlign']) ?? 'center',
    strokeCap: (p.strokeCap as VectorStyle['strokeCap']) ?? 'none',
    strokeJoin: (p.strokeJoin as VectorStyle['strokeJoin']) ?? 'miter',
    dash: (p.dashPattern as number[] | undefined)?.[0] ?? 0,
  })
}

/** The panel, for the open card's selection. */
export function Design({ vector }: { vector: VectorController }) {
  useVector((s) => s.rev)
  const sel = vector.selection
  if (!sel.length) return <p className="border-b border-line p-3 text-callout text-fg-faint">Select items on the card (or in Layers) to change them. Double-click a path to edit its points.</p>
  const targets = styleTargets(sel)
  const set: SetStyle = (fn) => vector.edit(targets, fn)
  const done = () => {
    vector.endEdit()
    rememberStyle(targets)
  }
  const one = sel.length === 1 ? sel[0] : null
  const shape = one && isVectorPath(one) ? shapeOf(one) : null
  const params = shape && (shape.kind === 'polygon' || shape.kind === 'star' || shape.kind === 'ellipse') ? shape : null
  const repeat = one && isRepeat(one) ? (one as Group) : null
  const text = one && isTextPath(one) ? (one as Group) : null
  return (
    <div className="flex flex-col" onPointerDown={stop}>
      <AlignRow vector={vector} sel={sel} />
      <Section id="vector.Position" title="Position">
        <PositionFields vector={vector} sel={sel} />
      </Section>
      {params && one && (
        <Section id="vector.Shape" title={SHAPE_TITLES[params.kind]}>
          <ShapeFields vector={vector} path={one as Path} />
        </Section>
      )}
      {repeat && (
        <Section id="vector.Repeat" title={REPEAT_TITLES[repeatSpecOf(repeat).kind]}>
          <RepeatFields vector={vector} g={repeat} />
        </Section>
      )}
      {text && (
        <Section id="vector.Text" title="Text on path">
          <TextFields vector={vector} g={text} />
        </Section>
      )}
      <Section id="vector.Appearance" title="Appearance">
        <AppearanceFields vector={vector} sel={sel} targets={targets} set={set} done={done} />
      </Section>
      {targets.length > 0 && (
        <>
          <PaintSection attr="fill" targets={targets} set={set} done={done} />
          <PaintSection attr="stroke" targets={targets} set={set} done={done} />
          <EffectsSection targets={targets} set={set} done={done} />
        </>
      )}
      <Section id="vector.Actions" title="Actions">
        <Actions vector={vector} sel={sel} />
      </Section>
    </div>
  )
}

// -- align, position, shape ---------------------------------------------------------------------------------------------

const ALIGNS: { a: Align; icon: Icon; title: string }[][] = [
  [
    { a: 'left', icon: AlignStartVertical, title: 'Align left' },
    { a: 'hcenter', icon: AlignCenterVertical, title: 'Align centres' },
    { a: 'right', icon: AlignEndVertical, title: 'Align right' },
  ],
  [
    { a: 'top', icon: AlignStartHorizontal, title: 'Align top' },
    { a: 'vcenter', icon: AlignCenterHorizontal, title: 'Align middles' },
    { a: 'bottom', icon: AlignEndHorizontal, title: 'Align bottom' },
  ],
]

/** Align (with each other; one item with the artboard) and distribute, as joined icons at the top of the panel. */
function AlignRow({ vector, sel }: { vector: VectorController; sel: IUI[] }) {
  const with1 = sel.length === 1 ? ' (with the artboard)' : ''
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-2">
      {ALIGNS.map((group, i) => (
        <span key={i} className="btn-group">
          {group.map((x) => (
            <IconButton key={x.a} size="sm" icon={x.icon} label={x.title + with1} onClick={() => vector.align(x.a)} />
          ))}
        </span>
      ))}
      <span className="btn-group">
        <IconButton size="sm" icon={AlignHorizontalDistributeCenter} disabled={sel.length < 3} label="Distribute horizontally: equal gaps (three or more items)" onClick={() => vector.distribute('x')} />
        <IconButton size="sm" icon={AlignVerticalDistributeCenter} disabled={sel.length < 3} label="Distribute vertically: equal gaps (three or more items)" onClick={() => vector.distribute('y')} />
      </span>
    </div>
  )
}

const LOCK_KEY = 'artex.vector.lockRatio'

/** Where the selection is, in the card's own units: X | Y and W | H of its box (several items: the box round them all,
 *  resized from its top left corner) with the ratio lock (remembered), then rotation and the flips. */
function PositionFields({ vector, sel }: { vector: VectorController; sel: IUI[] }) {
  const [lock, setLock] = useState(() => {
    try {
      return localStorage.getItem(LOCK_KEY) === '1'
    } catch {
      return false
    }
  })
  const b = vector.boxOf(sel)
  if (!b) return <p className="text-callout text-fg-faint">Nothing here has a size yet</p>
  const done = () => vector.endEdit()
  const toggle = () => {
    setLock(!lock)
    try {
      localStorage.setItem(LOCK_KEY, lock ? '' : '1')
    } catch {
      /* storage unavailable: not remembered */
    }
  }
  return (
    <>
      <Grid cols3>
        <Box wide>
          <Num label="X" title="Left edge, in the card's units" value={r2(b.x)} min={-L} max={L} onChange={(v) => vector.setBox(sel, { x: v })} onDone={done} />
          <Num label="Y" title="Top edge, in the card's units" value={r2(b.y)} min={-L} max={L} onChange={(v) => vector.setBox(sel, { y: v })} onDone={done} />
        </Box>
        <span />
        <Box wide>
          <Num label="W" title="Width (from the left edge)" value={r2(b.width)} min={0.01} max={L} onChange={(v) => vector.setBox(sel, { w: v }, lock)} onDone={done} />
          <Num label="H" title="Height (from the top edge)" value={r2(b.height)} min={0.01} max={L} onChange={(v) => vector.setBox(sel, { h: v }, lock)} onDone={done} />
        </Box>
        <IconButton size="sm" outline icon={lock ? Link2 : Unlink2} on={lock} label={lock ? 'Ratio locked: W and H change together' : 'Lock the ratio of W and H'} onClick={toggle} />
      </Grid>
      <Grid cols3 gap>
        <Prop
          icon={RotateCw}
          title={sel.length > 1 ? 'Rotation: turns them together about the middle of their box' : 'Rotation, about the rotation origin'}
          unit="°"
          value={vector.rotationOf(sel)}
          min={-360}
          max={360}
          onChange={(v) => vector.setRotation(sel, v)}
          onDone={done}
        />
        <span className="btn-group justify-self-start">
          <IconButton size="sm" icon={FlipHorizontal2} label="Flip horizontally" onClick={() => vector.flip(sel, 'x')} />
          <IconButton size="sm" icon={FlipVertical2} label="Flip vertically" onClick={() => vector.flip(sel, 'y')} />
        </span>
      </Grid>
    </>
  )
}

const SHAPE_TITLES: Record<string, string> = { polygon: 'Polygon', star: 'Star', ellipse: 'Ellipse' }

/** A live shape's own settings: a polygon's sides, a star's points and ratio, an ellipse's arc and hole. */
function ShapeFields({ vector, path }: { vector: VectorController; path: Path }) {
  const shape = shapeOf(path)
  if (!shape) return null
  const set = (patch: Parameters<typeof setShape>[1]) => vector.edit([path], (p) => setShape(p, patch))
  const done = () => vector.endEdit()
  return (
    <Grid>
      {shape.kind === 'polygon' && <Prop label="Sides" value={shape.count ?? 3} min={3} max={60} onChange={(v) => set({ count: Math.round(v) })} onDone={done} />}
      {shape.kind === 'star' && (
        <Box wide>
          <Num label="Points" value={shape.count ?? 5} min={3} max={60} onChange={(v) => set({ count: Math.round(v) })} onDone={done} />
          <Num label="Ratio" unit="%" title="How deep the inner points sit" value={Math.round((shape.ratio ?? 0.38) * 100)} min={1} max={100} onChange={(v) => set({ ratio: v / 100 })} onDone={done} />
        </Box>
      )}
      {shape.kind === 'ellipse' && (
        <>
          <Box wide>
            <Num label="Start" unit="°" title="Where the arc starts" value={shape.start ?? 0} min={-360} max={360} onChange={(v) => set({ start: v })} onDone={done} />
            <Num label="Sweep" unit="°" title="How far round the arc goes" value={shape.sweep ?? 360} min={-360} max={360} onChange={(v) => set({ sweep: v })} onDone={done} />
          </Box>
          <Prop label="Hole" unit="%" title="The hole in the middle (a donut)" value={Math.round((shape.ratio ?? 0) * 100)} min={0} max={99} onChange={(v) => set({ ratio: v / 100 })} onDone={done} />
        </>
      )}
    </Grid>
  )
}

// -- appearance ---------------------------------------------------------------------------------------------------------

const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']
const BLEND_OPTIONS = BLENDS.map((b) => ({ v: b, label: b[0].toUpperCase() + b.slice(1).replace('-', ' ') }))

/** The selection as layers: opacity and the fill's blend mode, corner radius and smoothing (paths with corners), and a
 *  mask's type. */
function AppearanceFields({ vector, sel, targets, set, done }: { vector: VectorController; sel: IUI[]; targets: Path[]; set: SetStyle; done: () => void }) {
  const fills = targets.map((p) => first(p.fill))
  const blendable = fills.length > 0 && fills.every((f) => kindOf(f) !== 'none')
  const paths = sel.filter(isVectorPath)
  const cornered = paths.length > 0 && paths.every((p) => shapeOf(p)?.kind !== 'ellipse' && shapeOf(p)?.kind !== 'line' && sourceOf(p).some((c) => c.nodes.length > 2))
  const masks = sel.filter((u) => maskOf(u))
  const setPaths = (fn: (p: Path) => void) => vector.edit(paths, fn)
  const end = () => vector.endEdit()
  return (
    <>
      <Grid>
        <Prop
          icon={Droplet}
          title="Opacity"
          unit="%"
          value={shared(sel, (u) => Math.round((u.opacity ?? 1) * 100))}
          min={0}
          max={100}
          onChange={(v) => vector.edit(sel as Path[], (p) => (p.opacity = (v >= 100 ? undefined : v / 100) as never))}
          onDone={end}
        />
        {blendable ? (
          <Choice
            title="Blend mode: how the fill blends with what is under it in the card"
            value={shared(fills, (f) => blendOf(f) ?? 'normal')}
            options={BLEND_OPTIONS}
            onChange={(b) => {
              set((p) => (p.fill = withProps(solidObj(first(p.fill)), { blendMode: b === 'normal' ? undefined : b }) as never))
              done()
            }}
          />
        ) : (
          <span />
        )}
      </Grid>
      {cornered && (
        <Grid gap>
          <Box wide>
            <Num icon={SquareRoundCorner} title="Corner radius (every corner)" value={shared(paths, radiusOf)} min={0} onChange={(v) => setPaths((p) => setRadius(p, v))} onDone={end} />
            <Num
              label="Smooth"
              unit="%"
              title="Corner smoothing (as in Figma; 60% is the iOS look)"
              value={shared(paths, (p) => Math.round((Number(p.data?.smooth) || 0) * 100))}
              min={0}
              max={100}
              onChange={(v) => setPaths((p) => setSmoothing(p, v / 100))}
              onDone={end}
            />
          </Box>
        </Grid>
      )}
      {masks.length > 0 && masks.length === sel.length && (
        <Grid gap>
          <Choice wide label="Mask" title="How the mask hides what is above it" value={shared(masks, maskOf)} options={MASK_TYPES} onChange={(t) => vector.mask(t as MaskType)} />
        </Grid>
      )}
    </>
  )
}

// -- fill and stroke ----------------------------------------------------------------------------------------------------

const KIND_LABELS: Record<PaintKind, string> = {
  none: 'None', solid: 'Solid', linear: 'Linear', radial: 'Radial', angular: 'Angular', diamond: 'Diamond', image: 'Image', pattern: 'Pattern',
}
const IMAGE_MODES = opts([['cover', 'Fill'], ['fit', 'Fit'], ['stretch', 'Stretch']])
const PATTERN_LABELS: Record<PatternPreset, string> = { dots: 'Dots', stripes: 'Stripes', grid: 'Grid', checker: 'Checker', image: 'Image' }

/** A paint as an object (a plain colour string becomes a solid paint), so its props can be set. */
function solidObj(v: unknown): unknown {
  return typeof v === 'string' ? { type: 'solid', color: v } : v
}

/** The paint the panel shows: the first one, hidden or not (first() skips hidden ones). */
function rawPaint(v: unknown): unknown {
  return Array.isArray(v) ? v[0] : v
}

const css = (s: Stop) => {
  const c = parseColor(s.color) ?? BLACK
  return `rgba(${c.r},${c.g},${c.b},${c.a}) ${s.offset * 100}%` // ui-allow: the gradient's own (user-chosen) stop colours
}

/** The swatch at the start of a paint's row: its colour (a picker), a gradient's ramp, or a checker for the rest. */
function PaintLead({ v, kind, same, onColor, onDone }: { v: unknown; kind: PaintKind | null; same: boolean; onColor: (c: string) => void; onDone: () => void }) {
  if (same && kind === 'solid') return <ColorPicker value={toHex(colorOf(v) ?? BLACK)} onChange={onColor} onDone={onDone} />
  const stops = same && kind && isGradient(kind) ? [...stopsOf(v)].sort((a, b) => a.offset - b.offset) : null
  return (
    <span className="checker relative grid size-6 shrink-0 place-items-center overflow-hidden rounded-field border border-line-strong text-fg-faint">
      {stops ? <span className="absolute inset-0" style={{ background: `linear-gradient(90deg, ${stops.map(css).join(', ')})` }} /> : kind === 'image' ? <ImageIcon className="size-3.5" /> : null}
    </span>
  )
}

/** Fill or Stroke: + adds one when there is none; else its row (swatch, kind | opacity, eye and remove) with what its
 *  kind has under it (stops and placing, image, pattern). The stroke adds weight and position, and its sliders open
 *  ends, joins, dashes, arrowheads, the width profile and the brush. */
function PaintSection({ attr, targets, set, done }: { attr: 'fill' | 'stroke'; targets: Path[]; set: SetStyle; done: () => void }) {
  const [more, setMore] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const picking = useRef<'image' | 'pattern'>('image')
  const values = targets.map((p) => rawPaint(p[attr]))
  const v = values[0]
  const kinds = values.map(kindOf)
  const kind = new Set(kinds).size === 1 ? kinds[0] : null
  const any = kinds.some((k) => k !== 'none')
  // The details show when every target has the same paint; a change then gives them all the new paint.
  const same = new Set(values.map((x) => JSON.stringify(x ?? null))).size === 1
  const shown = (solidObj(v) as { visible?: boolean } | undefined)?.visible !== false
  const label = attr === 'fill' ? 'Fill' : 'Stroke'
  const put = (paint: unknown, commit = true) => {
    set((p) => (p[attr] = paint as never))
    if (commit) done()
  }
  const setKind = (k: PaintKind) => {
    if (k === 'image') {
      picking.current = 'image'
      file.current?.click()
      return
    }
    set((p) => {
      p[attr] = makePaint(k, rawPaint(p[attr])) as never
      if (attr === 'stroke' && k !== 'none' && !((p.strokeWidth as number) > 0)) p.strokeWidth = 1
    })
    done()
  }
  const add = () => {
    set((p) => {
      p[attr] = (attr === 'fill' ? SHAPE_FILL : LINE_STROKE) as never
      if (attr === 'stroke' && !((p.strokeWidth as number) > 0)) p.strokeWidth = 1
    })
    done()
  }
  const pick = async (f: File | undefined) => {
    if (!f) return
    const img = await loadImageFile(f)
    if (picking.current === 'image') set((p) => (p[attr] = withImage(rawPaint(p[attr]), img) as never))
    else set((p) => (p[attr] = withPattern(rawPaint(p[attr]), { preset: 'image', color: patternOf(rawPaint(p[attr])).color, src: img }) as never))
    done()
  }
  const o = (solidObj(v) ?? {}) as Record<string, unknown>
  const c = colorOf(v) ?? BLACK
  const opacity = !same || !kind || kind === 'none' ? null : kind === 'solid' ? Math.round(c.a * 100) : Math.round(opacityOf(v) * 100)
  const setOpacity = (a: number) => put(kind === 'solid' ? withProps(solidObj(v), { type: 'solid', color: toHex({ ...c, a: a / 100 }) }) : withProps(solidObj(v), { opacity: a >= 100 ? undefined : a / 100 }), false)
  const place = kind === 'linear' || kind === 'radial' || kind === 'angular' ? placeOf(v) : null
  const pat = kind === 'pattern' ? patternOf(v) : null
  const stroked = attr === 'stroke' && any

  const details: ReactNode[] = []
  if (same && kind && isGradient(kind)) details.push(<Stops key="stops" stops={stopsOf(v)} onChange={(s) => put(withStops(v, s), false)} onDone={done} />)
  if (same && kind === 'linear' && place) details.push(<Prop key="angle" label="Angle" unit="°" value={place.angle} min={-360} max={360} onChange={(a) => put(withPlace(v, { angle: a }), false)} onDone={done} />)
  if (same && (kind === 'radial' || kind === 'angular') && place)
    details.push(
      <Box key="place">
        <Num label="X" unit="%" title="Centre, across the shape" value={Math.round(place.cx * 100)} min={-100} max={200} onChange={(x) => put(withPlace(v, { cx: x / 100 }), false)} onDone={done} />
        <Num label="Y" unit="%" title="Centre, down the shape" value={Math.round(place.cy * 100)} min={-100} max={200} onChange={(y) => put(withPlace(v, { cy: y / 100 }), false)} onDone={done} />
        {kind === 'radial' ? (
          <Num label="Size" unit="%" value={Math.round(place.size * 100)} min={1} max={1000} onChange={(s) => put(withPlace(v, { size: s / 100 }), false)} onDone={done} />
        ) : (
          <Num label="Turn" unit="°" title="Where the gradient starts" value={place.rotation} min={-360} max={360} onChange={(r) => put(withPlace(v, { rotation: r }), false)} onDone={done} />
        )}
      </Box>,
    )
  if (same && kind === 'image')
    details.push(
      <div key="image" className="grid grid-cols-2 gap-1">
        <button className="btn-outline btn-sm" title="Pick another image" onClick={() => ((picking.current = 'image'), file.current?.click())}>
          <ImageIcon className="size-3" /> Image…
        </button>
        <Choice title="How the image fills the shape" value={String(o.mode ?? 'cover')} options={IMAGE_MODES} onChange={(m) => put(withProps(solidObj(v), { mode: m }))} />
      </div>,
    )
  if (same && pat)
    details.push(
      <div key="pattern" className="grid grid-cols-2 gap-1">
        <Choice
          title="Pattern"
          value={pat.preset}
          options={PATTERNS.map((p) => ({ v: p, label: PATTERN_LABELS[p] }))}
          onChange={(p) => {
            if (p === 'image' && !pat.src) {
              picking.current = 'pattern'
              file.current?.click()
            } else put(withPattern(v, { ...pat, preset: p as PatternPreset }))
          }}
        />
        <Prop label="Scale" unit="%" value={Math.round(((o.scale as number) ?? 1) * 100)} min={1} max={1000} onChange={(s) => put(withProps(solidObj(v), { scale: s / 100 }), false)} onDone={done} />
        {pat.preset === 'image' ? (
          <button className="btn-outline btn-sm col-span-2" title="Pick the tile image" onClick={() => ((picking.current = 'pattern'), file.current?.click())}>
            <ImageIcon className="size-3" /> Tile…
          </button>
        ) : (
          <ColorBox wide value={pat.color} onChange={(col) => put(withPattern(v, { ...pat, color: col }), false)} onDone={done} />
        )}
      </div>,
    )
  if (stroked)
    details.push(
      <div key="weight" className="grid grid-cols-2 gap-1">
        <Prop label="Weight" title="Stroke width" value={shared(targets, (p) => (p.strokeWidth as number) ?? 1)} min={0} max={500} step={0.5} onChange={(w) => set((p) => (p.strokeWidth = w))} onDone={done} />
        <Choice
          title="Where the stroke sits on the outline"
          value={shared(targets, (p) => String(p.strokeAlign ?? 'center'))}
          options={opts([['inside', 'Inside'], ['center', 'Centre'], ['outside', 'Outside']])}
          onChange={(a) => (set((p) => (p.strokeAlign = a as never)), done())}
        />
      </div>,
    )

  return (
    <Section id={`vector.${label}`} title={label} actions={!any && <PlusMenu label={`Add a ${attr}`} onAdd={add} />}>
      <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} />
      {any && (
        <ItemRow
          lead={<PaintLead v={v} kind={kind} same={same} onColor={(col) => put(withProps(solidObj(v), { type: 'solid', color: col }), false)} onDone={done} />}
          box={
            <Box>
              <select className="select-bare flex-1" title={`Kind of ${attr}`} value={kind ?? ''} onChange={(e) => setKind(e.target.value as PaintKind)}>
                {kind === null && <option value="">Mixed</option>}
                {(attr === 'fill' ? FILL_KINDS : STROKE_KINDS)
                  .filter((k) => k !== 'none')
                  .map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABELS[k]}
                    </option>
                  ))}
              </select>
              <Num fixed title="Opacity" unit="%" value={opacity} disabled={opacity === null} min={0} max={100} onChange={setOpacity} onDone={done} />
            </Box>
          }
          tail={
            <span className="btn-group">
              <IconButton size="sm" icon={shown ? Eye : EyeOff} disabled={!same} label={shown ? `Hide the ${attr}` : `Show the ${attr}`} onClick={() => put(withProps(solidObj(v), { visible: shown ? false : undefined }))} />
              <IconButton size="sm" icon={Minus} label={`Remove the ${attr}`} onClick={() => setKind('none')} />
            </span>
          }
          details={details.length ? details : undefined}
          detailTail={stroked && <IconButton size="sm" outline icon={SlidersHorizontal} on={more} label="More stroke settings: ends, joins, dashes, arrowheads, width profile, brush" onClick={() => setMore(!more)} />}
        />
      )}
      {stroked && more && <StrokeMore targets={targets} set={set} done={done} />}
    </Section>
  )
}

const CAPS = opts([['none', 'None'], ['angle', 'Line arrow'], ['triangle', 'Triangle'], ['triangle-flip', 'Reversed triangle'], ['circle', 'Circle'], ['diamond', 'Diamond'], ['square', 'Square'], ['mark', 'Bar']])

/** The stroke's other settings: ends and joins, dash and gap, arrowheads (open paths), width profile and brush. */
function StrokeMore({ targets, set, done }: { targets: Path[]; set: SetStyle; done: () => void }) {
  const open = targets.every((p) => sourceOf(p).some((c) => !c.closed))
  const dashOf = (p: Path) => p.dashPattern as number[] | undefined
  const dash = shared(targets, (p) => dashOf(p)?.[0] ?? 0)
  const gap = shared(targets, (p) => dashOf(p)?.[1] ?? dashOf(p)?.[0] ?? 0)
  const setDash = (d: number, g: number) => set((p) => (p.dashPattern = (d > 0 ? [d, g > 0 ? g : d] : undefined) as never))
  const choose = (k: 'strokeCap' | 'strokeJoin' | 'startArrow' | 'endArrow') => (v: string) => (set((p) => (p[k] = v as never)), done())
  return (
    <>
      <Grid gap>
        <Box wide>
          <Pick label="Ends" title="The ends of open strokes" value={shared(targets, (p) => String(p.strokeCap ?? 'none'))} options={opts([['none', 'None'], ['round', 'Round'], ['square', 'Square']])} onChange={choose('strokeCap')} />
          <Pick label="Join" title="Where segments meet" value={shared(targets, (p) => String(p.strokeJoin ?? 'miter'))} options={opts([['miter', 'Mitre'], ['round', 'Round'], ['bevel', 'Bevel']])} onChange={choose('strokeJoin')} />
        </Box>
        <Box wide>
          <Num label="Dash" title="Dash length (0: a solid line)" value={dash} min={0} max={500} onChange={(d) => setDash(d, gap ?? d)} onDone={done} />
          <Num label="Gap" title="Gap between dashes" value={gap} min={0} max={500} disabled={!dash} onChange={(g) => setDash(dash ?? 0, g)} onDone={done} />
        </Box>
      </Grid>
      {open && (
        <Grid gap>
          <Box wide>
            <Pick label="Start" title="The arrowhead at the start" value={shared(targets, (p) => String(p.startArrow ?? 'none'))} options={CAPS} onChange={choose('startArrow')} />
            <Pick label="End" title="The arrowhead at the end" value={shared(targets, (p) => String(p.endArrow ?? 'none'))} options={CAPS} onChange={choose('endArrow')} />
          </Box>
        </Grid>
      )}
      <Grid gap>
        <WidthProfileRow targets={targets} set={set} done={done} />
        <BrushChoice targets={targets} set={set} done={done} />
      </Grid>
      <BrushSettings targets={targets} set={set} done={done} />
    </>
  )
}

/** The width profile of the selected strokes: a built-in or saved one, or the path's own points (Custom). Flip runs it
 *  the other way; Save keeps custom points as a profile; × forgets a saved one. */
function WidthProfileRow({ targets, set, done }: { targets: Path[]; set: SetStyle; done: () => void }) {
  const saved = useProfiles((s) => s.saved)
  const [naming, setNaming] = useState<string | null>(null)
  const keys = new Set(targets.map((p) => JSON.stringify(widthsOf(p) ?? [])))
  const ws = keys.size === 1 ? widthsOf(targets[0]) : null
  const profile = keys.size === 1 ? profileOf(ws) : null
  const value = keys.size !== 1 ? null : profile ? (saved.includes(profile) ? `s:${profile.name}` : `b:${profile.name}`) : 'custom'
  const options = [
    ...BUILT_IN_PROFILES.map((p) => ({ v: `b:${p.name}`, label: p.name })),
    ...saved.map((p) => ({ v: `s:${p.name}`, label: `★ ${p.name}` })),
    ...(value === 'custom' ? [{ v: 'custom', label: 'Custom' }] : []),
  ]
  const pick = (v: string) => {
    const p = (v.startsWith('b:') ? BUILT_IN_PROFILES : saved).find((x) => x.name === v.slice(2))
    if (!p) return
    set((t) => setWidths(t, p.points))
    done()
  }
  return (
    <PropRow wide label="Profile" title="Width profile: how the stroke's width runs along the path">
      {naming === null ? (
        <select className="select-box flex-1" value={value ?? ''} onChange={(e) => pick(e.target.value)}>
          {value === null && <option value="">Mixed</option>}
          {options.map((o) => (
            <option key={o.v} value={o.v}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          autoFocus
          className="select-box flex-1 px-2"
          placeholder="Profile name"
          value={naming}
          onChange={(e) => setNaming(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && ws) saveProfile(naming, ws)
            if (e.key === 'Enter' || e.key === 'Escape') setNaming(null)
          }}
          onBlur={() => setNaming(null)}
        />
      )}
      <span className="btn-group">
        <IconButton size="sm" icon={FlipHorizontal2} disabled={!ws} label="Run the width profile the other way along the path" onClick={() => (set((t) => setWidths(t, G.flipWidths(widthsOf(t) ?? []))), done())} />
        {profile && saved.includes(profile) ? (
          <IconButton size="sm" icon={X} label={`Forget the saved profile "${profile.name}" (paths keep their widths)`} onClick={() => deleteProfile(profile.name)} />
        ) : (
          <IconButton size="sm" icon={Plus} disabled={!ws || !!profile} label="Save these width points as a profile (kept in this browser)" onClick={() => setNaming('')} />
        )}
      </span>
    </PropRow>
  )
}

/** The brush of the selected strokes (brushes.ts): none, a built-in one or one made here (★; × forgets it). */
function BrushChoice({ targets, set, done }: { targets: Path[]; set: SetStyle; done: () => void }) {
  const saved = useBrushes((s) => s.saved)
  const brushes = targets.map(brushOf)
  const b0 = brushes[0]
  const same = brushes.every((b) => (b && b0 ? sameBrush(b, b0) : b === b0))
  const found = b0 ? [...builtInBrushes(), ...saved].find((b) => sameBrush(b, b0)) : null
  const value = !same ? null : !b0 ? '' : found ? `${saved.includes(found) ? 's' : 'b'}:${found.name}` : 'own'
  const options = [
    { v: '', label: 'None' },
    ...builtInBrushes().map((b) => ({ v: `b:${b.name}`, label: `${b.name} (${b.kind})` })),
    ...saved.map((b) => ({ v: `s:${b.name}`, label: `★ ${b.name} (${b.kind})` })),
    ...(value === 'own' ? [{ v: 'own', label: b0?.name ?? 'Brush' }] : []),
  ]
  const pick = (v: string) => {
    if (v === 'own') return
    const b = v ? (v.startsWith('b:') ? builtInBrushes() : saved).find((x) => x.name === v.slice(2)) : null
    if (v && !b) return
    set((t) => setBrush(t, b ? { ...b } : null))
    done()
  }
  return (
    <PropRow wide label="Brush" title="Art drawn along the stroke">
      <select className="select-box flex-1" value={value ?? ''} onChange={(e) => pick(e.target.value)}>
        {value === null && <option value="">Mixed</option>}
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.label}
          </option>
        ))}
      </select>
      {found && saved.includes(found) && <IconButton size="sm" outline icon={X} label={`Forget the saved brush "${found.name}" (paths keep it)`} onClick={() => deleteBrush(found.name)} />}
    </PropRow>
  )
}

/** A brush's settings, when the selected strokes have the same brush: stretch: flips; scatter: size and how much it
 *  varies, spacing and scatter, turning, along the path, and a new random seed. */
function BrushSettings({ targets, set, done }: { targets: Path[]; set: SetStyle; done: () => void }) {
  const brushes = targets.map(brushOf)
  const b = brushes[0]
  if (!b || !brushes.every((x) => x && sameBrush(x, b))) return null
  const change = (patch: Partial<Brush>, commit = false) => {
    set((t) => {
      const own = brushOf(t)
      if (own) setBrush(t, { ...own, ...patch })
    })
    if (commit) done()
  }
  const o = { ...SCATTER_DEFAULTS, ...b }
  if (b.kind === 'stretch')
    return (
      <Grid gap>
        <Toggle on={!!b.flipAlong} title="Run the art the other way along the path" onChange={() => change({ flipAlong: !b.flipAlong }, true)}>
          Flip along
        </Toggle>
        <Toggle on={!!b.flipAcross} title="Turn the art over across the path" onChange={() => change({ flipAcross: !b.flipAcross }, true)}>
          Flip across
        </Toggle>
      </Grid>
    )
  return (
    <Grid gap>
      <Box wide>
        <Num label="Size" unit="%" title="Copy size, of the stroke width" value={Math.round(o.size * 100)} min={1} max={2000} onChange={(v) => change({ size: v / 100 })} onDone={done} />
        <Num label="±" unit="%" title="How much the size varies" value={Math.round(o.sizeVary * 100)} min={0} max={100} onChange={(v) => change({ sizeVary: v / 100 })} onDone={done} />
      </Box>
      <Box wide>
        <Num label="Spacing" unit="%" title="Distance between copies, of their size" value={Math.round(o.spacing * 100)} min={5} max={2000} onChange={(v) => change({ spacing: v / 100 })} onDone={done} />
        <Num label="Scatter" unit="%" title="How far copies stray off the path, of the stroke width" value={Math.round(o.scatter * 100)} min={0} max={2000} onChange={(v) => change({ scatter: v / 100 })} onDone={done} />
      </Box>
      <Prop label="Turn ±" unit="°" title="How far each copy turns at random" value={o.rotate} min={0} max={180} onChange={(v) => change({ rotate: v })} onDone={done} />
      <Toggle on={o.along} title="Turn the copies with the path" onChange={() => change({ along: !o.along }, true)}>
        Along path
      </Toggle>
      <button className="btn-outline btn-sm col-span-2" title="Scatter them again (a new random seed)" onClick={() => change({ seed: Math.floor(Math.random() * 1e6) + 1 }, true)}>
        <Shuffle className="size-3" /> Shuffle
      </button>
    </Grid>
  )
}

/** A colour and its hex in one box, the swatch inset. The picker applies while it's open (alpha too) and is one undo
 *  step when it closes. */
function ColorBox({ value, wide, onChange, onDone }: { value: string; wide?: boolean; onChange: (c: string) => void; onDone: () => void }) {
  const c = parseColor(value) ?? BLACK
  const hex = toHex(c).slice(1).toUpperCase()
  return (
    <Box wide={wide} className="items-center gap-2 divide-x-0 pl-0.5">
      <ColorPicker inset value={toHex(c)} onChange={onChange} onDone={onDone} />
      <span className="min-w-0 truncate text-fg-2 tabular-nums">{hex.slice(0, 6)}</span>
      {c.a < 1 && <span className="ml-auto pr-2 text-fg-faint tabular-nums">{Math.round(c.a * 100)}%</span>}
    </Box>
  )
}

/** A gradient's stops: the ramp with + (a stop in the widest gap), then each stop's colour | place, and − to remove it
 *  (two at least). */
function Stops({ stops, onChange, onDone }: { stops: Stop[]; onChange: (s: Stop[]) => void; onDone: () => void }) {
  const sorted = [...stops].sort((a, b) => a.offset - b.offset)
  const add = () => {
    let at = 1
    let wide = -1
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].offset - sorted[i - 1].offset
      if (gap > wide) (wide = gap), (at = i)
    }
    const a = sorted[at - 1] ?? sorted[0]
    const b = sorted[at] ?? a
    const ca = parseColor(a.color) ?? BLACK
    const cb = parseColor(b.color) ?? ca
    const mid = { r: (ca.r + cb.r) / 2, g: (ca.g + cb.g) / 2, b: (ca.b + cb.b) / 2, a: (ca.a + cb.a) / 2 }
    onChange([...stops, { offset: (a.offset + b.offset) / 2, color: toHex(mid) }])
    onDone()
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <span className="checker h-6 flex-1 overflow-hidden rounded-field border border-line">
          <span className="block size-full" style={{ background: `linear-gradient(90deg, ${sorted.map(css).join(', ')})` }} />
        </span>
        <IconButton size="sm" outline icon={Plus} label="Add a stop" onClick={add} />
      </div>
      {stops.map((s, i) => (
        <div key={i} className="flex items-center gap-1">
          <Box className="flex-1">
            <div className="flex min-w-0 flex-1 items-center gap-2 pl-0.5">
              <ColorPicker inset value={s.color} onChange={(col) => onChange(stops.map((x, j) => (j === i ? { ...x, color: col } : x)))} onDone={onDone} />
              <span className="truncate text-fg-2 tabular-nums">{toHex(parseColor(s.color) ?? BLACK).slice(1, 7).toUpperCase()}</span>
            </div>
            <Num fixed label="at" unit="%" title="Where the stop is" value={Math.round(s.offset * 100)} min={0} max={100} onChange={(o) => onChange(stops.map((x, j) => (j === i ? { ...x, offset: o / 100 } : x)))} onDone={onDone} />
          </Box>
          <IconButton size="sm" outline icon={Minus} disabled={stops.length <= 2} label="Remove this stop" onClick={() => (onChange(stops.filter((_, j) => j !== i)), onDone())} />
        </div>
      ))}
    </div>
  )
}

// -- effects ------------------------------------------------------------------------------------------------------------

const NOISE_MODES = opts([['mono', 'Mono'], ['duo', 'Duo'], ['multi', 'Multi']])

/** The selection's effects, one row each; + adds one. The list shows when every target has the same effects (a change
 *  then goes to them all). */
function EffectsSection({ targets, set, done }: { targets: Path[]; set: SetStyle; done: () => void }) {
  const lists = targets.map(effectsOf)
  const same = new Set(lists.map((l) => JSON.stringify(l.map((e) => [e.key, e.v])))).size === 1
  const effects = same ? lists[0] : []
  const once = (t: EffectType) => t !== 'drop' && t !== 'inner'
  const addable = EFFECT_TYPES.filter((t) => !(once(t) && same && effects.some((e) => e.type === t)))
  return (
    <Section
      id="vector.Effects"
      title="Effects"
      actions={<PlusMenu label="Add an effect: shadows, blurs, noise, texture" items={addable.map((t) => ({ v: t, label: EFFECT_LABELS[t] }))} onAdd={(t) => (set((p) => addEffect(p, t as EffectType)), done())} />}
    >
      {!same && <p className="text-callout text-fg-faint">Mixed: the selected items have different effects. Adding one gives it to them all.</p>}
      {effects.length > 0 && (
        <div className="flex flex-col gap-2">
          {effects.map((e) => (
            <EffectItem key={`${e.key}${e.i}`} e={e} change={(patch, commit = false) => (set((p) => setEffect(p, e, patch)), commit && done())} remove={() => (set((p) => removeEffect(p, e)), done())} done={done} />
          ))}
        </div>
      )}
    </Section>
  )
}

/** One effect: fold, name and its main value, eye and remove on one row; open, its settings right under it. */
function EffectItem({ e, change, remove, done }: { e: EffectRef; change: (patch: Record<string, unknown>, commit?: boolean) => void; remove: () => void; done: () => void }) {
  const [open, setOpen] = useState(false)
  const v = e.v
  const shown = v.visible !== false
  const num = (k: string, def: number) => (v[k] as number | undefined) ?? def
  const n = (label: string, k: string, def: number, o: { min?: number; max?: number; step?: number; unit?: string; pct?: boolean; title?: string } = {}) => (
    <Num
      label={label}
      title={o.title}
      unit={o.unit ?? (o.pct ? '%' : undefined)}
      value={o.pct ? Math.round(num(k, def) * 100) : num(k, def)}
      min={o.min}
      max={o.max}
      step={o.step}
      onChange={(x) => change({ [k]: o.pct ? x / 100 : x })}
      onDone={done}
    />
  )
  const color = String(v.color ?? EFFECT_COLOR)
  const c = parseColor(color) ?? BLACK
  const shadow = e.type === 'drop' || e.type === 'inner'
  // The row's value: a shadow's opacity, a blur's amount, noise's density, a texture's grain size.
  const main = shadow ? (
    <Num fixed title="Shadow opacity" unit="%" value={Math.round(c.a * 100)} min={0} max={100} onChange={(a) => change({ color: toHex({ ...c, a: a / 100 }) })} onDone={done} />
  ) : e.type === 'noise' ? (
    <Num fixed title="Density" unit="%" value={Math.round(num('density', 0.5) * 100)} min={0} max={100} onChange={(x) => change({ density: x / 100 })} onDone={done} />
  ) : e.type === 'texture' ? (
    <Num fixed title="Grain size" value={num('size', 2)} min={0.1} max={100} step={0.5} onChange={(x) => change({ size: x })} onDone={done} />
  ) : (
    <Num fixed title="Blur" value={num('blur', 0)} min={0} max={500} onChange={(x) => change({ blur: x })} onDone={done} />
  )
  const toggle = (label: string, k: string, def: boolean, text: string, title: string) => (
    <PropRow wide label={label} title={title}>
      <Toggle on={(v[k] as boolean | undefined) ?? def} className="flex-1" onChange={(on) => change({ [k]: on }, true)}>
        {text}
      </Toggle>
    </PropRow>
  )
  const details: ReactNode =
    shadow ? (
      <>
        <Grid>
          <Box wide>
            {n('X', 'x', 0, { min: -500, max: 500 })}
            {n('Y', 'y', 0, { min: -500, max: 500 })}
          </Box>
          <Box wide>
            {n('Blur', 'blur', 0, { min: 0, max: 500 })}
            {n('Spread', 'spread', 0, { min: -500, max: 500 })}
          </Box>
        </Grid>
        <Grid gap>
          <PropRow wide label="Colour">
            <ColorBox value={color} onChange={(col) => change({ color: col })} onDone={done} />
          </PropRow>
          <Choice wide label="Blend" value={String(v.blendMode ?? 'normal')} options={BLEND_OPTIONS} onChange={(b) => change({ blendMode: b === 'normal' ? undefined : b }, true)} />
          {e.type === 'drop' && toggle('Cut out', 'box', false, 'Hide behind shape', 'Hide the shadow behind the shape (it shows only outside it)')}
        </Grid>
      </>
    ) : e.type === 'progressiveBlur' ? (
      <Grid>
        <Prop label="Angle" unit="°" title="The direction the blur grows in" value={num('angle', 90)} min={-360} max={360} onChange={(x) => change({ angle: x })} onDone={done} />
        <span />
        <Box wide>
          {n('Start', 'start', 0, { min: -100, max: 200, pct: true, title: 'Where the blur starts, across the shape' })}
          {n('End', 'end', 1, { min: -100, max: 200, pct: true, title: 'Where it is full' })}
        </Box>
      </Grid>
    ) : e.type === 'noise' ? (
      <Grid>
        <Choice wide label="Mode" value={String(v.mode ?? 'mono')} options={NOISE_MODES} onChange={(m) => change({ mode: m }, true)} />
        <Prop label="Size" title="Grain size" value={num('size', 2)} min={0.1} max={100} step={0.5} onChange={(x) => change({ size: x })} onDone={done} />
        <span />
        <PropRow wide label="Colour">
          <ColorBox value={color} onChange={(col) => change({ color: col })} onDone={done} />
        </PropRow>
        {v.mode === 'duo' && (
          <PropRow wide label="Colour 2">
            <ColorBox value={String(v.color2 ?? EFFECT_COLOR2)} onChange={(col) => change({ color2: col })} onDone={done} />
          </PropRow>
        )}
      </Grid>
    ) : e.type === 'texture' ? (
      <Grid>
        <Prop label="Radius" title="How far the grains move" value={num('radius', 2)} min={0} max={100} step={0.5} onChange={(x) => change({ radius: x })} onDone={done} />
        <span />
        {toggle('Clip', 'clip', true, 'Keep inside shape', 'Keep the texture inside the shape')}
      </Grid>
    ) : null
  return (
    <div className="flex flex-col">
      <div className="flex h-6 items-center gap-1">
        <button
          className={clsx('grid size-4 shrink-0 place-items-center rounded-inner text-fg-faint hover:text-fg', !details && 'invisible')}
          aria-label={open ? 'Fold its settings' : 'Show its settings'}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <button className={clsx('min-w-0 truncate text-left text-callout', shown ? 'text-fg-2' : 'text-fg-faint')} onClick={() => details && setOpen(!open)}>
          {EFFECT_LABELS[e.type]}
        </button>
        <Box className="ml-2 w-16">{main}</Box>
        <span className="btn-group ml-auto">
          <IconButton size="sm" icon={shown ? Eye : EyeOff} label={shown ? 'Hide this effect' : 'Show this effect'} onClick={() => change({ visible: shown ? false : undefined }, true)} />
          <IconButton size="sm" icon={Minus} label="Remove this effect" onClick={remove} />
        </span>
      </div>
      {open && details && <div className="mt-1 ml-2 border-l border-line pl-3">{details}</div>}
    </div>
  )
}

// -- repeats and text on a path -----------------------------------------------------------------------------------------

const REPEAT_TITLES: Record<RepeatSpec['kind'], string> = { linear: 'Linear repeat', radial: 'Radial repeat', path: 'Repeat along path' }

/** A selected repeat's settings: count, then gap and direction (linear), radius and sweep (radial), or fit, gap,
 *  offset and shift (along a path), and turning. */
function RepeatFields({ vector, g }: { vector: VectorController; g: Group }) {
  const s = repeatSpecOf(g)
  const set = (patch: Partial<RepeatSpec>, commit = false) => {
    vector.edit([g as never], (u) => setRepeatSpec(u as never, patch))
    if (commit) vector.endEdit()
  }
  const done = () => vector.endEdit()
  const turn = (title: string) => (
    <Toggle on={s.rotate} title={title} onChange={(on) => set({ rotate: on }, true)}>
      Turn copies
    </Toggle>
  )
  return (
    <Grid>
      {s.kind !== 'path' && <Choice wide label="Kind" value={s.kind} options={opts([['linear', 'Linear'], ['radial', 'Radial']])} onChange={(k) => set({ kind: k as RepeatSpec['kind'] }, true)} />}
      <Prop label="Count" title={s.kind === 'path' ? 'How many copies along the path' : 'How many in all'} value={s.count} min={1} max={500} onChange={(v) => set({ count: Math.round(v) })} onDone={done} />
      {s.kind === 'path' ? (
        <>
          <Toggle on={s.fit} title="Spread the copies evenly from end to end (round a closed path); off: the item's width plus the gap apart" onChange={(on) => set({ fit: on }, true)}>
            Fit to path
          </Toggle>
          <Box wide>
            {!s.fit && <Num label="Gap" title="Space between neighbours along the path" value={s.gap} min={-L} max={L} onChange={(v) => set({ gap: v })} onDone={done} />}
            <Num label="Offset" unit="%" title="Where the first copy stands along the path" value={Math.round(s.offset * 1000) / 10} min={0} max={100} onChange={(v) => set({ offset: v / 100 })} onDone={done} />
            <Num label="Shift" title="How far the copies stand off the path (to its left)" value={s.shift} min={-L} max={L} onChange={(v) => set({ shift: v })} onDone={done} />
          </Box>
          {turn('Turn each copy with the path')}
        </>
      ) : s.kind === 'linear' ? (
        <>
          <span />
          <Box wide>
            <Num label="Gap" title="Space between neighbours" value={s.gap} min={-L} max={L} onChange={(v) => set({ gap: v })} onDone={done} />
            <Num label="Angle" unit="°" title="The direction the copies go (0: right, 90: down)" value={s.angle} min={-360} max={360} onChange={(v) => set({ angle: v })} onDone={done} />
          </Box>
        </>
      ) : (
        <>
          {turn('Turn each copy as it goes round')}
          <Box wide>
            <Num label="Radius" title="How far below the item the centre is" value={s.radius} min={-L} max={L} onChange={(v) => set({ radius: v })} onDone={done} />
            <Num label="Sweep" unit="°" title="How far round the copies go (360: evenly all the way)" value={s.sweep} min={-360} max={360} onChange={(v) => set({ sweep: v })} onDone={done} />
          </Box>
        </>
      )}
    </Grid>
  )
}

const ALIGN_ALONG = opts([['start', 'Start'], ['center', 'Centre'], ['end', 'End']])
const SIDES = opts([['left', 'Above'], ['right', 'Below']])

/** A selected text on a path: the text, font, size and spacing, bold and italic, offset and baseline shift, its
 *  alignment and side, and its colour. */
function TextFields({ vector, g }: { vector: VectorController; g: Group }) {
  const s = textSpecOf(g)
  const set = (patch: Partial<TextPathSpec>, commit = false) => {
    vector.edit([g as never], (u) => setTextSpec(u as never, patch))
    if (commit) vector.endEdit()
  }
  const done = () => vector.endEdit()
  return (
    <>
      <Grid>
        <TextInput value={s.text} onChange={(t) => set({ text: t })} onDone={done} />
        <Choice wide title="Font" value={s.font} options={FONTS.map((f) => ({ v: f, label: f.split(',')[0] }))} onChange={(f) => set({ font: f }, true)} />
        <Box wide>
          <Num label="Size" value={s.size} min={1} max={1000} onChange={(v) => set({ size: v })} onDone={done} />
          <Num label="Spacing" title="Extra space between letters" value={s.spacing} min={-100} max={500} step={0.5} onChange={(v) => set({ spacing: v })} onDone={done} />
        </Box>
        <span className="btn-group justify-self-start">
          <IconButton size="sm" icon={Bold} on={s.weight === 'bold'} label="Bold" onClick={() => set({ weight: s.weight === 'bold' ? 'normal' : 'bold' }, true)} />
          <IconButton size="sm" icon={Italic} on={s.italic} label="Italic" onClick={() => set({ italic: !s.italic }, true)} />
        </span>
      </Grid>
      <Grid gap>
        <Box wide>
          <Num label="Offset" unit="%" title="Where the text is anchored along the path" value={Math.round(s.offset * 1000) / 10} min={-100} max={200} onChange={(v) => set({ offset: v / 100 })} onDone={done} />
          <Num label="Shift" title="How far the baseline sits off the path" value={s.shift} min={-1000} max={1000} onChange={(v) => set({ shift: v })} onDone={done} />
        </Box>
        <Choice label="Align" value={s.align} options={ALIGN_ALONG} onChange={(a) => set({ align: a as TextPathSpec['align'] }, true)} />
        <Choice label="Side" value={s.side} options={SIDES} onChange={(a) => set({ side: a as TextPathSpec['side'] }, true)} />
        <PropRow wide label="Colour">
          <ColorBox value={s.color} onChange={(c) => set({ color: c })} onDone={done} />
        </PropRow>
      </Grid>
    </>
  )
}

/** A text box that applies while typing and reports when it is done (blur or Enter), so the edit is one undo step. */
function TextInput({ value, onChange, onDone }: { value: string; onChange: (v: string) => void; onDone: () => void }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <input
      className="select-box col-span-2 px-2"
      title="The text"
      value={text ?? value}
      onChange={(e) => (setText(e.target.value), onChange(e.target.value))}
      onBlur={() => (setText(null), onDone())}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        e.stopPropagation()
      }}
    />
  )
}

// -- actions ------------------------------------------------------------------------------------------------------------

const OPS: { op: BoolOp; icon: Icon; label: string; key: string }[] = [
  { op: 'unite', icon: SquaresUnite, label: 'Union', key: 'U' },
  { op: 'subtract', icon: SquaresSubtract, label: 'Subtract', key: 'S' },
  { op: 'intersect', icon: SquaresIntersect, label: 'Intersect', key: 'I' },
  { op: 'exclude', icon: SquaresExclude, label: 'Exclude', key: 'X' },
]

/** An action: a row of the Actions strip, with its icon and keys. */
function Act({ icon: I, label, keys, title, onClick }: { icon: Icon; label: string; keys?: string; title?: string; onClick: () => void }) {
  return (
    <button className="btn-ghost btn-sm w-full justify-start" title={title ?? label} onClick={onClick}>
      <I className="size-3.5" /> {label}
      {keys && <span className="ml-auto text-fg-faint">{keys}</span>}
    </button>
  )
}

/** What can be done to the selection: booleans and Flatten (two or more items, or a boolean group), then one strip of
 *  the rest that applies: group, ungroup, mask, outline stroke, text on a path, the repeats, text to outlines, detach,
 *  Make brush. */
function Actions({ vector, sel }: { vector: VectorController; sel: IUI[] }) {
  const paths = sel.filter(isVectorPath)
  const one = sel.length === 1 ? sel[0] : null
  const group = one && isBoolGroup(one) ? one : null
  const repeat = one && isRepeat(one) ? one : null
  const text = one && isTextPath(one) ? one : null
  const inGroup = one && isPlainGroup(one.parent)
  const masks = sel.filter((u) => maskOf(u))
  const flattenable = sel.length > 1 || group || repeat || paths.some(hasCorners)
  const rows: ReactNode[] = []
  const act = (key: string, a: Parameters<typeof Act>[0]) => rows.push(<Act key={key} {...a} />)
  act('group', { icon: GroupIcon, label: 'Group', keys: 'Ctrl+G', onClick: () => vector.group() })
  if (sel.some(isPlainGroup) || group || repeat)
    act('ungroup', { icon: Ungroup, label: 'Ungroup', keys: 'Ctrl+Shift+G', title: repeat ? 'Ungroup: the item and its copies as separate items' : group ? 'Ungroup: the operands as they were' : 'Ungroup', onClick: () => vector.ungroup() })
  if ((sel.length > 1 || inGroup) && !masks.length)
    act('mask', { icon: SquareDashed, label: 'Use as mask', keys: 'Ctrl+Alt+M', title: one ? 'Use as mask: hides what is above it in its group' : 'Use as mask: the bottom one masks the others, in a new group', onClick: () => vector.mask() })
  if (masks.length > 0 && masks.length === sel.length && inGroup) act('unmask', { icon: SquareDashed, label: 'Stop masking', onClick: () => vector.mask() })
  if (sel.some(canOutline)) act('outline', { icon: Spline, label: 'Outline stroke', keys: 'Ctrl+Alt+O', title: 'Outline stroke: the stroke becomes a filled path', onClick: () => vector.outlineStroke() })
  if (one && isVectorPath(one) && !isTextPath(one.parent)) act('text', { icon: Type, label: 'Text on path', title: 'Text on a path: text that follows this path', onClick: () => vector.textOnPath() })
  if (repeatGuideIn(sel) && !sel.some((u) => isTextPath(u) || isTextPath(u.parent)))
    act('along', { icon: Waypoints, label: 'Repeat along path', title: 'Copies of the other item along this path (the plain path of the two; with two paths, the one without a fill, or else the bigger one)', onClick: () => vector.repeat('path') })
  if (one && !text && !repeat && !isTextPath(one.parent)) {
    act('linear', { icon: Repeat, label: 'Repeat in a row', title: 'Linear repeat: copies of it in a row', onClick: () => vector.repeat('linear') })
    act('radial', { icon: RotateCw, label: 'Repeat round a circle', title: 'Radial repeat: copies of it round a centre', onClick: () => vector.repeat('radial') })
  }
  if (text) {
    act('outlines', { icon: Spline, label: 'Text to outlines', keys: 'Ctrl+Shift+O', title: "Text to outlines: one filled path of the letters' shapes", onClick: () => void vector.textToOutlines() })
    act('detach', { icon: Ungroup, label: 'Detach text', title: 'Detach: the path on its own again, without the text', onClick: () => vector.ungroup() })
  }
  return (
    <>
      {(sel.length > 1 || group) && (
        <div className="mb-2 flex items-center gap-2">
          <span className="btn-group">
            {OPS.map((o) => (
              <IconButton key={o.op} size="sm" icon={o.icon} on={!!group && group.data?.bool === o.op} label={`${o.label} (Ctrl+Alt+${o.key})`} onClick={() => vector.boolean(o.op)} />
            ))}
          </span>
          {flattenable && (
            <button className="btn-outline btn-sm" title={repeat ? 'Flatten: one plain path of the item and its copies (Ctrl+E)' : 'Flatten: one plain path (Ctrl+E)'} onClick={() => vector.flatten()}>
              <Layers className="size-3" /> Flatten
            </button>
          )}
        </div>
      )}
      <div className="btn-group w-full flex-col divide-x-0 divide-y">
        {rows}
        <MakeBrush vector={vector} />
      </div>
      {sel.length === 1 && flattenable && !group && (
        <button className="btn-outline btn-sm mt-2" title={repeat ? 'Flatten: one plain path of the item and its copies (Ctrl+E)' : 'Flatten: one plain path (Ctrl+E)'} onClick={() => vector.flatten()}>
          <Layers className="size-3" /> Flatten
        </button>
      )}
    </>
  )
}

/** Make brush…: the selection's outline as a stretch or scatter brush, kept in this browser (it then shows in the
 *  stroke's Brush list). Its form opens under the row. */
function MakeBrush({ vector }: { vector: VectorController }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Brush['kind']>('stretch')
  const [note, setNote] = useState('')
  const root = usePopover<HTMLDivElement>(!!at, () => setAt(null))
  const make = () => {
    const b = vector.makeBrush(name || 'My brush', kind)
    if (!b) return setNote('The selection has no area to make a brush of')
    setAt(null)
    setName('')
    setNote('')
  }
  return (
    <div ref={root}>
      <button
        className="btn-ghost btn-sm w-full justify-start"
        title="Make brush: the selection's shape as a brush (kept in this browser)"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: r.left, y: r.bottom + 4 })
        }}
      >
        <Paintbrush className="size-3.5" /> Make brush…
      </button>
      {at && (
        <div className="popover fixed z-(--z-popover) flex w-60 flex-col gap-2" style={{ left: at.x, top: at.y }}>
          <input
            autoFocus
            className="field h-7 text-callout"
            placeholder="Brush name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') make()
              if (e.key === 'Escape') setAt(null)
            }}
          />
          <div className="flex items-center gap-2">
            <select className="select-box flex-1" value={kind} onChange={(e) => setKind(e.target.value as Brush['kind'])}>
              <option value="stretch">Stretch</option>
              <option value="scatter">Scatter</option>
            </select>
            <button className="btn-primary btn-sm" onClick={make}>
              Make
            </button>
          </div>
          {note && <span className="text-callout text-danger">{note}</span>}
        </div>
      )}
    </div>
  )
}

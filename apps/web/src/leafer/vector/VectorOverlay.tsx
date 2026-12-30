/** What the vector tools draw over the board (vector/session.ts, pathEditor.ts): the edited path's outline, points and
 *  handles, the box round selected points, the marquee or lasso, the pen's next segment, and the area the paint bucket
 *  would fill or empty. The open card's tools go in
 *  the context bar in the edit modes' layout (components/EditMode.tsx: the card menu with Import SVG… and Export…, the
 *  Selection menu, the tool on and its options: the next shape's Fill / Stroke / width (VectorStyleBar), or the point
 *  tools while editing points; snapping and Done). Its Design panel (DesignPanel.tsx) goes in the Inspector and its
 *  layers in the left sidebar's Layers tab; both float over the canvas while their sidebar is hidden (LeaferCanvas
 *  OpenOverlay). The region tools show the area under the pointer, the areas a drag has
 *  picked, the cut line and the eraser's stroke; over the board, the snapping guides and a selected item's rotation
 *  origin (drag it; double-click puts it back in the centre) and a selected live shape's handles (shapeHandles.ts). The
 *  width tool shows the width points of the stroke under the pointer (widths.ts). */
import { useEffect, useReducer, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { RenderEvent, type App, type Group, type IPointData, type IUI, type Path } from 'leafer-editor'
import clsx from 'clsx'
import { Grid3x3, Magnet, Ruler } from 'lucide-react'
import { Combine, Lasso, MousePointer2, PaintBucket, PenTool, Scissors, Spline, SquareDashed, Trash2, X, Group as GroupIcon } from 'lucide-react'
import { useTools, type Tool } from '../tools'
import type { VectorController } from './session'
import { useVector } from './state'
import { useRegions } from './regionTools'
import { key, useEdit } from './pathEditor'
import * as G from './geometry'
import type { Mirror } from './geometry'
import { isBoolGroup } from './booleans'
import { isVectorItem, isVectorPath } from './doc'
import { setSnap, useSnap } from './snapping'
import { MASK_TYPES, isGroupItem, isPlainGroup, labelOf, layerChildren, layerNames, maskOf } from './structure'
import { LINE_STROKE, SHAPE_FILL, familyOf, setNextStyle, useNextStyle, type VectorStyle } from './nextStyle'
import { pathString, setShape, shapeOf, type Shape } from './shapes'
import { HANDLE_TITLES, dragTo, handlesOf as shapeHandles, readout, type ShapeHandle } from './shapeHandles'
import { guideOf as repeatGuide, isRepeat } from './repeat'
import { guideOf, isTextPath } from './textPath'
import { PNG_SCALES, type ExportKind } from './exporter'
import { contoursOf, handlesOf, useWidthTool, widthsOf } from './widths'
import { areaAt } from './areas'
import { BarLabel, BarMenu, CardMenu, EditBar, EditLayers, LayerRow, StripButton, dropAt, type DropAt, type ExportSpec, type MenuItem } from '../../components/EditMode'
import { Box, Num } from '../../components/PropGrid'
import { CARD_TOOLS } from './cardTools'
import { ColorPicker, IconButton } from '../../components/ui'
import { CANVAS, SEL } from '../../lib/palette'
import { BarSep } from '../../studio/contextBar'
import { useStudio } from '../../studio/store'
import { Design, styleTargets } from './DesignPanel'

const BLUE = SEL

export function VectorOverlay({ app, vector }: { app: App; vector: VectorController }) {
  const open = useVector((s) => s.open)
  const saving = useVector((s) => s.saving)
  const dock = useVector((s) => s.dock)
  const layers = useVector((s) => s.layers)
  const edit = useEdit()
  const [, redraw] = useReducer((n: number) => n + 1, 0)

  // Follow the camera; and pick up undo/redo of the edited path.
  useEffect(() => {
    if (!edit.open && !open) return
    const id = app.tree.on_(RenderEvent.END, () => flushSync(() => {
      if (!vector.editor.resync()) redraw()
    }))
    return () => app.tree.off_(id)
  }, [app, vector, edit.open, open])

  if (!open && !edit.open && !saving) return null
  return (
    <>
      {open && <Operands vector={vector} />}
      {open && !edit.open && <Regions vector={vector} />}
      {open && !edit.open && <WidthPoints />}
      {open && <Guides vector={vector} />}
      {open && !edit.open && <RotationOrigin app={app} vector={vector} />}
      {open && !edit.open && <ShapeHandles vector={vector} />}
      {open &&
        layers &&
        createPortal(
          edit.open ? (
            <EditLayers>
              <p className="px-3 py-1 text-callout text-fg-faint">Editing points: Esc goes back to the layers.</p>
            </EditLayers>
          ) : (
            <LayersPanel vector={vector} />
          ),
          layers,
        )}
      {edit.open && vector.editor.target && <Points vector={vector} />}
      {open && dock && createPortal(<Docked vector={vector} pointsOpen={edit.open} />, dock)}
    </>
  )
}

/** Outlines of the operands of opened boolean groups (they are drawn invisibly, see booleans.ts). */
function Operands({ vector }: { vector: VectorController }) {
  const outlines: string[] = []
  const walk = (u: IUI) => {
    if (!isBoolGroup(u)) return
    if (!u.hitChildren) return
    for (const c of u.children) {
      if (isVectorPath(c) && c !== vector.editor.target) outlines.push(worldPath(c))
      walk(c)
    }
  }
  vector.doc?.children.forEach(walk)
  // The path a selected or opened text follows (it draws nothing itself).
  const texts = (u: IUI) => {
    if (isTextPath(u) && (u.hitChildren || vector.selection.includes(u))) {
      const g = guideOf(u)
      if (g && g !== vector.editor.target) outlines.push(worldPath(g))
    }
    if (isRepeat(u) && (u.hitChildren || vector.selection.includes(u))) {
      const g = repeatGuide(u)
      if (g && g !== vector.editor.target) outlines.push(worldPath(g))
    }
    if (u.tag === 'Group' && u.data?.vector && !u.data?.repCopies) u.children?.forEach(texts)
  }
  vector.doc?.children.forEach(texts)
  if (!outlines.length) return null
  return (
    <svg className="pointer-events-none absolute inset-0 z-[289] size-full overflow-visible">
      {outlines.map((d, i) => (
        <path key={i} d={d} fill="none" stroke={BLUE} strokeWidth={1} strokeDasharray="4 3" />
      ))}
    </svg>
  )
}

const RED = CANVAS.danger

/** The region tools' feedback, drawn from doc coordinates. */
function Regions({ vector }: { vector: VectorController }) {
  const r = useRegions()
  const tool = useTools((s) => s.tool)
  const doc = vector.doc
  if (!doc) return null
  const m = doc.worldTransform
  const W = (d: string) => G.transformPath(d, m)
  const P = (p: G.Pt) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f })
  const colour = r.remove ? RED : BLUE
  const fill = r.remove ? CANVAS.dangerSoft : CANVAS.selSoft
  const line = r.line?.map(P)
  const trail = r.trail?.map(P)
  return (
    <svg className="pointer-events-none absolute inset-0 z-[289] size-full overflow-visible">
      {r.marked.map((d, i) => (
        <path key={i} d={W(d)} fill={fill} stroke={colour} strokeWidth={1} />
      ))}
      {r.hover && tool === 'builder' && <path d={W(r.hover)} fill={fill} stroke={colour} strokeWidth={1} strokeDasharray="4 3" />}
      {line && <line x1={line[0].x} y1={line[0].y} x2={line[1].x} y2={line[1].y} stroke={RED} strokeWidth={1.5} strokeDasharray="6 4" />}
      {trail && (
        <polyline points={trail.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={CANVAS.trail} strokeWidth={r.eraser} strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  )
}

/** The width tool: the width points of the stroke under the pointer (or being changed), each a diamond on the path
 *  with a handle at each edge of the stroke, and where a press would add one. */
function WidthPoints() {
  const tool = useTools((s) => s.tool)
  const { path, active, ghost } = useWidthTool()
  if (tool !== 'width' || !path?.parent) return null
  const W = (q: IPointData) => path.getWorldPoint(q)
  const ws = widthsOf(path) ?? []
  const marks: { mid: IPointData; a: IPointData; b: IPointData; on: boolean; k: string }[] = []
  for (let c = 0; c < contoursOf(path); c++)
    ws.forEach((w, i) => {
      const h = handlesOf(path, c, w)
      if (h) marks.push({ mid: W(h.mid), a: W(h.a), b: W(h.b), on: i === active, k: `${c}.${i}` })
    })
  const g = ghost && handlesOf(path, ghost.contour, { t: ghost.t, w: 1 })
  const gm = g && W(g.mid)
  const diamond = (p: IPointData, r: number) => `${p.x},${p.y - r} ${p.x + r},${p.y} ${p.x},${p.y + r} ${p.x - r},${p.y}`
  return (
    <svg className="pointer-events-none absolute inset-0 z-[289] size-full overflow-visible">
      <path d={worldPath(path)} fill="none" stroke={BLUE} strokeWidth={1} strokeDasharray="4 3" />
      {marks.map((m) => (
        <g key={m.k}>
          <line x1={m.a.x} y1={m.a.y} x2={m.b.x} y2={m.b.y} stroke={BLUE} strokeWidth={1} />
          <circle cx={m.a.x} cy={m.a.y} r={3.5} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1.25} />
          <circle cx={m.b.x} cy={m.b.y} r={3.5} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1.25} />
          <polygon points={diamond(m.mid, 5)} fill={m.on ? BLUE : CANVAS.handle} stroke={BLUE} strokeWidth={1.5} />
        </g>
      ))}
      {gm && <polygon points={diamond(gm, 4.5)} fill="none" stroke={BLUE} strokeWidth={1.25} strokeDasharray="2 2" />}
    </svg>
  )
}

/** A path's outline in screen coordinates. */
function worldPath(p: Path) {
  const W = (q: IPointData) => p.getWorldPoint(q)
  const out: string[] = []
  for (const c of G.parse(pathString(p))) {
    const ns = c.nodes
    if (!ns.length) continue
    const s = W(ns[0])
    out.push(`M${s.x} ${s.y}`)
    const seg = (a: G.VNode, b: G.VNode) => {
      const c1 = W({ x: a.x + a.ox, y: a.y + a.oy })
      const c2 = W({ x: b.x + b.ix, y: b.y + b.iy })
      const e = W(b)
      out.push(`C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${e.x} ${e.y}`)
    }
    for (let i = 1; i < ns.length; i++) seg(ns[i - 1], ns[i])
    if (c.closed && ns.length > 1) seg(ns[ns.length - 1], ns[0])
    if (c.closed) out.push('Z')
  }
  return out.join(' ')
}

function Points({ vector }: { vector: VectorController }) {
  const ed = vector.editor
  const W = (p: IPointData) => ed.world(p)
  const outline: string[] = []
  const handles: { a: IPointData; b: IPointData; k: string }[] = []
  const nodes: { p: IPointData; k: string; on: boolean }[] = []
  // The outline as drawn (rounded corners); the points are the sharp ones.
  G.roundCorners(ed.cs, ed.smoothing).forEach((c) => {
    const ns = c.nodes
    if (!ns.length) return
    const s = W(ns[0])
    const parts = [`M${s.x} ${s.y}`]
    const seg = (a: (typeof ns)[0], b: (typeof ns)[0]) => {
      const c1 = W({ x: a.x + a.ox, y: a.y + a.oy })
      const c2 = W({ x: b.x + b.ix, y: b.y + b.iy })
      const e = W(b)
      parts.push(`C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${e.x} ${e.y}`)
    }
    for (let i = 1; i < ns.length; i++) seg(ns[i - 1], ns[i])
    if (c.closed && ns.length > 1) seg(ns[ns.length - 1], ns[0])
    outline.push(parts.join(' '))
  })
  // Selected segments, drawn heavier over the outline.
  const segs: string[] = []
  for (const k of ed.segs) {
    const [ci, i] = k.split(':').map(Number)
    const ns = ed.cs[ci]?.nodes
    const a = ns?.[i]
    const b = ns?.[(i + 1) % ns.length]
    if (!a || !b) continue
    const s = W(a)
    const c1 = W({ x: a.x + a.ox, y: a.y + a.oy })
    const c2 = W({ x: b.x + b.ix, y: b.y + b.iy })
    const e = W(b)
    segs.push(`M${s.x} ${s.y} C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${e.x} ${e.y}`)
  }
  ed.cs.forEach((c, ci) => {
    c.nodes.forEach((n, i) => {
      const k = key(ci, i)
      const p = W(n)
      if (ed.handlesShown(ci, i)) {
        if (n.ix || n.iy) handles.push({ a: p, b: W({ x: n.x + n.ix, y: n.y + n.iy }), k: k + 'i' })
        if (n.ox || n.oy) handles.push({ a: p, b: W({ x: n.x + n.ox, y: n.y + n.oy }), k: k + 'o' })
      }
      nodes.push({ p, k, on: ed.sel.has(k) })
    })
  })

  const box = ed.selectionBox()
  const corners = box && [
    W({ x: box.x, y: box.y }), W({ x: box.x + box.width, y: box.y }), W({ x: box.x + box.width, y: box.y + box.height }), W({ x: box.x, y: box.y + box.height }),
  ]
  const d = ed.drag
  // The pen's next segment, from the last point (with its handle) to the pointer.
  let preview: string | null = null
  if (ed.drawing && ed.hover && !d) {
    const c = ed.cs[ed.drawing.c]
    const last = c?.nodes[c.nodes.length - 1]
    if (last) {
      const a = W(last)
      const h = W({ x: last.x + last.ox, y: last.y + last.oy })
      preview = `M${a.x} ${a.y} C${h.x} ${h.y} ${ed.hover.x} ${ed.hover.y} ${ed.hover.x} ${ed.hover.y}`
    }
  }

  // The paint bucket's area under the pointer (looked up as drawn, so an undo shows at once): soft where a click
  // fills it, red dashes where it empties it.
  const hovered = ed.mode === 'bucket' && ed.hoverAt && ed.target ? areaAt(ed.target, ed.hoverAt) : null
  const area = hovered && G.transformPath(hovered.d, ed.target!.worldTransform)

  return (
    <svg className="pointer-events-none absolute inset-0 z-[290] size-full overflow-visible">
      {area && !hovered.filled && <path d={area} fill={CANVAS.selSoft} stroke="none" />}
      {outline.map((p, i) => (
        <path key={i} d={p} fill="none" stroke={BLUE} strokeWidth={1.5} />
      ))}
      {segs.map((p, i) => (
        <path key={`s${i}`} d={p} fill="none" stroke={BLUE} strokeWidth={3} />
      ))}
      {area && <path d={area} fill="none" stroke={hovered.filled ? CANVAS.danger : BLUE} strokeWidth={1.5} strokeDasharray="4 3" />}
      {preview && <path d={preview} fill="none" stroke={BLUE} strokeWidth={1} strokeDasharray="4 3" />}
      {corners && <polygon points={corners.map((c) => `${c.x},${c.y}`).join(' ')} fill="none" stroke={BLUE} strokeWidth={1} strokeDasharray="3 3" />}
      {corners?.map((c, i) => <rect key={i} x={c.x - 4} y={c.y - 4} width={8} height={8} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1} />)}
      {handles.map((h) => (
        <g key={h.k}>
          <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y} stroke={BLUE} strokeWidth={1} />
          <circle cx={h.b.x} cy={h.b.y} r={3.5} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1.25} />
        </g>
      ))}
      {nodes.map((n) => (
        <circle key={n.k} cx={n.p.x} cy={n.p.y} r={4.5} fill={n.on ? BLUE : CANVAS.handle} stroke={BLUE} strokeWidth={1.5} />
      ))}
      {d?.kind === 'marquee' && (
        <rect x={Math.min(d.a.x, d.b.x)} y={Math.min(d.a.y, d.b.y)} width={Math.abs(d.b.x - d.a.x)} height={Math.abs(d.b.y - d.a.y)} fill={CANVAS.selFaint} stroke={BLUE} strokeWidth={1} />
      )}
      {d?.kind === 'lasso' && <polygon points={d.pts.map((p) => `${p.x},${p.y}`).join(' ')} fill={CANVAS.selFaint} stroke={BLUE} strokeWidth={1} strokeDasharray="4 3" />}
    </svg>
  )
}

const MIRRORS: { m: Mirror; label: string; title: string }[] = [
  { m: 'none', label: 'Free', title: 'Handles move on their own (Ctrl+click a point steps through the kinds)' },
  { m: 'angle', label: 'Angle', title: 'Handles stay in line (a straight point gets handles)' },
  { m: 'all', label: 'Angle + length', title: 'Handles stay in line and the same length (a straight point gets handles)' },
]

const HINTS: Partial<Record<Tool, string>> = {
  builder: 'Drag across areas to merge them · Alt to remove',
  cut: 'Drag a line across paths (Shift: 45°)',
  pathEraser: 'Rub out parts of paths',
  width: 'Drag on a stroke to widen it · Alt+click removes a point',
}


/** The open card's Design panel in the Inspector (it makes room for it while a vector card is open). Its layers are in
 *  the left sidebar's Layers tab. */
function Docked({ vector, pointsOpen }: { vector: VectorController; pointsOpen: boolean }) {
  return pointsOpen ? (
    <p className="border-b border-line p-3 text-callout text-fg-faint">Editing points: the bar at the top has the point tools. Esc goes back.</p>
  ) : (
    <Design vector={vector} />
  )
}

const SWATCH_FALLBACK = { fill: SHAPE_FILL, stroke: LINE_STROKE }

/** The vector tools' style in the context bar (docs/ui-redesign.md §3.3): Fill and Stroke swatches and the stroke
 *  width of the next shape, remembered per tool family (nextStyle.ts). With items selected
 *  in the open card a change goes to them as well, as one undo step. Only with a drawing tool on: the selection's own
 *  style is in the Design panel. */
export function VectorStyleBar({ vector }: { vector: VectorController }) {
  useVector((s) => s.rev)
  const tool = useTools((s) => s.tool)
  const styles = useNextStyle()
  const family = familyOf(tool)
  if (!family) return null
  const targets = vector.doc ? styleTargets(vector.selection) : []
  const next = styles[family]
  const apply = (patch: Partial<VectorStyle>) => {
    setNextStyle(family, patch)
    if (!targets.length) return
    vector.edit(targets, (p) => {
      if ('fill' in patch) p.fill = (patch.fill ?? undefined) as never
      if ('stroke' in patch) {
        p.stroke = (patch.stroke ?? undefined) as never
        if (patch.stroke && !((p.strokeWidth as number) > 0)) p.strokeWidth = next.strokeWidth || 1
      }
      if (patch.strokeWidth !== undefined) p.strokeWidth = patch.strokeWidth
    })
  }
  const done = () => vector.endEdit()
  return (
    <>
      <BarLabel>Next shape</BarLabel>
      <Box className="w-auto shrink-0">
        <PaintSwatch label="Fill" value={next.fill} fallback={SWATCH_FALLBACK.fill} onChange={(c) => apply({ fill: c })} onDone={done} />
        <PaintSwatch label="Stroke" value={next.stroke} fallback={SWATCH_FALLBACK.stroke} onChange={(c) => apply({ stroke: c })} onDone={done} />
        <Num fixed label="Width" title="Stroke width" value={next.strokeWidth} min={0} max={500} step={0.5} onChange={(v) => apply({ strokeWidth: v })} onDone={done} />
      </Box>
    </>
  )
}

/** A paint in the next shape's box: its colour (an inset swatch) and its name, which turns it off and on (struck
 *  through while off). `value` undefined: mixed, or not a plain colour (set it in the Design panel). */
function PaintSwatch({ label, value, fallback, onChange, onDone }: { label: string; value: string | null | undefined; fallback: string; onChange: (c: string | null) => void; onDone: () => void }) {
  const on = value !== null
  const name = label.toLowerCase()
  return (
    <span className="flex items-center gap-1 pr-2 pl-0.5">
      <ColorPicker inset className={clsx(!on && 'opacity-40')} title={value === undefined ? `${label}: mixed, or not a plain colour` : label} value={value ?? fallback} onChange={(c) => onChange(c)} onDone={onDone} />
      <button className={clsx('transition hover:text-fg', on ? 'text-fg-faint' : 'text-fg-ghost line-through')} title={on ? `No ${name}` : `Add a ${name}`} onClick={() => (onChange(on ? null : fallback), onDone())}>
        {label}
      </button>
    </span>
  )
}

/** The point editor's tools: move, pen, lasso and the paint bucket, how the handles mirror, the corner radius, join
 *  and split. */
function PointTools({ vector }: { vector: VectorController }) {
  const edit = useEdit()
  const tool = useTools((s) => s.tool)
  const move = () => {
    if (vector.editor.lasso) vector.editor.toggleLasso()
    vector.tools.set('select')
    vector.editor.setMode('move')
  }
  return (
    <>
      <span className="btn-group">
        <IconButton size="sm" icon={MousePointer2} on={edit.mode === 'move' && !edit.lasso} label="Move points (V)" onClick={move} />
        <IconButton size="sm" icon={PenTool} on={edit.mode === 'pen'} label="Pen (P)" onClick={() => vector.tools.set('pen')} />
        <IconButton size="sm" icon={Lasso} on={edit.lasso} label="Lasso select points (Q)" onClick={() => (tool !== 'select' && vector.tools.set('select'), vector.editor.toggleLasso())} />
        <IconButton
          size="sm"
          icon={PaintBucket}
          on={edit.mode === 'bucket'}
          label="Paint bucket: click an area to fill or empty it (K)"
          onClick={() => (tool !== 'select' && vector.tools.set('select'), vector.editor.setMode('bucket'))}
        />
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <BarLabel>Handles</BarLabel>
        <span className="btn-group">
          {MIRRORS.map((x) => (
            <StripButton key={x.m} on={edit.mirror === x.m} disabled={!edit.selected} title={x.title} onClick={() => vector.editor.setMirror(x.m)}>
              {x.label}
            </StripButton>
          ))}
        </span>
      </span>
      <Box className="w-auto shrink-0">
        <Num
          fixed
          label="Radius"
          title="Corner radius of the selected points (corners between straight segments)"
          value={edit.radius}
          disabled={!edit.selected}
          min={0}
          onChange={(v) => vector.editor.setRadius(v)}
          onDone={() => vector.editor.radiusDone()}
        />
      </Box>
      <span className="btn-group">
        <StripButton disabled={edit.selected !== 2} title="Join two open ends, or close a path (Ctrl+J)" onClick={() => vector.editor.join()}>
          <Combine className="size-3" /> Join
        </StripButton>
        <StripButton disabled={!edit.selected} title="Cut the outline at the selected points" onClick={() => vector.editor.split()}>
          <Scissors className="size-3" /> Split
        </StripButton>
      </span>
    </>
  )
}

/** Editing a path's points outside an open card: the point tools, snapping and Done (back to the board). */
export function VectorBar({ vector }: { vector: VectorController }) {
  return (
    <>
      <span className="shrink-0 text-fg-2">Editing points</span>
      <BarSep />
      <PointTools vector={vector} />
      <span className="ml-auto flex shrink-0 items-center gap-2">
        <SnapToggles />
      </span>
      <button className="btn-primary btn-sm shrink-0" title="Done editing points (Esc)" onClick={() => vector.editor.close()}>
        Done
      </button>
    </>
  )
}

const EXPORT_FORMATS = [
  { v: 'svg', label: 'SVG' },
  { v: 'png', label: 'PNG', scaled: true },
  { v: 'pdf', label: 'PDF' },
]

/** The open card's context bar, in the edit modes' layout: the card menu (Import SVG…, Export…) and the Selection menu;
 *  the tool on with its options (the next shape's style, the eraser's size) and hint, or the point tools while editing
 *  points (the Points chip goes back); snapping; and Done, which closes the card and saves a new version if anything
 *  changed. */
export function VectorEditBar({ vector }: { vector: VectorController }) {
  useVector((s) => s.rev)
  const edit = useEdit()
  const open = useVector((s) => s.open)
  const saving = useVector((s) => s.saving)
  const tool = useTools((s) => s.tool)
  const eraser = useRegions((s) => s.eraser)
  const label = useVector((s) => s.label)
  const name = useStudio((s) => (open ? (s.stacks[open]?.label ?? label) : label))
  const any = !edit.open && vector.selection.length > 0
  const exporter: ExportSpec = {
    formats: EXPORT_FORMATS,
    format: 'png',
    scale: 2,
    scales: PNG_SCALES,
    title: 'The whole card as SVG, PNG or PDF',
    run: (k, scale) => (vector.card ? vector.exportCard(vector.card, k as ExportKind, scale) : Promise.resolve()),
  }
  const select: MenuItem[] = [
    { label: 'Select all', keys: 'Ctrl+A', disabled: edit.open, onClick: () => vector.selectAll() },
    { label: 'Deselect', disabled: !any, onClick: () => vector.deselect() },
    { label: 'Delete', keys: 'Del', sep: true, danger: true, disabled: !any, onClick: () => vector.deleteSelection() },
  ]
  return (
    <EditBar
      menus={
        <>
          <CardMenu
            icon={Spline}
            name={name || 'Vector'}
            items={[{ label: 'Import SVG…', title: "Add an .svg file's paths to this card (or drop the file on it)", onClick: () => vector.pickSVG(null) }]}
            exporter={exporter}
          />
          <BarMenu label="Selection" icon={SquareDashed} title="Select all, deselect, delete" items={select} />
        </>
      }
      tool={
        edit.open ? (
          <button className="chip chip-on" title="Stop editing points (Esc)" onClick={() => vector.editor.close()}>
            Points <X className="size-3" />
          </button>
        ) : (
          CARD_TOOLS.find((t) => t.id === tool)?.name
        )
      }
      hint={edit.open ? undefined : (HINTS[tool] ?? 'Double-click a path to edit its points')}
      trailing={<SnapToggles />}
      done={{ label: saving ? 'Saving…' : 'Done', title: 'Close the card: a new version is saved if anything changed (Esc)', onClick: () => void vector.leave() }}
    >
      {edit.open ? (
        <PointTools vector={vector} />
      ) : (
        <>
          {tool === 'pathEraser' && (
            <Box className="w-auto shrink-0">
              <Num fixed label="Size" unit="px" title="The eraser's size" value={eraser} min={1} max={200} onChange={(v) => useRegions.setState({ eraser: v })} />
            </Box>
          )}
          <VectorStyleBar vector={vector} />
        </>
      )}
    </EditBar>
  )
}

/** The snapping switches in one strip: points, smart guides, pixel grid. */
function SnapToggles() {
  const s = useSnap()
  return (
    <span className="btn-group">
      <IconButton size="sm" icon={Magnet} on={s.points} label="Snap to points" onClick={() => setSnap({ points: !s.points })} />
      <IconButton size="sm" icon={Ruler} on={s.guides} label="Smart guides: line up with other items and the artboard" onClick={() => setSnap({ guides: !s.guides })} />
      <IconButton size="sm" icon={Grid3x3} on={s.pixel} label="Snap to the pixel grid (whole units)" onClick={() => setSnap({ pixel: !s.pixel })} />
    </span>
  )
}

const PINK = CANVAS.guide

/** Smart guides and the point snapped to, from doc units. */
function Guides({ vector }: { vector: VectorController }) {
  const { lines, at } = useSnap()
  const doc = vector.doc
  if (!doc || (!lines.length && !at)) return null
  const m = doc.worldTransform
  const P = (x: number, y: number) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f })
  const p = at && P(at.x, at.y)
  return (
    <svg className="pointer-events-none absolute inset-0 z-[291] size-full overflow-visible">
      {lines.map((l, i) => {
        const a = P(l.x1, l.y1)
        const b = P(l.x2, l.y2)
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={PINK} strokeWidth={1} />
      })}
      {p && (
        <g stroke={PINK} strokeWidth={1.5}>
          <line x1={p.x - 5} y1={p.y - 5} x2={p.x + 5} y2={p.y + 5} />
          <line x1={p.x - 5} y1={p.y + 5} x2={p.x + 5} y2={p.y - 5} />
        </g>
      )}
    </svg>
  )
}

/** A selected item's rotation origin: drag it to move it (it sticks to the box's corners, edges and centre),
 *  double-click to put it back in the centre. */
function RotationOrigin({ app, vector }: { app: App; vector: VectorController }) {
  useVector((s) => s.rev)
  const ref = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState(false)
  const sel = vector.selection
  const u = sel.length === 1 ? sel[0] : null
  if (!u || !isVectorItem(u)) return null
  const box = u.__layout.boxBounds
  const f = vector.rotationOrigin(u)
  // Box points are from the box's corner (as Leafer's rotation reads the origin).
  const w = u.getWorldPointByBox({ x: f.x * box.width, y: f.y * box.height })
  const toFraction = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    const q = u.getBoxPoint({ x: e.clientX - r.left, y: e.clientY - r.top })
    let fx = box.width ? q.x / box.width : 0.5
    let fy = box.height ? q.y / box.height : 0.5
    // Near a corner, an edge's middle or the centre: there.
    const k = Math.hypot(u.worldTransform.a, u.worldTransform.b) || 1
    const near = (a: number, size: number) => [0, 0.5, 1].find((t) => Math.abs(a - t) * size * k < 8)
    fx = near(fx, box.width) ?? fx
    fy = near(fy, box.height) ?? fy
    return { x: fx, y: fy }
  }
  void app
  return (
    <svg ref={ref} className="pointer-events-none absolute inset-0 z-[292] size-full overflow-visible">
      <g
        className="pointer-events-auto cursor-move"
        onPointerDown={(e) => {
          e.stopPropagation()
          ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
          setDrag(true)
        }}
        onPointerMove={(e) => drag && vector.setRotationOrigin(u, toFraction(e), false)}
        onPointerUp={(e) => {
          if (!drag) return
          setDrag(false)
          vector.setRotationOrigin(u, toFraction(e), true)
        }}
        onDoubleClick={(e) => (e.stopPropagation(), vector.setRotationOrigin(u, null, true))}
      >
        <title>Rotation origin: drag to move it, double-click to centre it</title>
        <circle cx={w.x} cy={w.y} r={9} fill="transparent" />
        <circle cx={w.x} cy={w.y} r={4.5} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1.5} />
        <line x1={w.x - 8} y1={w.y} x2={w.x + 8} y2={w.y} stroke={BLUE} strokeWidth={1} />
        <line x1={w.x} y1={w.y - 8} x2={w.x} y2={w.y + 8} stroke={BLUE} strokeWidth={1} />
      </g>
    </svg>
  )
}

/** A selected live shape's parameter handles (shapeHandles.ts): corner radius, sides or points, a star's ratio, an
 *  ellipse's arc and hole. A drag is one undo step; the value shows by the pointer while it moves. */
function ShapeHandles({ vector }: { vector: VectorController }) {
  useVector((s) => s.rev)
  const tool = useTools((s) => s.tool)
  const ref = useRef<SVGSVGElement>(null)
  const drag = useRef<{ h: ShapeHandle; start: Shape; q0: IPointData } | null>(null)
  const [active, setActive] = useState<{ h: ShapeHandle; x: number; y: number } | null>(null)
  const sel = vector.selection
  const p = sel.length === 1 && isVectorPath(sel[0]) ? sel[0] : null
  const shape = shapeOf(p)
  if (!p || !shape || tool !== 'select') return null
  const m = p.worldTransform
  const k = 1 / (Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1)
  const handles = shapeHandles(shape, k)
  if (!handles.length) return null
  const local = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return { world: { x: e.clientX - r.left, y: e.clientY - r.top }, q: p.getInnerPoint({ x: e.clientX - r.left, y: e.clientY - r.top }) }
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const { world, q } = local(e)
    vector.edit([p], (u) => {
      const now = shapeOf(u)
      if (now) setShape(u, dragTo(d.h, d.start, now, d.q0, q, k, e.shiftKey))
    })
    setActive({ h: d.h, x: world.x, y: world.y })
  }
  const end = () => {
    if (!drag.current) return
    drag.current = null
    setActive(null)
    vector.endEdit()
  }
  return (
    <>
      <svg ref={ref} className="pointer-events-none absolute inset-0 z-[292] size-full overflow-visible">
        {handles.map((h, i) => {
          const w = p.getWorldPoint(h.at)
          return (
            <g
              key={h.kind + (h.corner ?? i)}
              className="pointer-events-auto cursor-pointer"
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.stopPropagation()
                ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
                drag.current = { h, start: { ...shape }, q0: local(e).q }
                setActive({ h, ...local(e).world })
              }}
              onPointerMove={move}
              onPointerUp={end}
              onLostPointerCapture={end}
            >
              <title>{HANDLE_TITLES[h.kind]}</title>
              <circle cx={w.x} cy={w.y} r={8} fill="transparent" />
              <circle cx={w.x} cy={w.y} r={4} fill={CANVAS.handle} stroke={BLUE} strokeWidth={1.5} />
            </g>
          )
        })}
      </svg>
      {active && (
        <div className="pointer-events-none absolute z-[292] rounded-full bg-sel px-2 text-caption font-medium tabular-nums text-on-accent" style={{ left: active.x + 12, top: active.y + 12 }}>
          {readout(active.h, shape)}
        </div>
      )}
    </>
  )
}

/** The open doc's layers, top first (in the left sidebar's Layers tab, or floating while it is hidden), named as
 *  structure.layerNames says: click to select (Shift or Ctrl adds), double-click to rename, the eye hides, the lock
 *  stops it being selected; drag a row onto another to put it above or below it, or into a group. The header groups or
 *  deletes the selection. */
function LayersPanel({ vector }: { vector: VectorController }) {
  useVector((s) => s.rev)
  const [shut, setShut] = useState<Set<number>>(new Set())
  const dragged = useRef<IUI | null>(null)
  const [over, setOver] = useState<{ id: number; where: DropAt } | null>(null)
  const doc = vector.doc
  if (!doc) return null
  const sel = vector.selection
  const selected = new Set(sel)
  const names = layerNames(doc)
  const rows: { u: IUI; depth: number }[] = []
  const walk = (u: IUI, depth: number) => {
    rows.push({ u, depth })
    if (!shut.has(u.innerId)) for (const c of layerChildren(u)) walk(c, depth + 1)
  }
  const top = [...doc.children].reverse().filter(isVectorItem)
  for (const c of top) walk(c, 0)
  const drop = (target: IUI, where: DropAt) => {
    const u = dragged.current
    dragged.current = null
    setOver(null)
    if (!u || u === target) return
    if (where === 'into' && isGroupItem(target)) return vector.moveLayer(u, target, target.children.length - (isPlainGroup(target) ? 0 : 1))
    const parent = target.parent as Group
    const i = parent.children.indexOf(target)
    vector.moveLayer(u, parent, where === 'above' ? i + 1 : i)
  }
  return (
    <EditLayers
      count={top.length}
      actions={
        <>
          <IconButton size="sm" icon={GroupIcon} label="Group the selection (Ctrl+G)" disabled={!sel.length} onClick={() => vector.group()} />
          <IconButton size="sm" icon={Trash2} label="Delete the selection (Del)" disabled={!sel.length} onClick={() => vector.deleteSelection()} />
        </>
      }
    >
      {rows.map(({ u, depth }) => {
        const id = u.innerId
        const kids = layerChildren(u)
        const mask = maskOf(u)
        return (
          <LayerRow
            key={id}
            name={labelOf(u, names)}
            depth={depth}
            selected={selected.has(u)}
            hidden={u.visible === false}
            locked={!!u.locked}
            open={kids.length ? !shut.has(id) : undefined}
            onFold={() => {
              const next = new Set(shut)
              next.has(id) ? next.delete(id) : next.add(id)
              setShut(next)
            }}
            badge={mask && <span className="rounded-xs bg-control-hover px-1 text-caption text-fg-2" title={MASK_TYPES.find((m) => m.v === mask)?.title}>mask</span>}
            drop={over?.id === id ? over.where : null}
            onClick={(e) => vector.pick(u, e.shiftKey || e.ctrlKey || e.metaKey)}
            onRename={(name) => name !== (u.name ?? '') && vector.setLayer(u, { name: name || undefined })}
            onToggleHidden={() => vector.setLayer(u, { visible: u.visible === false ? undefined : false })}
            onToggleLock={() => vector.setLayer(u, { locked: !u.locked || undefined })}
            draggable
            onDragStart={(e) => {
              dragged.current = u
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(e) => {
              if (!dragged.current) return
              e.preventDefault()
              setOver({ id, where: dropAt(e, isPlainGroup(u)) })
            }}
            onDragLeave={() => over?.id === id && setOver(null)}
            onDrop={(e) => (e.preventDefault(), drop(u, over?.where ?? 'above'))}
            onDragEnd={() => ((dragged.current = null), setOver(null))}
          />
        )
      })}
      {!rows.length && <p className="px-3 py-1 text-callout text-fg-faint">Nothing drawn yet</p>}
    </EditLayers>
  )
}

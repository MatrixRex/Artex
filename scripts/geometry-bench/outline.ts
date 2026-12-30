// Outline stroke bench (docs/leafer-migration.md, phase 2 step 8): geometry.ts outlineStroke() against the true
// outline of the stroke.   npx tsx outline.ts
//   CASE="name" runs one case, SEED=n other random paths, D="path" OPTS='{"width":10}' a path of your own,
//   WIDTHS=1 gives the random paths variable widths,
//   DEBUG=1 prints where they differ, PT=x,y which true polygons hold a point, SVG=dir writes each case as SVG.
//
// The truth is built separately: the path is cut into a fine polyline (0.1 units); every little segment is swept by
// its normals (a rectangle), each vertex inside a curve gets pies between its two normals on both sides (the limit
// of a smooth sweep), real corners get the join (miter up to the limit, bevel, round), open ends the cap, and dashes are cut along
// the polyline first, all as canvas does. Those polygons and the outline are filled on a 0.2-unit grid (scanlines,
// non-zero) and compared: the share of the true area that differs, and how many differing cells are further than
// 0.4 units from the truth's edge (real misses, not rounding at the edge; a case passes with none).
import paper from 'paper'
import fs from 'node:fs'
import * as G from '../../apps/web/src/leafer/vector/geometry.ts'

paper.setup(new paper.Size(1, 1))

type P = { x: number; y: number }
type Poly = P[]
const CELL = 0.2

// ---- polylines from path data ----
const cusps: P[] = []
interface Line {
  /** Arc length at each vertex (sampled 16 times finer than the vertices), for dashes. */
  arc?: number[]
  pts: P[]
  /** Real corner at each vertex (not a sample inside a curve). */
  corner: boolean[]
  closed: boolean
  /** The contour's length (dashes keep their contour's), for variable widths. */
  total?: number
}
function polylines(d: string): Line[] {
  const item = new paper.CompoundPath({ pathData: d, insert: false })
  const out: Line[] = []
  const list = item.children.length ? (item.children as paper.Path[]) : [item as unknown as paper.Path]
  for (const p of list) {
    if (!p.curves?.length) continue
    const pts: P[] = []
    const corner: boolean[] = []
    const arcs: number[] = []
    let run = 0
    p.curves.forEach((c, i) => {
      const n = Math.max(8, Math.ceil(c.length / 0.1))
      if (c.length < 1e-9) return
      // The curve before (skipping any of no length, as canvas does).
      const live = p.curves.filter((k) => k.length >= 1e-9)
      const j = live.indexOf(c)
      const prev = j > 0 ? live[j - 1] : p.closed ? live[live.length - 1] : null
      const t0 = c.getTangentAtTime(0)
      const isCorner = !!prev && prev !== c && Math.abs(prev.getTangentAtTime(1).getDirectedAngle(t0)) > 0.06
      for (let k = 0; k < n; k++) {
        const q = c.getPointAtTime(k / n)
        pts.push({ x: q.x, y: q.y })
        arcs.push(run)
        let prev = q
        for (let j = 1; j <= 16; j++) {
          const r = c.getPointAtTime((k + j / 16) / n)
          run += r.getDistance(prev)
          prev = r
        }
        corner.push(k === 0 && isCorner)
        // Near a cusp (tighter than 0.15 units), Skia draws a circle: so does geometry.ts.
        if (Math.abs(c.getCurvatureAtTime(k / n)) > 1 / 0.15) cusps.push({ x: q.x, y: q.y })
      }
    })
    if (!p.closed) {
      const q = p.lastSegment.point
      pts.push({ x: q.x, y: q.y })
      corner.push(false)
    }
    arcs.push(run)
    if (p.closed) arcs.pop()
    out.push({ pts, corner, closed: p.closed, arc: arcs, total: run })
  }
  return out
}

// ---- canvas dashes on a polyline ----
function dashLine(l: Line, dash: number[], offset: number): Line[] {
  const pat = dash.length % 2 ? [...dash, ...dash] : dash
  const total = pat.reduce((s, x) => s + x, 0)
  const pts = l.closed ? [...l.pts, l.pts[0]] : l.pts
  const corner = l.closed ? [...l.corner, false] : l.corner
  const cum = l.arc ? (l.closed ? [...l.arc, l.total!] : l.arc) : [0]
  if (!l.arc) for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  const L = cum[cum.length - 1]
  const at = (s: number): P => {
    let i = 1
    while (i < cum.length - 1 && cum[i] < s) i++
    const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t }
  }
  const out: Line[] = []
  let phase = ((offset % total) + total) % total
  let k = 0
  while (phase > 0 && phase >= pat[k]) (phase -= pat[k]), (k = (k + 1) % pat.length)
  for (let s = -phase; s < L; k = (k + 1) % pat.length) {
    const a = Math.max(0, s)
    const b = Math.min(L, s + pat[k])
    if (k % 2 === 0 && b === a && s >= 0) {
      // A dash of no length: canvas still draws its caps (a line of no length the way the path goes).
      const p = at(a)
      const q = at(Math.min(L, a + 0.01))
      out.push({ pts: [p, { x: p.x + (q.x - p.x) * 1e-6, y: p.y + (q.y - p.y) * 1e-6 }], corner: [false, false], closed: false, arc: [a, a], total: l.total })
    }
    if (k % 2 === 0 && b > a) {
      const ps: P[] = [at(a)]
      const cs: boolean[] = [false]
      const as: number[] = [a]
      for (let i = 0; i < pts.length; i++)
        if (cum[i] > a && cum[i] < b) {
          ps.push(pts[i])
          cs.push(corner[i])
          as.push(cum[i])
        }
      ps.push(at(b))
      cs.push(false)
      as.push(b)
      out.push({ pts: ps, corner: cs, closed: false, arc: as, total: l.total })
    }
    s += pat[k]
  }
  return out
}

// ---- the true stroke as polygons ----
const arc = (c: P, r: number, a0: number, sweep: number): P[] => {
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / Math.acos(Math.max(-1, 1 - 0.005 / r))))
  return Array.from({ length: n + 1 }, (_, i) => ({ x: c.x + r * Math.cos(a0 + (sweep * i) / n), y: c.y + r * Math.sin(a0 + (sweep * i) / n) }))
}
function truthPolys(d: string, o: G.StrokeOptions): Poly[] {
  const base = (o.align ?? 'center') === 'center' ? o.width / 2 : o.width
  const ws = o.widths?.length ? o.widths : null
  const r = ws ? base * G.widestOf(ws) : base
  const join = o.join ?? 'miter'
  const cap = o.cap ?? 'none'
  const limit = o.miterLimit ?? 10
  let lines = polylines(d)
  if (o.dash?.length) lines = lines.flatMap((l) => dashLine(l, o.dash!, o.dashOffset ?? 0))
  const polys: Poly[] = []
  // (Only those in dashes that are on.)
  for (const c of cusps.splice(0)) {
    const l = lines.find((l) => l.pts.some((q) => Math.hypot(q.x - c.x, q.y - c.y) < 0.06))
    if (!l) continue
    const i = l.pts.findIndex((q) => Math.hypot(q.x - c.x, q.y - c.y) < 0.06)
    polys.push(arc(c, ws ? Math.max(base * G.widthAt(ws, (l.arc?.[i] ?? 0) / (l.total || 1)), 1e-4) : r, 0, 2 * Math.PI))
  }
  for (const l of lines) {
    const pts = l.pts
    const m = pts.length
    // The half-width at each vertex (a variable width: by its length along the contour).
    const rv = pts.map((_, i) => (ws ? Math.max(base * G.widthAt(ws, (l.arc?.[i] ?? 0) / (l.total || 1)), base * 1e-3, 1e-4) : r))
    const segs = l.closed ? m : m - 1
    const dir = (i: number) => {
      const a = pts[i % m]
      const b = pts[(i + 1) % m]
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
      return { x: (b.x - a.x) / len, y: (b.y - a.y) / len }
    }
    const nrm = (t: P) => ({ x: t.y, y: -t.x })
    for (let i = 0; i < segs; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % m]
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-12) continue
      const n = nrm(dir(i))
      const ra = rv[i]
      // A closed contour's last segment ends where it started (its width there is the end of the profile).
      const rb = l.closed && i === m - 1 ? (ws ? Math.max(base * G.widthAt(ws, 1), base * 1e-3, 1e-4) : r) : rv[(i + 1) % m]
      polys.push([
        { x: a.x + n.x * ra, y: a.y + n.y * ra }, { x: b.x + n.x * rb, y: b.y + n.y * rb }, { x: b.x - n.x * rb, y: b.y - n.y * rb }, { x: a.x - n.x * ra, y: a.y - n.y * ra },
      ])
    }
    // Vertices between two segments.
    for (let i = l.closed ? 0 : 1; i < (l.closed ? m : m - 1); i++) {
      const ta = dir((i - 1 + m) % m)
      const tb = dir(i)
      const turn = Math.atan2(ta.x * tb.y - ta.y * tb.x, ta.x * tb.x + ta.y * tb.y)
      if (Math.abs(turn) < 1e-9) continue
      const s = turn > 0 ? 1 : -1
      const v = pts[i]
      const r = rv[i]
      const na = { x: nrm(ta).x * s * r, y: nrm(ta).y * s * r }
      const nb = { x: nrm(tb).x * s * r, y: nrm(tb).y * s * r }
      const kind = l.corner[i] ? join : 'round'
      // A cusp inside a curve: Skia draws a circle there.
      if (!l.corner[i] && Math.abs(turn) > 2.5) polys.push(arc(v, r, 0, 2 * Math.PI))
      else if (kind === 'round') {
        const sweep = Math.atan2(na.x * nb.y - na.y * nb.x, na.x * nb.x + na.y * nb.y)
        polys.push([v, ...arc(v, r, Math.atan2(na.y, na.x), sweep)])
        // Inside a curve too: where it is tighter than r its normals spread out past the centre of curvature.
        if (!l.corner[i]) polys.push([v, ...arc(v, r, Math.atan2(-na.y, -na.x), sweep)])
      }
      else {
        const half = Math.sqrt(Math.max(0, (1 + ta.x * tb.x + ta.y * tb.y) / 2))
        const A = { x: v.x + na.x, y: v.y + na.y }
        const B = { x: v.x + nb.x, y: v.y + nb.y }
        if (kind === 'miter' && half > 1e-9 && 1 / half <= limit) {
          const mx = na.x + nb.x, my = na.y + nb.y
          const k = (r * r) / (mx * na.x + my * na.y)
          polys.push([v, A, { x: v.x + mx * k, y: v.y + my * k }, B])
        } else polys.push([v, A, B])
      }
    }
    if (!l.closed && cap !== 'none') {
      for (const [p, t, r] of [[pts[0], dir(0), rv[0]], [pts[m - 1], { x: -dir(m - 2).x, y: -dir(m - 2).y }, rv[m - 1]]] as [P, P, number][]) {
        // t points into the line; the cap goes the other way.
        // Canvas's round cap is a half disc beyond the end (a dash of no length gets both halves).
        if (cap === 'round') {
          const n = nrm(t)
          const a0 = Math.atan2(n.y, n.x)
          const out = { x: -t.x, y: -t.y }
          const sweep = n.x * out.y - n.y * out.x > 0 ? Math.PI : -Math.PI
          polys.push(arc(p, r, a0, sweep))
        } else {
          const n = nrm(t)
          polys.push([
            { x: p.x + n.x * r, y: p.y + n.y * r }, { x: p.x + n.x * r - t.x * r, y: p.y + n.y * r - t.y * r }, { x: p.x - n.x * r - t.x * r, y: p.y - n.y * r - t.y * r }, { x: p.x - n.x * r, y: p.y - n.y * r },
          ])
        }
      }
    }
  }
  return polys
}

// ---- rasterizing ----
interface Grid {
  x0: number
  y0: number
  w: number
  h: number
  cells: Uint8Array
}
function newGrid(b: { x: number; y: number; width: number; height: number }): Grid {
  const x0 = Math.floor(b.x / CELL) * CELL - 2
  const y0 = Math.floor(b.y / CELL) * CELL - 2
  const w = Math.ceil((b.width + 4) / CELL) + 2
  const h = Math.ceil((b.height + 4) / CELL) + 2
  return { x0, y0, w, h, cells: new Uint8Array(w * h) }
}
/** Fill closed polygons (non-zero) into the grid: cells whose centre is inside get `value` (or are cleared). */
function fill(g: Grid, polys: Poly[], mode: 'set' | 'and' | 'clear' = 'set') {
  let ymin = Infinity, ymax = -Infinity
  for (const p of polys) for (const q of p) (ymin = Math.min(ymin, q.y)), (ymax = Math.max(ymax, q.y))
  const r0 = Math.max(0, Math.floor((ymin - g.y0) / CELL - 0.5))
  const r1 = Math.min(g.h - 1, Math.ceil((ymax - g.y0) / CELL))
  const inside = mode === 'and' ? new Uint8Array(g.w * g.h) : null
  for (let row = r0; row <= r1; row++) {
    const y = g.y0 + (row + 0.5) * CELL
    const xs: { x: number; w: number }[] = []
    for (const p of polys)
      for (let i = 0; i < p.length; i++) {
        const a = p[i]
        const b = p[(i + 1) % p.length]
        if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push({ x: a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x), w: b.y > a.y ? 1 : -1 })
      }
    xs.sort((a, b) => a.x - b.x)
    let wind = 0
    for (let i = 0; i < xs.length - 1; i++) {
      wind += xs[i].w
      if (!wind) continue
      const c0 = Math.max(0, Math.ceil((xs[i].x - g.x0) / CELL - 0.5))
      const c1 = Math.min(g.w - 1, Math.floor((xs[i + 1].x - g.x0) / CELL - 0.5))
      for (let c = c0; c <= c1; c++) {
        if (inside) inside[row * g.w + c] = 1
        else g.cells[row * g.w + c] = mode === 'clear' ? 0 : 1
      }
    }
  }
  if (inside) for (let i = 0; i < g.cells.length; i++) g.cells[i] &= inside[i]
}
/** Path data → polygons (curves cut finely). */
function polysOf(d: string): Poly[] {
  if (!d.trim()) return []
  const item = new paper.CompoundPath({ pathData: d, insert: false })
  const list = item.children.length ? (item.children as paper.Path[]) : [item as unknown as paper.Path]
  return list.map((p) => {
    const out: P[] = []
    for (const c of p.curves) {
      const n = c.isStraight() ? 1 : Math.max(4, Math.ceil(c.length / 0.05))
      for (let k = 0; k < n; k++) {
        const q = c.getPointAtTime(k / n)
        out.push({ x: q.x, y: q.y })
      }
    }
    if (!p.closed && p.lastSegment) out.push({ x: p.lastSegment.point.x, y: p.lastSegment.point.y })
    return out
  })
}

// ---- cases ----
const K = 0.5522847498
const circle = (cx: number, cy: number, r: number) =>
  `M${cx + r} ${cy} C${cx + r} ${cy + r * K} ${cx + r * K} ${cy + r} ${cx} ${cy + r} C${cx - r * K} ${cy + r} ${cx - r} ${cy + r * K} ${cx - r} ${cy} C${cx - r} ${cy - r * K} ${cx - r * K} ${cy - r} ${cx} ${cy - r} C${cx + r * K} ${cy - r} ${cx + r} ${cy - r * K} ${cx + r} ${cy} Z`
const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`
function star(cx: number, cy: number, r1: number, r2: number, n: number) {
  const pts: string[] = []
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2
    const r = i % 2 ? r2 : r1
    pts.push(`${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`)
  }
  return 'M' + pts.join(' L') + ' Z'
}
const S = 'M0 0 C100 0 0 100 100 100'
const ZIG = 'M0 0 L50 80 L100 0 L150 80 L200 0'
const LOOP = 'M0 0 C200 200 -100 200 100 0'
const cases: [string, string, G.StrokeOptions][] = [
  ['S curve, butt', S, { width: 20 }],
  ['S curve, round', S, { width: 20, cap: 'round', join: 'round' }],
  ['S curve, square, wide', S, { width: 60, cap: 'square' }],
  ['zigzag miter', ZIG, { width: 20, join: 'miter' }],
  ['zigzag bevel', ZIG, { width: 20, join: 'bevel', cap: 'square' }],
  ['zigzag round', ZIG, { width: 20, join: 'round', cap: 'round' }],
  ['zigzag miter limit 1.5', ZIG, { width: 20, join: 'miter', miterLimit: 1.5 }],
  ['tight loop', LOOP, { width: 20, cap: 'round', join: 'round' }],
  ['tight loop, very wide', LOOP, { width: 90 }],
  ['circle', circle(0, 0, 100), { width: 10 }],
  ['small circle, wider than it', circle(0, 0, 8), { width: 30 }],
  ['rect miter', rect(0, 0, 200, 120), { width: 16 }],
  ['rect round joins', rect(0, 0, 200, 120), { width: 16, join: 'round' }],
  ['star miter (some beveled)', star(0, 0, 100, 30, 5), { width: 12 }],
  ['star miter limit 4', star(0, 0, 100, 30, 5), { width: 12, miterLimit: 4 }],
  ['sharp spike', 'M0 0 L100 10 L0 20', { width: 10, miterLimit: 30 }],
  ['dashed curve, round caps', S, { width: 8, cap: 'round', dash: [20, 12] }],
  ['dashed rect, offset', rect(0, 0, 200, 120), { width: 8, dash: [30, 10], dashOffset: 7 }],
  ['dashed odd pattern', ZIG, { width: 6, dash: [10, 5, 3], cap: 'square', join: 'bevel' }],
  ['inside circle', circle(0, 0, 100), { width: 12, align: 'inside' }],
  ['outside star', star(0, 0, 100, 40, 6), { width: 10, align: 'outside', join: 'round' }],
  ['inside open curve', S, { width: 10, align: 'inside' }],
  ['figure eight', 'M0 0 C100 -100 100 100 0 0 C-100 -100 -100 100 0 0 Z', { width: 12, join: 'round' }],
  ['cusp', 'M0 0 C100 100 0 100 100 0', { width: 14 }],
  ['ellipse thin', 'M150 50 C150 77.6 82.8 100 0 100 C-82.8 100 -150 77.6 -150 50 C-150 22.4 -82.8 0 0 0 C82.8 0 150 22.4 150 50 Z', { width: 2 }],
  ['two contours', `${circle(0, 0, 40)} ${rect(100, -40, 80, 80)}`, { width: 10, join: 'bevel' }],
  ['hairpin', 'M0 0 L100 0 L0 1', { width: 8, join: 'miter' }],
  ['far from origin', 'M10000 10000 C10100 10000 10000 10100 10100 10100', { width: 20, cap: 'round' }],
  ['dotted (zero dashes, round)', S, { width: 8, cap: 'round', dash: [0, 14] }],
  ['dashed circle', circle(0, 0, 60), { width: 6, dash: [25, 9], dashOffset: -3, cap: 'square' }],
  ['wide star, round joins', star(0, 0, 60, 25, 7), { width: 40, join: 'round' }],
  ['closed blob tighter than stroke', 'M0 0 C40 -30 60 30 20 20 C10 18 -20 30 0 0 Z', { width: 36, join: 'bevel' }],
  ['zero-length segment', 'M0 0 L50 0 L50 0 L50 60', { width: 12, join: 'miter', cap: 'square' }],
  ['loop with a cusp', 'M282.12 25.94 C217.26 204.98 203.91 173.73 282.08 17.71', { width: 9.27, join: 'round' }],
  ['loop with a cusp, dashed', 'M282.12 25.94 C217.26 204.98 203.91 173.73 282.08 17.71', { width: 9.27, join: 'round', dash: [3.2974454282305414, 6.6239842030331415] }],
  ['loop with a cusp, closed', 'M117.10 58.67 C65.95 186.86 196.65 9.41 282.12 25.94 C217.26 204.98 203.91 173.73 282.08 17.71 Z', { width: 9.27, join: 'round' }],
  ['dot (zero-length path)', 'M10 10 L10 10', { width: 12, cap: 'round' }],
  // Variable width (width points along each contour).
  ['taper, S curve', S, { width: 24, widths: [{ t: 0, w: 0 }, { t: 1, w: 1 }] }],
  ['taper both ends, round caps', S, { width: 30, cap: 'round', widths: [{ t: 0, w: 0 }, { t: 0.5, w: 1 }, { t: 1, w: 0 }] }],
  ['bulge, square caps', 'M0 0 L200 0', { width: 10, cap: 'square', widths: [{ t: 0, w: 1 }, { t: 0.5, w: 4 }, { t: 1, w: 1 }] }],
  ['variable zigzag, miter', ZIG, { width: 16, join: 'miter', widths: [{ t: 0, w: 0.3 }, { t: 0.4, w: 2 }, { t: 1, w: 0.5 }] }],
  ['variable zigzag, round', ZIG, { width: 16, join: 'round', cap: 'round', widths: [{ t: 0.1, w: 1.5 }, { t: 0.6, w: 0.2 }, { t: 0.9, w: 1 }] }],
  ['variable circle', circle(0, 0, 100), { width: 20, widths: [{ t: 0, w: 0.2 }, { t: 0.5, w: 2 }, { t: 1, w: 0.2 }] }],
  ['variable rect, bevel', rect(0, 0, 200, 120), { width: 14, join: 'bevel', widths: [{ t: 0, w: 1 }, { t: 0.25, w: 2.5 }, { t: 0.75, w: 0.5 }, { t: 1, w: 1 }] }],
  ['variable tight loop', LOOP, { width: 30, cap: 'round', join: 'round', widths: [{ t: 0, w: 0.2 }, { t: 0.5, w: 1.6 }, { t: 1, w: 0.4 }] }],
  ['variable dashed', S, { width: 12, cap: 'round', dash: [18, 10], widths: [{ t: 0, w: 0.3 }, { t: 1, w: 2 }] }],
  ['variable inside circle', circle(0, 0, 100), { width: 12, align: 'inside', widths: [{ t: 0, w: 0.5 }, { t: 0.5, w: 3 }, { t: 1, w: 0.5 }] }],
  ['variable outside star', star(0, 0, 100, 40, 6), { width: 10, align: 'outside', join: 'round', widths: [{ t: 0, w: 2 }, { t: 0.5, w: 0.5 }, { t: 1, w: 2 }] }],
  ['steep width change', 'M0 0 C60 -40 140 40 200 0', { width: 10, cap: 'round', widths: [{ t: 0.45, w: 0.2 }, { t: 0.5, w: 6 }, { t: 0.55, w: 0.2 }] }],
  ['two contours, one profile', `${circle(0, 0, 40)} M100 0 L200 50`, { width: 12, widths: [{ t: 0, w: 0 }, { t: 0.5, w: 2 }, { t: 1, w: 0 }] }],
]
// Random paths: curves and lines, open and closed, with random settings.
let seed = Number(process.env.SEED ?? 7)
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
for (let k = 0; k < 40; k++) {
  const n = 2 + Math.floor(rnd() * 5)
  const P = () => `${(rnd() * 300).toFixed(2)} ${(rnd() * 300).toFixed(2)}`
  let d = `M${P()}`
  for (let i = 0; i < n; i++) d += rnd() < 0.6 ? ` C${P()} ${P()} ${P()}` : ` L${P()}`
  if (rnd() < 0.4) d += ' Z'
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
  const o: G.StrokeOptions = { width: 1 + rnd() * 50, join: pick(['miter', 'round', 'bevel'] as const), cap: pick(['none', 'round', 'square'] as const) }
  if (rnd() < 0.3) o.dash = [2 + rnd() * 40, 2 + rnd() * 30]
  if (rnd() < 0.2) o.align = pick(['inside', 'outside'] as const)
  // WIDTHS=1: each gets a variable width too (its own random numbers, so the paths and settings stay the same).
  if (process.env.WIDTHS) {
    let ws = seed + k
    const r2 = () => (ws = (ws * 48271) % 2147483647) / 2147483647
    o.widths = Array.from({ length: 1 + Math.floor(r2() * 4) }, () => ({ t: +r2().toFixed(3), w: +(r2() * 2.5).toFixed(3) }))
  }
  cases.push([`random ${k}`, d, o])
}

if (process.env.D) cases.splice(0, cases.length, ['custom', process.env.D, JSON.parse(process.env.OPTS ?? '{}')])
const only = process.env.CASE
let worst = 0
let failed = 0
for (const [name, d, o] of cases) {
  if (only && name !== only) continue
  if (only && process.env.DEBUG) console.log(JSON.stringify({ d, o }))
  const t0 = performance.now()
  const out = G.outlineStroke(d, o)
  const ms = performance.now() - t0
  const truthP = truthPolys(d, o)
  // The grid covers both.
  let box = new paper.CompoundPath({ pathData: d, insert: false }).bounds.expand(o.width * 3)
  if (out) box = box.unite(new paper.CompoundPath({ pathData: out, insert: false }).bounds)
  if (process.env.PT) {
    const [px, py] = process.env.PT.split(',').map(Number)
    const inPoly = (poly: Poly) => {
      let w = 0
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length]
        if ((a.y <= py && b.y > py) || (b.y <= py && a.y > py)) if (a.x + ((py - a.y) / (b.y - a.y)) * (b.x - a.x) > px) w += b.y > a.y ? 1 : -1
      }
      return w !== 0
    }
    const hits = truthP.filter(inPoly)
    console.log('  truth polys holding the point:', hits.length, hits.slice(0, 3).map((h) => JSON.stringify(h.slice(0, 4))))
  }
  const truth = newGrid(box)
  for (const p of truthP) fill(truth, [p])
  if ((o.align ?? 'center') !== 'center') {
    // Closed as filled.
    const area = polysOf(d)
    fill(truth, area, o.align === 'inside' ? 'and' : 'clear')
  }
  const got = newGrid(box)
  fill(got, polysOf(out))
  let tArea = 0, diff = 0, far = 0
  const { w, h } = truth
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      tArea += truth.cells[i]
      if (truth.cells[i] === got.cells[i]) continue
      diff++
      // Far from the truth's edge: every cell within 2 has the same truth.
      let same = true
      for (let dy = -2; dy <= 2 && same; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx, yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          if (truth.cells[yy * w + xx] !== truth.cells[i]) (same = false)
        }
      if (same) {
        far++
        if (process.env.DEBUG && far % 50 === 1) console.log('  far at', (truth.x0 + (x + 0.5) * CELL).toFixed(1), (truth.y0 + (y + 0.5) * CELL).toFixed(1), truth.cells[i] ? 'missing' : 'extra')
      }
    }
  const pct = (100 * diff) / Math.max(1, tArea)
  worst = Math.max(worst, pct)
  const ok = far === 0
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(30)} diff ${pct.toFixed(3).padStart(6)}%  far ${String(far).padStart(5)}  ${ms.toFixed(1).padStart(6)} ms  ${out.length} chars`)
  if (process.env.SVG) {
    fs.mkdirSync(process.env.SVG, { recursive: true })
    const b = box
    fs.writeFileSync(`${process.env.SVG}/${name.replace(/[^a-z0-9]+/gi, '-')}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.width} ${b.height}" width="600"><path d="${out}" fill="rgba(0,120,255,0.5)" stroke="#000" stroke-width="0.3"/><path d="${d}" fill="none" stroke="red" stroke-width="0.5"/></svg>`)
  }
}
console.log(`\n${failed ? `${failed} failed` : 'all ok'}; worst diff ${worst.toFixed(3)}%`)

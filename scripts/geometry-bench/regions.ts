// Region bench (docs/leafer-migration.md, phase 2 step 5): the areas the region tools work on, scored against Clipper.
//   npx tsx regions.ts            (CASE="name" runs one case, VERBOSE=1 prints every region)
//
// Two tests:
// 1. Paper.js divide (each piece split into its intersection with the next shape and the difference, which is what
//    divide does) against the same split done with Clipper on finely sampled curves. Closed shapes only: divide
//    closes open paths, and splits by fill, so a path that crosses itself stays one piece.
// 2. geometry.ts regions() (the arrangement of the outlines, traced into closed areas) against Clipper: every outline
//    is stroked very thinly and the strokes are united; the holes of that union are the closed areas (with any
//    islands inside them taken out), grown back by the stroke's half-width. Open paths and self-crossing paths
//    included.
import ClipperLib from 'clipper-lib'
import paper from 'paper'
import * as G from '../../apps/web/src/leafer/vector/geometry.ts'

paper.setup(new paper.Size(1, 1))

// ---- shapes (absolute M/L/C/Z) ----
const K = 0.5522847498
function circle(cx: number, cy: number, r: number, ccw = false) {
  const k = r * K
  const d = `M${cx + r} ${cy} C${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} C${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} C${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} C${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} Z`
  if (!ccw) return d
  const p = new paper.Path(d)
  p.reverse()
  return p.pathData
}
const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`
const line = (x0: number, y0: number, x1: number, y1: number) => `M${x0} ${y0} L${x1} ${y1}`
function star(cx: number, cy: number, r1: number, r2: number, n: number) {
  const pts: string[] = []
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2
    const r = i % 2 ? r2 : r1
    pts.push(`${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`)
  }
  return 'M' + pts.join(' L') + ' Z'
}
function pentagram(cx: number, cy: number, r: number) {
  const pts: string[] = []
  for (let i = 0; i < 5; i++) {
    const a = (Math.PI * 2 * ((i * 2) % 5)) / 5 - Math.PI / 2
    pts.push(`${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`)
  }
  return 'M' + pts.join(' L') + ' Z'
}
let seed = 11
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
function blob(cx: number, cy: number, r: number, n: number) {
  const pts: number[][] = []
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n
    const rr = r * (0.6 + 0.8 * rnd())
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)])
  }
  let d = `M${pts[0][0]} ${pts[0][1]}`
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n]
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6} ${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6} ${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]} ${p2[1]}`
  }
  return d + ' Z'
}
/** An open wavy stroke across a box. */
function wave(x0: number, y0: number, x1: number, y1: number, amp: number) {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2
  const nx = -(y1 - y0), ny = x1 - x0, l = Math.hypot(nx, ny)
  return `M${x0} ${y0} C${mx + (nx / l) * amp} ${my + (ny / l) * amp} ${mx - (nx / l) * amp} ${my - (ny / l) * amp} ${x1} ${y1}`
}

type Src = G.RegionSource
const F = (d: string, evenOdd = false): Src => ({ d, filled: true, evenOdd })
const O = (d: string): Src => ({ d })
/** name, sources, regions expected (when known by hand) */
const CASES: [string, Src[], number?][] = [
  ['two circles overlapping', [F(circle(0, 0, 100)), F(circle(80, 0, 100))], 3],
  ['three circles (Venn)', [F(circle(0, 0, 100)), F(circle(100, 0, 100)), F(circle(50, 80, 100))], 7],
  ['rects sharing an edge', [F(rect(0, 0, 100, 100)), F(rect(100, 0, 100, 100))], 2],
  ['rects sharing part of an edge', [F(rect(0, 0, 100, 100)), F(rect(100, 30, 100, 40))], 2],
  ['rects overlapping along an edge', [F(rect(0, 0, 100, 100)), F(rect(50, 0, 100, 100))], 3],
  ['squares touching at a corner', [F(rect(0, 0, 100, 100)), F(rect(100, 100, 100, 100))], 2],
  ['identical circles', [F(circle(0, 0, 100)), F(circle(0, 0, 100))], 1],
  ['identical rects, opposite winding', [F(rect(0, 0, 100, 100)), F('M0 0 L0 100 L100 100 L100 0 Z')], 1],
  ['circles tangent outside', [F(circle(0, 0, 100)), F(circle(200, 0, 100))], 2],
  ['circle tangent inside rect', [F(circle(100, 100, 100)), F(rect(0, 0, 200, 200))], 5],
  ['concentric circles (nested hole)', [F(circle(0, 0, 100)), F(circle(0, 0, 50))], 2],
  ['donut in one path', [F(circle(0, 0, 100) + ' ' + circle(0, 0, 60, true))], 2],
  ['three nested squares', [F(rect(0, 0, 300, 300)), F(rect(50, 50, 200, 200)), F(rect(100, 100, 100, 100))], 3],
  ['square, island inside a ring', [F(rect(0, 0, 300, 300)), F(circle(150, 150, 100) + ' ' + circle(150, 150, 60, true)), F(rect(140, 140, 20, 20))], 4],
  ['self-crossing pentagram', [F(pentagram(0, 0, 100))], 6],
  ['self-crossing pentagram (evenodd)', [F(pentagram(0, 0, 100), true)], 6],
  ['figure eight', [F('M0 0 C100 -100 100 100 0 0 C-100 -100 -100 100 0 0 Z')], 2],
  ['cubic with a loop', [F('M0 0 C200 200 -100 200 100 0 Z'), F(circle(50, 60, 40))]],
  ['star vs star rotated', [F(star(0, 0, 100, 40, 7)), F(star(5, 3, 100, 40, 9))]],
  ['nearly coincident circles (0.01)', [F(circle(0, 0, 100)), F(circle(0.01, 0, 100))], 3],
  ['far from origin (1e5)', [F(circle(1e5, 1e5, 100)), F(circle(1e5 + 80, 1e5, 100))], 3],
  ['tiny shapes (0.01 units)', [F(circle(0, 0, 0.01)), F(circle(0.008, 0, 0.01))], 3],
  // Open paths (strokes): only what they close off counts.
  ['# of four open lines', [O(line(0, 100, 300, 100)), O(line(0, 200, 300, 200)), O(line(100, 0, 100, 300)), O(line(200, 0, 200, 300))], 1],
  ['line across a circle', [F(circle(0, 0, 100)), O(line(-150, 10, 150, -20))], 2],
  ['triangle of lines with overhangs', [O(line(-20, 0, 220, 0)), O(line(-10, -20, 110, 190)), O(line(210, -20, 90, 190))], 1],
  ['open arc closed by a line', [O('M0 0 C0 -130 200 -130 200 0'), O(line(-30, 0, 230, 0))], 1],
  ['open arc, filled (closes itself)', [F('M0 0 C0 -130 200 -130 200 0')], 1],
  ['wave across a rect', [F(rect(0, 0, 300, 200)), O(wave(-20, 100, 320, 100, 150))], 2],
  ['line into a square, dangling', [F(rect(0, 0, 100, 100)), O(line(0, 0, 60, 60))], 1],
  ['line touching a square at a corner', [F(rect(0, 0, 100, 100)), O(line(100, 100, 200, 0)), O(line(200, 0, 100, 0))], 2],
  ['two open strokes making a lens', [O('M0 0 C50 -60 150 -60 200 0'), O('M0 0 C50 60 150 60 200 0')], 1],
  ['pencil loop crossing itself', [O('M0 0 C200 0 200 200 100 200 C0 200 0 100 200 -50')], 1],
  ['random blobs A', [F(blob(0, 0, 100, 9)), F(blob(40, 20, 100, 11))]],
  ['random blobs B', [F(blob(0, 0, 100, 13)), F(blob(-30, 10, 90, 7)), F(blob(30, -20, 80, 9))]],
  ['random blobs C', [F(blob(0, 0, 100, 17)), F(blob(10, -10, 100, 17))]],
]
for (let i = 0; i < 60; i++) {
  const n = 2 + Math.floor(rnd() * 3)
  const srcs: Src[] = []
  for (let k = 0; k < n; k++) {
    const r = rnd()
    if (r < 0.55) srcs.push(F(blob(rnd() * 120 - 60, rnd() * 120 - 60, 40 + rnd() * 70, 3 + Math.floor(rnd() * 10)), rnd() < 0.2))
    else if (r < 0.75) srcs.push(F(rect(Math.round(rnd() * 100 - 80), Math.round(rnd() * 100 - 80), Math.round(30 + rnd() * 100), Math.round(30 + rnd() * 100))))
    else srcs.push(O(wave(rnd() * 200 - 150, rnd() * 200 - 100, rnd() * 200 - 50, rnd() * 200 - 100, rnd() * 160 - 80)))
  }
  CASES.push([`fuzz ${i}`, srcs])
}
{
  const cs: Src[] = []
  for (let i = 0; i < 20; i++) cs.push(F(circle(rnd() * 300, rnd() * 300, 20 + rnd() * 60)))
  CASES.push(['20 overlapping circles', cs])
}

// ---- sampling and Clipper ----
interface Poly {
  pts: [number, number][]
  closed: boolean
}
function sample(d: string, steps = 256, closeOpen = false): Poly[] {
  const out: Poly[] = []
  for (const c of G.parse(d)) {
    const ns = c.nodes
    if (!ns.length) continue
    const pts: [number, number][] = [[ns[0].x, ns[0].y]]
    const seg = (a: G.VNode, b: G.VNode) => {
      const x1 = a.x + a.ox, y1 = a.y + a.oy, x2 = b.x + b.ix, y2 = b.y + b.iy
      const straight = !a.ox && !a.oy && !b.ix && !b.iy
      for (let s = 1; s <= (straight ? 1 : steps); s++) {
        const t = s / (straight ? 1 : steps), u = 1 - t
        pts.push([u * u * u * a.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * b.x, u * u * u * a.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * b.y])
      }
    }
    for (let i = 1; i < ns.length; i++) seg(ns[i - 1], ns[i])
    if (c.closed) seg(ns[ns.length - 1], ns[0])
    if (c.closed) pts.pop()
    out.push({ pts, closed: c.closed || closeOpen })
  }
  return out
}
type CPath = { X: number; Y: number }[]
const toCl = (ps: Poly[], S: number): CPath[] => ps.map((p) => p.pts.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })))
const CT = ClipperLib.ClipType
const NZ = ClipperLib.PolyFillType.pftNonZero
const EO = ClipperLib.PolyFillType.pftEvenOdd
function clip(type: number, a: CPath[], b: CPath[] | null, fa = NZ, fb = NZ): CPath[] {
  const c = new ClipperLib.Clipper()
  c.AddPaths(a, ClipperLib.PolyType.ptSubject, true)
  if (b) c.AddPaths(b, ClipperLib.PolyType.ptClip, true)
  const sol = new ClipperLib.Paths()
  c.Execute(type, sol, fa, fb)
  return sol
}
const area = (ps: CPath[]) => Math.abs(ps.reduce((s, p) => s + ClipperLib.Clipper.Area(p), 0))
const xorArea = (a: CPath[], b: CPath[]) => area(clip(CT.ctXor, a, b))
/** A source's fill as Clipper polygons. */
const fillOf = (s: Src, S: number) => clip(CT.ctUnion, toCl(sample(s.d, 256, true), S), null, s.evenOdd ? EO : NZ)
const regionOf = (d: string, S: number) => clip(CT.ctUnion, toCl(sample(d), S), null)

/** Test 2's reference: the holes of the thinly stroked outlines, islands taken out, grown back. */
function referenceRegions(srcs: Src[], S: number, extent: number): CPath[][] {
  const delta = extent * 2e-6 * S
  const co = new ClipperLib.ClipperOffset(4, 0.25)
  for (const s of srcs) {
    // A filled open part is closed by a straight line.
    for (const p of sample(s.d, 256, !!s.filled)) {
      const cp = toCl([p], S)
      co.AddPaths(cp, ClipperLib.JoinType.jtMiter, p.closed ? ClipperLib.EndType.etClosedLine : ClipperLib.EndType.etOpenButt)
    }
  }
  const strokes = new ClipperLib.Paths()
  co.Execute(strokes, delta)
  const tree = new ClipperLib.PolyTree()
  const c = new ClipperLib.Clipper()
  c.AddPaths(strokes, ClipperLib.PolyType.ptSubject, true)
  c.Execute(CT.ctUnion, tree, NZ, NZ)
  const out: CPath[][] = []
  const walk = (node: any) => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) {
        const islands = ch.Childs().map((k: any) => k.Contour())
        let reg = clip(CT.ctDifference, [ch.Contour()], islands.length ? islands : null)
        const grow = new ClipperLib.ClipperOffset(10, 0.25)
        grow.AddPaths(reg, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon)
        const grown = new ClipperLib.Paths()
        grow.Execute(grown, delta)
        reg = clip(CT.ctUnion, grown, null)
        out.push(reg)
      }
      walk(ch)
    }
  }
  walk(tree)
  return out
}

// ---- test 1: divide ----
const leaves = (item: paper.Item): paper.Path[] => (item instanceof paper.Path ? [item] : (item.children ?? []).flatMap(leaves))
function prep(s: Src): paper.PathItem {
  let item: paper.PathItem = new paper.CompoundPath({ pathData: s.d, insert: false, fillRule: s.evenOdd ? 'evenodd' : 'nonzero' })
  for (const p of leaves(item)) p.closed = true
  if (s.evenOdd) {
    item = (item as any).resolveCrossings().reorient(false, true)
    item.fillRule = 'nonzero'
  }
  return item
}
const empty = (item: paper.PathItem) => !item.pathData || leaves(item).every((p) => Math.abs(p.area) < 1e-9)
function paperDivide(srcs: Src[]): string[] {
  let pieces: paper.PathItem[] = []
  let seen: paper.PathItem | null = null
  for (const s of srcs) {
    const b = prep(s)
    const next: paper.PathItem[] = []
    for (const r of pieces) next.push(r.intersect(b, { insert: false }), r.subtract(b, { insert: false }))
    next.push(seen ? b.subtract(seen, { insert: false }) : b)
    seen = seen ? seen.unite(b, { insert: false }) : b
    pieces = next.filter((p) => !empty(p))
  }
  return pieces.map((p) => p.pathData)
}
function clipperDivide(srcs: Src[], S: number): CPath[][] {
  let pieces: CPath[][] = []
  let seen: CPath[] | null = null
  for (const s of srcs) {
    const b = fillOf(s, S)
    const next: CPath[][] = []
    for (const r of pieces) next.push(clip(CT.ctIntersection, r, b), clip(CT.ctDifference, r, b))
    next.push(seen ? clip(CT.ctDifference, b, seen) : b)
    seen = seen ? clip(CT.ctUnion, seen, b) : b
    pieces = next.filter((p) => area(p) > 0)
  }
  return pieces
}

/** Every reference piece matched by a piece of ours (XOR under `tol` of its area, after a small floor), and nothing
 *  left over. */
function compare(ours: CPath[][], ref: CPath[][], minArea: number, tol: number) {
  // Sampling error is about the same size for every region, so tiny slivers get a floor.
  const floor = minArea * 0.2
  const A = ours.filter((p) => area(p) > minArea)
  const R = ref.filter((p) => area(p) > minArea)
  const used = new Set<number>()
  let worst = 0
  let missed = 0
  const box = (p: CPath[]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const q of p) for (const { X, Y } of q) (x0 = Math.min(x0, X)), (y0 = Math.min(y0, Y)), (x1 = Math.max(x1, X)), (y1 = Math.max(y1, Y))
    return [x0, y0, x1, y1]
  }
  const boxes = A.map(box)
  for (const r of R) {
    let best = Infinity
    let bi = -1
    const rb = box(r)
    A.forEach((a, i) => {
      const ab = boxes[i]
      if (used.has(i) || ab[0] > rb[2] || ab[2] < rb[0] || ab[1] > rb[3] || ab[3] < rb[1]) return
      const e = Math.max(0, xorArea(a, r) - floor) / area(r)
      if (e < best) (best = e), (bi = i)
    })
    if (best <= tol) used.add(bi)
    else missed++
    worst = Math.max(worst, Math.min(best, 1))
  }
  return { ok: !missed && A.length === R.length, ours: A.length, ref: R.length, missed, extra: A.length - used.size, worst }
}

const only = process.env.CASE
let count = 0
let bad1 = 0, n1 = 0, bad2 = 0, ms1 = 0, ms2 = 0
for (const [name, srcs, expected] of CASES) {
  if (only && name !== only) continue
  count++
  let box: paper.Rectangle | null = null
  for (const s of srcs) {
    const b = new paper.CompoundPath({ pathData: s.d, insert: false }).bounds
    box = box ? box.unite(b) : b
  }
  const extent = Math.max(box!.width, box!.height)
  const maxAbs = Math.max(Math.abs(box!.left), Math.abs(box!.right), Math.abs(box!.top), Math.abs(box!.bottom))
  const S = 1e8 / maxAbs
  const minArea = (extent * S) ** 2 * 1e-6
  const TOL = 0.005

  // 1. divide (closed shapes only)
  let r1 = '-'
  if (srcs.every((s) => s.filled)) {
    n1++
    const t0 = performance.now()
    let ds: string[] = []
    let err = ''
    try {
      ds = paperDivide(srcs)
    } catch (e) {
      err = (e as Error).message
    }
    ms1 += performance.now() - t0
    const c = err ? null : compare(ds.map((d) => regionOf(d, S)), clipperDivide(srcs, S), minArea, TOL)
    if (!c?.ok) bad1++
    r1 = err ? `THROW ${err.slice(0, 30)}` : c!.ok ? `ok (${c!.ref})` : `WRONG ${c!.ours}/${c!.ref}, worst ${(c!.worst * 100).toFixed(2)}%`
  }

  // 2. regions()
  const t0 = performance.now()
  let rs: G.Region[] = []
  let err = ''
  try {
    rs = G.regions(srcs)
  } catch (e) {
    err = (e as Error).message + (process.env.VERBOSE ? (e as Error).stack : '')
  }
  const ms = performance.now() - t0
  ms2 += ms
  const ref = referenceRegions(srcs, S, extent)
  const c = err ? null : compare(rs.map((r) => regionOf(r.d, S)), ref, minArea, TOL)
  const wrongCount = expected !== undefined && c && c.ref !== expected
  if (!c?.ok || wrongCount) bad2++
  const r2 = err ? `THROW ${err.slice(0, 60)}` : c!.ok && !wrongCount ? `ok (${c!.ref})` : `WRONG ours ${c!.ours} / ref ${c!.ref}${expected !== undefined ? ` / expected ${expected}` : ''}, missed ${c!.missed}, worst ${(c!.worst * 100).toFixed(2)}%`
  console.log(`  ${name.padEnd(40)} divide: ${r1.padEnd(34)} regions: ${r2} ${ms.toFixed(1)} ms`)
  if (process.env.VERBOSE) for (const r of rs) console.log('   ', r.area.toFixed(2), JSON.stringify(r.covered), JSON.stringify(r.edges), r.d.slice(0, 80))
}

console.log(`\nTest 1, Paper.js divide vs Clipper: ${n1 - bad1}/${n1} right, ${ms1.toFixed(0)} ms in all`)
console.log(`Test 2, geometry.regions vs Clipper: ${count - bad2}/${count} right, ${ms2.toFixed(0)} ms in all`)

// Boolean-op bench: Paper.js vs Skia PathOps (pathkit-wasm), scored against Clipper on finely sampled curves.
const paper = require('paper/dist/paper-core.js')
const ClipperLib = require('clipper-lib')
const PathKitInit = require('pathkit-wasm/bin/pathkit.js')
paper.setup(new paper.Size(1, 1))

// ---- shape builders (absolute M/L/C/Z only) ----
const K = 0.5522847498
function circle(cx, cy, r, ccw = false) {
  const k = r * K
  const p = [`M${cx + r} ${cy}`, `C${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r}`, `C${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy}`, `C${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r}`, `C${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy}`, 'Z']
  return ccw ? reverse(p.join(' ')) : p.join(' ')
}
const rect = (x, y, w, h, ccw = false) => (ccw ? `M${x} ${y} L${x} ${y + h} L${x + w} ${y + h} L${x + w} ${y} Z` : `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`)
function star(cx, cy, r1, r2, n) {
  const pts = []
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2, r = i % 2 ? r2 : r1
    pts.push(`${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`)
  }
  return 'M' + pts.join(' L') + ' Z'
}
// A pentagram drawn as one self-crossing path (5 points, every second vertex).
function pentagram(cx, cy, r) {
  const pts = []
  for (let i = 0; i < 5; i++) {
    const a = (Math.PI * 2 * ((i * 2) % 5)) / 5 - Math.PI / 2
    pts.push(`${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`)
  }
  return 'M' + pts.join(' L') + ' Z'
}
function reverse(d) {
  const p = new paper.Path(d)
  p.reverse()
  return p.pathData
}
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
function blob(cx, cy, r, n) {
  // smooth random closed cubic blob
  const pts = []
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n, rr = r * (0.6 + 0.8 * rnd())
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)])
  }
  let d = `M${pts[0][0]} ${pts[0][1]}`
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n]
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += ` C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2[0]} ${p2[1]}`
  }
  return d + ' Z'
}

// [name, A, B, fillRule]
const CASES = [
  ['two circles overlapping', circle(0, 0, 100), circle(80, 0, 100)],
  ['rects sharing an edge', rect(0, 0, 100, 100), rect(100, 0, 100, 100)],
  ['rects sharing part of an edge', rect(0, 0, 100, 100), rect(100, 30, 100, 40)],
  ['squares touching at a corner', rect(0, 0, 100, 100), rect(100, 100, 100, 100)],
  ['identical circles', circle(0, 0, 100), circle(0, 0, 100)],
  ['identical rects, opposite winding', rect(0, 0, 100, 100), rect(0, 0, 100, 100, true)],
  ['circles tangent outside', circle(0, 0, 100), circle(200, 0, 100)],
  ['circle tangent inside rect', circle(100, 100, 100), rect(0, 0, 200, 200)],
  ['concentric circles', circle(0, 0, 100), circle(0, 0, 50)],
  ['nearly coincident circles (1e-6)', circle(0, 0, 100), circle(1e-6, 0, 100)],
  ['nearly coincident circles (0.01)', circle(0, 0, 100), circle(0.01, 0, 100)],
  ['thin sliver', rect(0, 0, 100, 100), rect(0.01, 0, 100, 100)],
  ['donut minus bar', circle(0, 0, 100) + ' ' + circle(0, 0, 60, true), rect(-120, -10, 240, 20)],
  ['self-crossing pentagram (nonzero) vs circle', pentagram(0, 0, 100), circle(0, 0, 50)],
  ['self-crossing pentagram (evenodd) vs circle', pentagram(0, 0, 100), circle(0, 0, 50), 'evenodd'],
  ['star vs star rotated', star(0, 0, 100, 40, 7), star(5, 3, 100, 40, 9)],
  ['far from origin (1e5)', circle(1e5, 1e5, 100), circle(1e5 + 80, 1e5, 100)],
  ['tiny shapes (0.01 units)', circle(0, 0, 0.01), circle(0.008, 0, 0.01)],
  ['random blobs A', blob(0, 0, 100, 9), blob(40, 20, 100, 11)],
  ['random blobs B', blob(0, 0, 100, 13), blob(-30, 10, 90, 7)],
  ['random blobs C', blob(0, 0, 100, 17), blob(10, -10, 100, 17)],
]
// Stress: 40 overlapping circles in one compound A vs 40 in B.
{
  const a = [], b = []
  for (let i = 0; i < 40; i++) {
    a.push(circle(rnd() * 400, rnd() * 400, 20 + rnd() * 60))
    b.push(circle(rnd() * 400, rnd() * 400, 20 + rnd() * 60))
  }
  CASES.push(['40 vs 40 overlapping circles', a.join(' '), b.join(' ')])
}

// Harder: a shared curved edge, zero-length segments, self-looping cubics, and random fuzz.
{
  const k = 100 * K
  const halfDisc = `M100 0 C100 ${k} ${k} 100 0 100 C${-k} 100 -100 ${k} -100 0 Z` // lower half of circle(0,0,100), same arcs
  CASES.push(['half disc sharing arcs with circle', circle(0, 0, 100), halfDisc])
  CASES.push(['quarter arcs shared, shifted copy', halfDisc, `M100 0 C100 ${k} ${k} 100 0 100 L0 0 Z`])
  CASES.push(['zero-length segments', 'M0 0 L0 0 L100 0 L100 0 L100 100 L0 100 Z', circle(100, 50, 40)])
  CASES.push(['cubic with a loop', 'M0 0 C200 200 -100 200 100 0 Z', circle(50, 60, 40)])
  CASES.push(['cubic cusp', 'M0 0 C100 100 0 100 100 0 L100 120 L0 120 Z', rect(20, 40, 60, 100)])
  CASES.push(['collinear overlapping edges', rect(0, 0, 100, 100) + ' ' + rect(50, 0, 100, 100), rect(25, -20, 50, 40)])
  CASES.push(['collinear edges, three parts', rect(0, 0, 100, 100) + ' ' + rect(100, 0, 100, 100) + ' ' + rect(50, 50, 100, 100), circle(100, 100, 60)])
  for (let i = 0; i < 300; i++) {
    const n1 = 3 + Math.floor(rnd() * 12), n2 = 3 + Math.floor(rnd() * 12)
    const A = rnd() < 0.3 ? blob(0, 0, 100, n1) + ' ' + blob(rnd() * 60 - 30, rnd() * 60 - 30, 40, n2) : blob(0, 0, 100, n1)
    let B = blob(rnd() * 120 - 60, rnd() * 120 - 60, 50 + rnd() * 80, n2)
    if (rnd() < 0.2) B = rect(Math.round(rnd() * 100 - 50), Math.round(rnd() * 100 - 50), Math.round(20 + rnd() * 100), Math.round(20 + rnd() * 100))
    CASES.push([`fuzz ${i}`, A, B, rnd() < 0.25 ? 'evenodd' : undefined])
  }
}
const OPS = ['unite', 'subtract', 'intersect', 'exclude']

// ---- SVG path → polylines (M L H V C S Q T Z, abs and rel) ----
function flatten(d, steps = 96) {
  const toks = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) || []
  const out = []
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, cur = null, lcx = 0, lcy = 0, lqx = 0, lqy = 0, prev = ''
  const num = () => parseFloat(toks[i++])
  const isNum = () => i < toks.length && !/[a-zA-Z]/.test(toks[i])
  const cubic = (x1, y1, x2, y2, x3, y3) => {
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, u = 1 - t
      cur.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3])
    }
    lcx = x2; lcy = y2; x = x3; y = y3
  }
  while (i < toks.length) {
    if (!isNum()) cmd = toks[i++]
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase()
    const ox = rel ? x : 0, oy = rel ? y : 0
    if (C === 'Z') { if (cur && cur.length > 2) out.push(cur); cur = null; x = sx; y = sy; prev = 'Z'; continue }
    if (C === 'M') { if (cur && cur.length > 2) out.push(cur); x = num() + ox; y = num() + oy; sx = x; sy = y; cur = [[x, y]]; cmd = rel ? 'l' : 'L'; prev = 'M'; continue }
    if (!cur) cur = [[x, y]]
    if (C === 'L') { x = num() + ox; y = num() + oy; cur.push([x, y]) }
    else if (C === 'H') { x = num() + ox; cur.push([x, y]) }
    else if (C === 'V') { y = num() + oy; cur.push([x, y]) }
    else if (C === 'C') { const a = [num() + ox, num() + oy, num() + ox, num() + oy, num() + ox, num() + oy]; cubic(...a) }
    else if (C === 'S') { const r1 = /[CS]/.test(prev) ? [2 * x - lcx, 2 * y - lcy] : [x, y]; const a = [num() + ox, num() + oy, num() + ox, num() + oy]; cubic(r1[0], r1[1], ...a) }
    else if (C === 'Q' || C === 'T') {
      let qx, qy
      if (C === 'Q') { qx = num() + ox; qy = num() + oy } else { qx = /[QT]/.test(prev) ? 2 * x - lqx : x; qy = /[QT]/.test(prev) ? 2 * y - lqy : y }
      const ex = num() + ox, ey = num() + oy
      lqx = qx; lqy = qy
      const x0 = x, y0 = y
      cubic(x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey)
    } else throw new Error('unsupported command ' + cmd)
    prev = C
  }
  if (cur && cur.length > 2) out.push(cur)
  return out
}

// ---- Clipper reference (integer coords) ----
function scaleFor(...ds) {
  let m = 1
  for (const d of ds) for (const poly of flatten(d, 4)) for (const [x, y] of poly) m = Math.max(m, Math.abs(x), Math.abs(y))
  return 1e8 / m // keep ints well inside 2^53 with headroom
}
const toCl = (polys, S) => polys.map((p) => p.map(([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) })))
const PFT = (r) => (r === 'evenodd' ? ClipperLib.PolyFillType.pftEvenOdd : ClipperLib.PolyFillType.pftNonZero)
function clip(type, a, b, fa, fb) {
  const c = new ClipperLib.Clipper()
  c.AddPaths(a, ClipperLib.PolyType.ptSubject, true)
  if (b) c.AddPaths(b, ClipperLib.PolyType.ptClip, true)
  const sol = new ClipperLib.Paths()
  c.Execute(type, sol, fa, fb)
  return sol
}
const area = (paths) => paths.reduce((s, p) => s + ClipperLib.Clipper.Area(p), 0)
const CT = ClipperLib.ClipType
function reference(op, A, B, rule, S) {
  const a = toCl(flatten(A), S), b = toCl(flatten(B), S), f = PFT(rule)
  if (op === 'unite') return clip(CT.ctUnion, a, b, f, f)
  if (op === 'subtract') return clip(CT.ctDifference, a, b, f, f)
  if (op === 'intersect') return clip(CT.ctIntersection, a, b, f, f)
  return clip(CT.ctXor, a, b, f, f)
}
/** How far a result is from the reference: area of their XOR, relative to the inputs' area. */
function score(resultD, resultRule, ref, A, B, rule, S) {
  const res = clip(CT.ctUnion, toCl(flatten(resultD), S), null, PFT(resultRule), PFT(resultRule))
  const diff = Math.abs(area(clip(CT.ctXor, res, ref, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero)))
  const scale = Math.abs(area(clip(CT.ctUnion, toCl(flatten(A), S), toCl(flatten(B), S), PFT(rule), PFT(rule))))
  return diff / scale
}

// ---- engines ----
// The same preparation as apps/web/src/leafer/vector/geometry.ts (keep them in step): open parts are closed, even-odd
// paths are turned into equivalent non-zero ones (Paper.js gets self-crossing even-odd paths wrong), and parts that all
// wind the same way are merged one at a time first (Paper.js loses a part when two overlap along a straight edge: the
// 'collinear overlapping edges' case). PREP=raw runs plain Paper.js.
const leaves = (item) => (item instanceof paper.Path ? [item] : (item.children || []).flatMap(leaves))
function prep(d, rule) {
  let item = new paper.CompoundPath({ pathData: d, insert: false, fillRule: rule || 'nonzero' })
  if (process.env.PREP === 'raw') {
    if (rule !== 'evenodd') return item
    const r = item.resolveCrossings().reorient(false, true)
    r.fillRule = 'nonzero'
    return r
  }
  for (const p of leaves(item)) p.closed = true
  if (rule === 'evenodd') {
    item = item.resolveCrossings().reorient(false, true)
    item.fillRule = 'nonzero'
  }
  const parts = leaves(item)
  if (parts.length < 2 || parts.some((p) => p.clockwise !== parts[0].clockwise)) return item
  let acc = parts[0]
  for (const p of parts.slice(1)) acc = acc.unite(p, { insert: false })
  return acc
}
function paperOp(op, A, B, rule) {
  const a = prep(A, rule)
  const b = prep(B, rule)
  const r = a[op](b, { insert: false })
  return { d: r.pathData || '', rule: r.fillRule || 'nonzero' }
}
let PK
function pkOp(op, A, B, rule) {
  const a = PK.FromSVGString(A), b = PK.FromSVGString(B)
  const ft = rule === 'evenodd' ? PK.FillType.EVENODD : PK.FillType.WINDING
  a.setFillType(ft); b.setFillType(ft)
  const o = { unite: PK.PathOp.UNION, subtract: PK.PathOp.DIFFERENCE, intersect: PK.PathOp.INTERSECT, exclude: PK.PathOp.XOR }[op]
  const r = PK.MakeFromOp(a, b, o)
  a.delete(); b.delete()
  if (!r) return { d: null, rule: 'nonzero', failed: true }
  const d = r.toSVGString(), fr = r.getFillTypeString()
  r.delete()
  return { d, rule: fr === 'evenodd' ? 'evenodd' : 'nonzero' }
}

if (process.env.CASE) { const c = CASES.find((x) => x[0] === process.env.CASE); CASES.length = 0; CASES.push(c) }
const TOL = 0.002 // 0.2% of the inputs' area (sampling error is far below this)
PathKitInit({ wasmBinary: require('fs').readFileSync(require.resolve('pathkit-wasm/bin/pathkit.wasm')) }).then((pk) => {
  PK = pk
  const rows = []
  const totals = { paper: { bad: 0, ms: 0 }, pathkit: { bad: 0, ms: 0 } }
  for (const [name, A, B, rule] of CASES) {
    const S = scaleFor(A, B)
    for (const op of OPS) {
      const ref = reference(op, A, B, rule, S)
      const row = { name, op }
      for (const [eng, fn] of [['paper', paperOp], ['pathkit', pkOp]]) {
        let res, err = null
        const t0 = performance.now()
        try { for (let k = 0; k < 3; k++) res = fn(op, A, B, rule) } catch (e) { err = e.message }
        const ms = (performance.now() - t0) / 3
        totals[eng].ms += ms
        let s = NaN
        if (!err && res && !res.failed) s = score(res.d || 'M0 0', res.rule, ref, A, B, rule, S)
        const ok = !err && !res?.failed && s <= TOL
        if (!ok) totals[eng].bad++
        row[eng] = ok ? 'ok' : err ? 'THROW ' + err.slice(0, 40) : res?.failed ? 'FAILED' : 'WRONG ' + (s * 100).toFixed(2) + '%'
        row[eng + 'Ms'] = ms.toFixed(2)
        if (process.env.CASE) console.log(eng, op, 'score', s, 'len', res && res.d && res.d.length)
      }
      rows.push(row)
    }
  }
  const bad = rows.filter((r) => r.paper !== 'ok' || r.pathkit !== 'ok')
  console.log(`${rows.length} operations (${CASES.length} cases x 4 ops)`)
  console.log('Paper.js  wrong/failed:', totals.paper.bad, ' total ms:', totals.paper.ms.toFixed(1))
  console.log('PathKit   wrong/failed:', totals.pathkit.bad, ' total ms:', totals.pathkit.ms.toFixed(1))
  console.log('\nCases where either engine was off:')
  for (const r of bad.slice(0, 40)) console.log(`  ${r.name.padEnd(46)} ${r.op.padEnd(9)} paper: ${r.paper.padEnd(14)} pathkit: ${r.pathkit}`)
  const slow = rows.filter((r) => r.name.startsWith('40 vs 40'))
  console.log('\nStress case timing (ms):', slow.map((r) => `${r.op} paper ${r.paperMs} / pathkit ${r.pathkitMs}`).join('; '))
})

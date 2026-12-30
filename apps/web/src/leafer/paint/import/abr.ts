/** Photoshop brushes (.abr; docs/brush-engine.md). Versions 1 and 2 are a list of computed (round) and sampled (image)
 *  tips. Versions 6 to 10 are 8BIM sections: `samp` the sampled tips (by a UUID), `patt` patterns (the grain), and
 *  `desc` an action descriptor with each preset's settings: the tip (diameter, angle, roundness, spacing, hardness),
 *  shape dynamics (size, angle and roundness jitter and what controls them), scattering, texture, and transfer
 *  (opacity and flow). Settings with no counterpart here are named in the brush's notes. */
import { flip, squareGrain, squareShape, unpackRows, type Imported, type ImportedBrush } from './images'
import type { Gray } from '../brushImages'
import { GRAIN_PX, type BrushStyle } from '../brush'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const deg = (d: number) => (d * Math.PI) / 180

/** A big-endian reader. */
class Reader {
  v: DataView
  constructor(
    readonly buf: ArrayBuffer,
    public at = 0,
  ) {
    this.v = new DataView(buf)
  }
  get left() {
    return this.buf.byteLength - this.at
  }
  u8() {
    return this.v.getUint8(this.at++)
  }
  u16() {
    const x = this.v.getUint16(this.at)
    this.at += 2
    return x
  }
  i16() {
    const x = this.v.getInt16(this.at)
    this.at += 2
    return x
  }
  u32() {
    const x = this.v.getUint32(this.at)
    this.at += 4
    return x
  }
  i32() {
    const x = this.v.getInt32(this.at)
    this.at += 4
    return x
  }
  f64() {
    const x = this.v.getFloat64(this.at)
    this.at += 8
    return x
  }
  bytes(n: number) {
    const b = new Uint8Array(this.buf, this.at, n)
    this.at += n
    return b
  }
  ascii(n: number) {
    return String.fromCharCode(...this.bytes(n))
  }
  /** A UTF-16 string with its length in characters first (the trailing zero dropped). */
  unicode() {
    const n = this.u32()
    let s = ''
    for (let i = 0; i < n; i++) s += String.fromCharCode(this.u16())
    return s.replace(/\0+$/, '')
  }
  pascal() {
    return this.ascii(this.u8())
  }
  /** A descriptor key: a length, or 0 and four letters. */
  key() {
    const n = this.u32()
    return this.ascii(n || 4)
  }
}

// -- Descriptors -------------------------------------------------------------------------------------------------

type Desc = { [k: string]: DescValue }
type DescValue = number | boolean | string | Desc | DescValue[] | { unit: string; value: number } | { type: string; value: string } | null

function descriptor(r: Reader, depth = 0): Desc {
  if (depth > 32) throw new Error('The brush settings nest too deep')
  r.unicode() // name
  r.key() // class
  const n = r.u32()
  const out: Desc = {}
  for (let i = 0; i < n; i++) {
    const k = r.key()
    out[k] = item(r, r.ascii(4), depth)
  }
  return out
}

function item(r: Reader, type: string, depth: number): DescValue {
  switch (type) {
    case 'Objc':
    case 'GlbO':
      return descriptor(r, depth + 1)
    case 'VlLs': {
      const n = r.u32()
      const list: DescValue[] = []
      for (let i = 0; i < n; i++) list.push(item(r, r.ascii(4), depth + 1))
      return list
    }
    case 'doub':
      return r.f64()
    case 'UntF':
      return { unit: r.ascii(4), value: r.f64() }
    case 'UnFl': {
      const unit = r.ascii(4)
      const n = r.u32()
      const vals: DescValue[] = []
      for (let i = 0; i < n; i++) vals.push({ unit, value: r.f64() })
      return vals
    }
    case 'TEXT':
      return r.unicode()
    case 'enum':
      return { type: r.key(), value: r.key() }
    case 'long':
      return r.i32()
    case 'comp':
      r.at += 8
      return 0
    case 'bool':
      return r.u8() !== 0
    case 'type':
    case 'GlbC':
      r.unicode()
      return r.key()
    case 'alis':
    case 'tdta':
      r.at += r.u32()
      return null
    case 'obj ': {
      const n = r.u32()
      for (let i = 0; i < n; i++) {
        const t = r.ascii(4)
        if (t === 'prop') (r.unicode(), r.key(), r.key())
        else if (t === 'Clss') (r.unicode(), r.key())
        else if (t === 'Enmr') (r.unicode(), r.key(), r.key(), r.key())
        else if (t === 'rele') (r.unicode(), r.key(), r.u32())
        else if (t === 'Idnt' || t === 'indx') r.u32()
        else if (t === 'name') (r.unicode(), r.key(), r.unicode())
        else throw new Error(`Unknown reference ${t}`)
      }
      return null
    }
    default:
      throw new Error(`The brush settings have a value this can't read (${type})`)
  }
}

const num = (v: DescValue | undefined): number | undefined =>
  typeof v === 'number' ? v : v && typeof v === 'object' && 'value' in v && typeof v.value === 'number' ? v.value : undefined
const obj = (v: DescValue | undefined): Desc | undefined => (v && typeof v === 'object' && !Array.isArray(v) && !('value' in v) ? (v as Desc) : undefined)

/** A dynamics setting: its control (0 off, 1 fade, 2 pen pressure, 3 tilt, 4 wheel, 5 rotation, 6 direction), jitter and
 *  minimum (0..1). */
function dynamics(v: DescValue | undefined) {
  const d = obj(v)
  if (!d) return null
  return { control: num(d.bVTy) ?? 0, jitter: (num(d.jitter) ?? 0) / 100, min: (num(d['Mnm ']) ?? 0) / 100 }
}

// -- Images ------------------------------------------------------------------------------------------------------

/** A sampled tip's or pattern channel's pixels: bounds, depth, compression, data (8 bits kept). */
function bitmap(r: Reader, top: number, left: number, bottom: number, right: number, depth: number, compression: number): Gray {
  const w = right - left
  const h = bottom - top
  if (w <= 0 || h <= 0 || w > 8192 || h > 8192) throw new Error('A brush tip has a size this cannot read')
  const bpp = Math.max(1, depth >> 3)
  let data: Uint8Array
  if (compression === 1) {
    const u = unpackRows(r.v, r.at, w * bpp, h)
    r.at = u.end
    data = u.data
  } else data = r.bytes(w * h * bpp).slice()
  if (bpp > 1) {
    // 16-bit: the high byte of each sample.
    const d8 = new Uint8Array(w * h)
    for (let i = 0; i < d8.length; i++) d8[i] = data[i * bpp]
    data = d8
  }
  return { w, h, data }
}

/** The `samp` section: each tip by its UUID. */
function samples(r: Reader, end: number, subversion: number): Map<string, Gray> {
  const out = new Map<string, Gray>()
  while (r.at + 4 <= end) {
    const len = r.u32()
    const start = r.at
    let next = start + len
    while ((next - start) % 4) next++
    try {
      const id = new Reader(r.buf, r.at).pascal()
      r.at = start + (subversion === 1 ? 47 : 301)
      const top = r.i32()
      const left = r.i32()
      const bottom = r.i32()
      const right = r.i32()
      const depth = r.i16()
      const compression = r.u8()
      out.set(id, bitmap(r, top, left, bottom, right, depth, compression))
    } catch {
      /* a tip this cannot read: its brush gets the round shape */
    }
    r.at = next
  }
  return out
}

/** The `patt` section: each pattern by its id, as grey. */
function patterns(r: Reader, end: number): Map<string, { gray: Gray; w: number; square?: Gray }> {
  const out = new Map<string, { gray: Gray; w: number; square?: Gray }>()
  while (r.at + 4 <= end) {
    const len = r.u32()
    const start = r.at
    let next = start + len
    while ((next - start) % 4) next++
    try {
      r.u32() // version
      const mode = r.u32()
      r.i16() // height
      r.i16() // width
      r.unicode() // name
      const id = r.pascal()
      if (mode === 2) r.at += 256 * 3
      // The virtual memory array list.
      r.u32() // version
      r.u32() // length
      r.at += 16 // bounds
      const channels = r.u32()
      const planes: Gray[] = []
      for (let c = 0; c < channels + 2 && r.at < next; c++) {
        const written = r.u32()
        if (!written) continue
        const clen = r.u32()
        if (!clen) continue
        const cend = r.at + clen
        r.u32() // depth
        const top = r.i32()
        const left = r.i32()
        const bottom = r.i32()
        const right = r.i32()
        const depth = r.i16()
        const compression = r.u8()
        if (c < channels) planes.push(bitmap(r, top, left, bottom, right, depth, compression))
        r.at = cend
      }
      const first = planes[0]
      if (first) {
        // RGB to grey by luminance; grey (and others) by their first channel.
        let data = first.data
        if (mode === 3 && planes.length >= 3) {
          data = new Uint8Array(first.data.length)
          for (let i = 0; i < data.length; i++) data[i] = Math.round(planes[0].data[i] * 0.299 + planes[1].data[i] * 0.587 + planes[2].data[i] * 0.114)
        }
        out.set(id, { gray: { w: first.w, h: first.h, data }, w: first.w })
      }
    } catch {
      /* a pattern this cannot read: its brushes go without the grain */
    }
    r.at = next
  }
  return out
}

// -- Presets -----------------------------------------------------------------------------------------------------

/** Each tip squared once per flip (presets often share one). */
const squared = new WeakMap<Gray, Map<string, Gray>>()
function squaredTip(g: Gray, x: boolean, y: boolean) {
  let m = squared.get(g)
  if (!m) squared.set(g, (m = new Map()))
  const k = `${x}${y}`
  if (!m.has(k)) m.set(k, squareShape(flip(g, x, y)))
  return m.get(k)!
}

function preset(d: Desc, tips: Map<string, Gray>, patts: Map<string, { gray: Gray; w: number; square?: Gray }>): ImportedBrush | null {
  const tip = obj(d.Brsh)
  if (!tip) return null
  const s: Partial<BrushStyle> = { streamline: d.smoothing === true ? 0.3 : 0.1, pressureSize: 0, pressureOpacity: 0 }
  const notes: string[] = []
  s.size = clamp(Math.round(num(tip.Dmtr) ?? 30), 1, 1000)
  s.angle = -deg(num(tip.Angl) ?? 0)
  s.roundness = clamp((num(tip.Rndn) ?? 100) / 100, 0.05, 1)
  s.spacing = tip.Intr === false ? 0.02 : clamp((num(tip.Spcn) ?? 25) / 100, 0.01, 10)
  let shape: Gray | undefined
  const sampled = typeof tip.sampledData === 'string' ? tip.sampledData : undefined
  if (sampled) {
    const g = tips.get(sampled)
    if (g) shape = squaredTip(g, tip.flipX === true || d.flipX === true, tip.flipY === true || d.flipY === true)
    else notes.push('Its tip image was not in the file: the round shape stands in')
  } else s.hardness = clamp((num(tip.Hrdn) ?? 100) / 100, 0, 1)
  if (d.useTipDynamics === true) {
    const size = dynamics(d.szVr)
    if (size) {
      if (size.control === 2) s.pressureSize = 1
      if (size.control === 3) s.tiltSize = 1
      s.minSize = clamp((num(d.minimumDiameter) ?? 0) / 100, 0.01, 1)
      s.jitterSize = clamp(size.jitter, 0, 1)
    }
    const angle = dynamics(d.angleDynamics)
    if (angle) {
      s.scatter = clamp(angle.jitter, 0, 1)
      if (angle.control === 6) s.rotation = 1
      if (angle.control === 3 || angle.control === 5) s.azimuth = true
    }
    if ((dynamics(d.roundnessDynamics)?.jitter ?? 0) > 0) notes.push('Roundness jitter')
  }
  if (d.useScatter === true) {
    const sc = dynamics(d.scatterDynamics)
    if (sc) s.jitter = clamp(sc.jitter, 0, 10)
    s.count = clamp(Math.round(num(d['Cnt ']) ?? 1), 1, 16)
    s.countJitter = clamp(dynamics(d.countDynamics)?.jitter ?? 0, 0, 1)
  }
  let grain: Gray | undefined
  if (d.useTexture === true) {
    const t = obj(d.Txtr)
    const id = t && typeof t.Idnt === 'string' ? t.Idnt : undefined
    const p = id ? patts.get(id) : undefined
    if (p) {
      grain = p.square ??= squareGrain(p.gray)
      s.grainMode = 'texture'
      // The pattern's own size at a scale of 100 %.
      s.grainScale = clamp((((num(d.textureScale) ?? 100) / 100) * p.w) / GRAIN_PX, 0.02, 8)
      s.grainDepth = clamp((num(d.textureDepth) ?? 100) / 100, 0, 1)
      s.grainInvert = d.InvT === true
      s.grainBrightness = clamp((num(d.textureBrightness) ?? 0) / 150, -1, 1)
      s.grainContrast = clamp((num(d.textureContrast) ?? 0) / 100, -1, 1)
      const dj = dynamics(d.textureDepthDynamics)
      if (dj) s.grainDepthJitter = clamp(dj.jitter, 0, 1)
    } else notes.push('Its texture pattern was not in the file')
  }
  if (d.usePaintDynamics === true) {
    const op = dynamics(d.opVr)
    if (op) {
      if (op.control === 2) {
        s.pressureOpacity = 1
        s.minOpacity = op.min
      }
      s.jitterOpacity = clamp(op.jitter, 0, 1)
    }
    const fl = dynamics(d.prVr)
    if (fl?.control === 2) s.pressureFlow = 1
  }
  if (d['Rpt '] === true) s.flow = 0.25
  if (d.useColorDynamics === true) notes.push('Colour dynamics')
  if (obj(d.dualBrush)?.useDualBrush === true) notes.push('Dual brush')
  if (d.Wtdg === true) notes.push('Wet edges')
  if (d.Nose === true) notes.push('Noise')
  if (!shape) s.shape = 'round'
  if (!grain) s.grain = null
  const name = typeof d['Nm  '] === 'string' && d['Nm  '].trim() ? d['Nm  '].trim() : 'Photoshop brush'
  return { name, style: s, shape, grain, notes }
}

/** Versions 1 and 2: computed and sampled tips, no presets. */
function oldBrushes(r: Reader, version: number): ImportedBrush[] {
  const count = r.u16()
  const out: ImportedBrush[] = []
  for (let i = 0; i < count && r.left > 6; i++) {
    const type = r.u16()
    const len = r.u32()
    const next = r.at + len
    try {
      if (type === 1) {
        r.u32() // misc
        const spacing = r.u16()
        const diameter = r.u16()
        const roundness = r.u16()
        const angle = r.i16()
        const hardness = r.u16()
        out.push({
          name: `Round ${diameter}`, notes: [],
          style: { shape: 'round', size: clamp(diameter, 1, 1000), spacing: clamp(spacing / 100, 0.01, 10), roundness: clamp(roundness / 100, 0.05, 1), angle: -deg(angle), hardness: clamp(hardness / 100, 0, 1), pressureSize: 0 },
        })
      } else if (type === 2) {
        r.u32() // misc
        const spacing = r.u16()
        const name = version === 2 ? r.unicode() : ''
        r.u8() // antialiasing
        r.at += 8 // short bounds
        const top = r.i32()
        const left = r.i32()
        const bottom = r.i32()
        const right = r.i32()
        const depth = r.i16()
        const compression = r.u8()
        const g = bitmap(r, top, left, bottom, right, depth, compression)
        out.push({ name: name || `Sampled ${i + 1}`, notes: [], shape: squareShape(g), style: { size: clamp(Math.max(g.w, g.h), 1, 1000), spacing: clamp(spacing / 100, 0.01, 10), pressureSize: 0 } })
      }
    } catch {
      /* skip this tip */
    }
    r.at = next
  }
  return out
}

export async function importAbr(file: File): Promise<Imported> {
  const buf = await file.arrayBuffer()
  const r = new Reader(buf)
  const version = r.u16()
  const set = file.name.replace(/\.abr$/i, '')
  if (version === 1 || version === 2) return { set, brushes: oldBrushes(r, version), source: 'photoshop' }
  if (version < 6 || version > 10) throw new Error(`${file.name} is a Photoshop brush file of a version this can't read (${version})`)
  const subversion = r.u16()
  let tips = new Map<string, Gray>()
  let patts = new Map<string, { gray: Gray; w: number; square?: Gray }>()
  let desc: Desc | null = null
  while (r.left >= 12) {
    // Find the next section (anything between them is skipped).
    if (r.ascii(4) !== '8BIM') {
      r.at -= 3
      continue
    }
    const key = r.ascii(4)
    const len = r.u32()
    const end = Math.min(buf.byteLength, r.at + len)
    try {
      if (key === 'samp') tips = samples(r, end, subversion)
      else if (key === 'patt') patts = patterns(r, end)
      else if (key === 'desc') {
        r.u32() // descriptor version
        desc = descriptor(r)
      }
    } catch {
      /* a section this cannot read */
    }
    r.at = end
  }
  const brushes: ImportedBrush[] = []
  const list = desc && Array.isArray(desc.Brsh) ? desc.Brsh : []
  for (const v of list) {
    const d = obj(v)
    const b = d && preset(d, tips, patts)
    if (b) brushes.push(b)
  }
  // No presets (or none readable): each tip as a plain brush.
  if (!brushes.length) {
    let i = 0
    for (const g of tips.values()) brushes.push({ name: `${set} ${++i}`, notes: [], shape: squareShape(g), style: { size: clamp(Math.max(g.w, g.h), 1, 1000), spacing: 0.25, pressureSize: 1 } })
  }
  return { set, brushes, source: 'photoshop' }
}

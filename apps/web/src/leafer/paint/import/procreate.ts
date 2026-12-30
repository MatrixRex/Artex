/** Procreate brushes (docs/brush-engine.md): a .brush is a zip with Brush.archive (NSKeyedArchiver), Shape.png and
 *  Grain.png; a .brushset holds a folder like that per brush and a brushset.plist with the set's name and order.
 *  The archive's settings are mapped onto the brush by name (plot*, shape*, texture*, dynamics*, taper*); Procreate
 *  keeps most of them as 0..1 sliders. Settings with no counterpart here are named in the brush's notes. */
import { parseBplist, unarchive, type Plist } from './bplist'
import { readZip, type ZipEntry } from './zip'
import { grayOf, squareGrain, squareShape, type Imported, type ImportedBrush } from './images'
import { GRAIN_PX, type BrushStyle } from '../brush'

type Dict = { [k: string]: Plist }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** A reader over the archive's keys, matched without regard to case. */
function reader(d: Dict) {
  const lower = new Map(Object.keys(d).map((k) => [k.toLowerCase(), k]))
  const raw = (keys: string[]): Plist | undefined => {
    for (const k of keys) {
      const real = lower.get(k.toLowerCase())
      if (real !== undefined && d[real] !== null && d[real] !== undefined) return d[real]
    }
    return undefined
  }
  return {
    num(keys: string[]): number | undefined {
      const v = raw(keys)
      if (typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v === 'boolean') return v ? 1 : 0
      return undefined
    },
    bool(keys: string[]): boolean | undefined {
      const v = raw(keys)
      return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : undefined
    },
    str(keys: string[]): string | undefined {
      const v = raw(keys)
      return typeof v === 'string' ? v : undefined
    },
  }
}

/** Procreate's settings on the brush, and what was left out. */
export function mapProcreate(d: Dict): { name: string; style: Partial<BrushStyle>; notes: string[]; bundledShape?: string; bundledGrain?: string } {
  const r = reader(d)
  const s: Partial<BrushStyle> = {}
  const set = <K extends keyof BrushStyle>(k: K, v: BrushStyle[K] | undefined) => {
    if (v !== undefined && !(typeof v === 'number' && !Number.isFinite(v))) s[k] = v
  }
  const n = (keys: string[], f: (v: number) => number = (v) => v) => {
    const v = r.num(keys)
    return v === undefined ? undefined : f(v)
  }
  const u = (v: number) => clamp(v, 0, 1)
  const sgn = (v: number) => clamp(v, -1, 1)

  // Stroke path and stabilisation.
  set('spacing', n(['plotSpacing'], (v) => 0.02 + u(v) * u(v) * 2))
  set('jitter', n(['plotJitter'], (v) => u(v) * 1.5))
  set('falloff', n(['dynamicsFalloff', 'plotFalloff', 'falloff'], u))
  set('streamline', n(['plotSmoothing', 'streamLine', 'streamline'], u))
  set('stabilize', n(['plotMovingAverageStabilization', 'stabilization', 'stabilisation', 'plotStabilization'], u))
  // Taper: the pressure taper when the brush has one, else the touch taper.
  set('taperStart', n(['pencilTaperStartLength', 'taperStartLength', 'pressureTaperStartLength', 'taperStart'], u))
  set('taperEnd', n(['pencilTaperEndLength', 'taperEndLength', 'pressureTaperEndLength', 'taperEnd'], u))
  set('taperSize', n(['pencilTaperSize', 'taperSize'], u))
  set('taperOpacity', n(['pencilTaperOpacity', 'taperOpacity'], u))
  // Shape.
  set('rotation', n(['shapeRotation'], sgn))
  set('scatter', n(['shapeScatter'], u))
  // Count is kept as a part of 16.
  set('count', n(['shapeCount'], (v) => clamp(Math.round(v <= 1 ? v * 16 : v), 1, 16)))
  set('countJitter', n(['shapeCountJitter'], u))
  set('randomize', r.bool(['shapeRandomise', 'shapeRandomize']))
  set('azimuth', r.bool(['shapeAzimuth']))
  set('flipX', r.bool(['shapeFlipXJitter', 'shapeFlipX']))
  set('flipY', r.bool(['shapeFlipYJitter', 'shapeFlipY']))
  set('shapeInvert', r.bool(['shapeInverted', 'shapeInvert']))
  set('roundness', n(['shapeRoundness'], (v) => (v > 0 && v <= 1 ? clamp(v, 0.05, 1) : 1)))
  // Grain. Procreate 5 has Moving and Texturised; older brushes have only Movement (0 is texturised).
  const movement = r.num(['textureMovement'])
  const mode = r.num(['textureMode', 'grainMode', 'textureApplication', 'textureType'])
  set('grainMode', mode !== undefined ? (mode === 1 ? 'texture' : 'moving') : movement !== undefined ? (movement < 0.01 ? 'texture' : 'moving') : undefined)
  set('grainMovement', movement === undefined ? undefined : u(movement))
  // Procreate's scale is a multiple of the grain image's own size (0 when it is blank); brushFrom() turns it into
  // tiles of GRAIN_PX once it knows that size.
  set('grainScale', n(['textureScale'], (v) => (v > 0 ? v : 1)))
  set('grainZoom', n(['textureZoom'], u))
  set('grainRotation', n(['textureRotation'], sgn))
  set('grainDepth', n(['grainDepth', 'textureDepth'], u))
  set('grainDepthJitter', n(['grainDepthJitter', 'textureDepthJitter'], u))
  set('grainOffsetJitter', r.bool(['textureOffsetJitter']))
  set('grainBrightness', n(['textureBrightness'], sgn))
  set('grainContrast', n(['textureContrast'], sgn))
  set('grainInvert', r.bool(['textureInverted', 'textureInvert']))
  // Dynamics and the pen.
  // Procreate's speed dynamics are gentler than these at the same value.
  set('speedSize', n(['dynamicsSpeedSize'], (v) => sgn(v) * 0.4))
  set('speedOpacity', n(['dynamicsSpeedOpacity'], (v) => sgn(v) * 0.4))
  set('jitterSize', n(['dynamicsJitterSize'], u))
  set('jitterOpacity', n(['dynamicsJitterOpacity'], u))
  set('pressureSize', n(['dynamicsPressureSize'], u))
  set('pressureOpacity', n(['dynamicsPressureOpacity'], u))
  set('pressureFlow', n(['dynamicsPressureFlow', 'dynamicsPressureBleed'], u))
  set('tiltSize', n(['dynamicsTiltSize'], u))
  set('tiltOpacity', n(['dynamicsTiltOpacity'], u))
  // Properties: the size the slider was left at, as a part of the maximum size (1 is 100%, up to 1600%).
  const max = r.num(['maxSize'])
  const at = r.num(['paintSize'])
  if (max !== undefined) set('size', clamp(Math.round(max * (at ?? 0.25) * 250), 1, 1000))
  set('opacity', n(['paintOpacity', 'maxOpacity'], (v) => clamp(v, 0.01, 1)))
  set('flow', n(['dynamicsGlazedFlow', 'dynamicsFlow', 'flow'], (v) => (v > 0 ? clamp(v, 0.01, 1) : 1)))

  // What has no counterpart here.
  const notes = new Set<string>()
  for (const [k, v] of Object.entries(d)) {
    if (!(typeof v === 'number' ? v !== 0 : v === true)) continue
    // Angles, curves and settings of a setting are not settings in use.
    if (/texture|grain|taper|shape|plot|TiltAngle$|Parameters$|Curve$|Softening$/i.test(k)) continue
    if (/^dynamics(Mix|Load|Wet|Blur|PressureMix)|^(burntEdges|wetEdges)Amount$|^renderingRecursiveMixing$/i.test(k)) notes.add('Wet mix and rendering modes')
    else if (/^dynamics(Jitter(Stroke)?|Pressure|Tilt|Roll)(Hue|Saturation|Lightness|Darkness|Brightness|SecondaryColor)$|^jitter(Stroke)?Secondary$/i.test(k)) notes.add('Colour dynamics')
    else if (k === 'metallicAmount') notes.add('Materials (metallic, roughness)')
    else if (/^(dualBlendMode|extendedBlend|blendMode)$/.test(k)) notes.add('Blend modes')
  }
  return { name: r.str(['name']) || 'Procreate brush', style: s, notes: [...notes], bundledShape: r.str(['bundledShapePath']), bundledGrain: r.str(['bundledGrainPath']) }
}

/** One of Procreate's own grains (not in the file) by its file name: the nearest built-in, or none for Blank. */
function bundledGrain(name: string): string | null {
  if (/blank/i.test(name)) return null
  if (/brick|canvas|linen|burlap/i.test(name)) return 'canvas'
  if (/grunge|grit|concrete|asphalt|rust/i.test(name)) return 'grit'
  if (/wash|sponge|blotch|cloud/i.test(name)) return 'sponge'
  if (/noise|grain/i.test(name)) return 'noise'
  if (/sketch|pencil|graphite/i.test(name)) return 'pencil'
  return 'paper'
}

/** One of Procreate's own shapes by its file name: the nearest built-in (the round shape's hardness for soft and hard ones). */
function bundledShape(name: string): { shape: string; hardness?: number } {
  if (/soft|airbrush/i.test(name)) return { shape: 'round', hardness: 0 }
  if (/hard|round|disc|circle/i.test(name)) return { shape: 'round', hardness: 0.95 }
  if (/blotch|charcoal|chalk/i.test(name)) return { shape: 'charcoal' }
  if (/splat/i.test(name)) return { shape: 'splatter' }
  if (/spray|speckle|dots/i.test(name)) return { shape: 'spray' }
  if (/bristle|hair|brush/i.test(name)) return { shape: 'bristle' }
  return { shape: 'round', hardness: 0.8 }
}

/** One brush from its folder's files. */
async function brushFrom(files: Map<string, ZipEntry>, dir: string): Promise<ImportedBrush> {
  const archive = files.get(`${dir}Brush.archive`)!
  const root = unarchive(parseBplist(await archive.read()))
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Brush.archive holds no brush')
  const m = mapProcreate(root as Dict)
  const out: ImportedBrush = { name: m.name, style: m.style, notes: m.notes }
  const shape = files.get(`${dir}Shape.png`)
  const grain = files.get(`${dir}Grain.png`)
  if (shape) out.shape = squareShape(await grayOf(await shape.read()))
  else {
    const b = bundledShape(m.bundledShape ?? '')
    out.style.shape = b.shape
    if (b.hardness !== undefined) out.style.hardness = b.hardness
    out.notes.push(m.bundledShape ? `Its shape is one of Procreate's own (${m.bundledShape}): a built-in stands in` : 'It has no shape image: the round shape stands in')
  }
  // The grain's scale is of its own size: Procreate's own grains are 2048 px too.
  let native = 2048
  if (grain) {
    const g = await grayOf(await grain.read())
    native = g.w
    out.grain = squareGrain(g)
  } else {
    out.style.grain = m.bundledGrain ? bundledGrain(m.bundledGrain) : null
    if (out.style.grain) {
      // Not the same image, so only a touch of it, and its invert (made for the original) left off.
      out.style.grainDepth = (out.style.grainDepth ?? 1) * 0.3
      out.style.grainInvert = false
      out.notes.push(`Its grain is one of Procreate's own (${m.bundledGrain}): a built-in stands in, lightly`)
    }
  }
  out.style.grainScale = clamp((out.style.grainScale ?? 1) * (native / GRAIN_PX), 0.05, 8)
  // A dual brush's second brush is a folder of its own.
  if (files.has(`${dir}Sub01/Brush.archive`)) out.notes.push('Dual brush: only the first of its two brushes')
  return out
}

export async function importProcreate(file: File): Promise<Imported> {
  const entries = readZip(await file.arrayBuffer())
  const files = new Map(entries.map((e) => [e.name, e]))
  // Each brush's own archive: at the top (a .brush) or one folder down (a .brushset), not its Reset copy or a dual
  // brush's second brush (Sub01) in folders under it.
  const dirs = entries.filter((e) => /^([^/]+\/)?Brush\.archive$/.test(e.name)).map((e) => e.name.slice(0, -'Brush.archive'.length))
  if (!dirs.length) throw new Error(`${file.name} has no Procreate brush in it`)
  let set = file.name.replace(/\.(brushset|brush)$/i, '')
  // A brushset names itself and orders its brushes.
  const list = entries.find((e) => /(^|\/)brushset\.plist$/i.test(e.name))
  if (list) {
    try {
      const p = unarchive(parseBplist(await list.read())) as Dict
      if (typeof p?.name === 'string' && p.name.trim()) set = p.name.trim()
      const order = Array.isArray(p?.brushes) ? (p.brushes as Plist[]).map(String) : []
      dirs.sort((a, b) => {
        const ia = order.findIndex((id) => a.includes(id))
        const ib = order.findIndex((id) => b.includes(id))
        return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib)
      })
    } catch {
      /* keep the folder order */
    }
  } else if (/\.brush$/i.test(file.name)) set = 'Imported'
  const brushes: ImportedBrush[] = []
  for (const d of dirs) brushes.push(await brushFrom(files, d))
  return { set, brushes, source: 'procreate' }
}

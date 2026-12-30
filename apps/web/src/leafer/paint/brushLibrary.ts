/** The brush library (docs/brush-engine.md): the built-in brushes in Procreate-like sets, and the brushes the server
 *  keeps in `<library>/brushes/` (imported ones, ones made here, and built-ins changed here, which take the place of
 *  theirs until reset). Shape and grain images of imported brushes are files there too. */
import { create } from 'zustand'
import { BASE_STYLE, type Brush, type BrushStyle } from './brush'

const deg = (d: number) => (d * Math.PI) / 180

/** Brushes made here start a little stabilised (imported ones keep their own). */
export const OWN_STYLE: BrushStyle = { ...BASE_STYLE, stabilize: 0.15 }

const b = (id: string, name: string, set: string, style: Partial<BrushStyle>): Brush => ({ ...OWN_STYLE, ...style, id, name, set })

export const BUILTIN_SETS = ['Basic', 'Sketching', 'Inking', 'Painting', 'Airbrushing', 'Charcoal', 'Textures']

export const BUILTIN: Brush[] = [
  b('soft', 'Soft', 'Basic', { hardness: 0, spacing: 0.05, size: 40 }),
  b('hard', 'Hard', 'Basic', { hardness: 0.95, spacing: 0.06, size: 30 }),
  b('airbrush', 'Airbrush', 'Basic', { hardness: 0, flow: 0.06, spacing: 0.05, pressureSize: 0, pressureOpacity: 1, streamline: 0.2, size: 80 }),
  b('textured', 'Textured', 'Basic', { shape: 'chalk', spacing: 0.22, flow: 0.8, scatter: 1, jitterSize: 0.15, jitter: 0.05, jitterOpacity: 0.2, size: 40 }),

  b('pencil-6b', '6B Pencil', 'Sketching', {
    shape: 'pencil', size: 10, spacing: 0.1, scatter: 1, grain: 'paper', grainScale: 0.5, grainDepth: 0.9, pressureSize: 0.6, minSize: 0.4,
    pressureOpacity: 0.8, minOpacity: 0.15, streamline: 0.1, tiltSize: 1, tiltOpacity: 0.3,
  }),
  b('pencil-hb', 'HB Pencil', 'Sketching', {
    shape: 'pencil', size: 4, spacing: 0.1, scatter: 1, grain: 'paper', grainScale: 0.4, grainDepth: 0.7, opacity: 0.85, pressureOpacity: 1, minOpacity: 0.1,
    pressureSize: 0.3, minSize: 0.5, streamline: 0.1, tiltSize: 0.6,
  }),
  b('pencil-technical', 'Technical Pencil', 'Sketching', { hardness: 0.8, size: 3, spacing: 0.08, grain: 'pencil', grainScale: 0.3, grainDepth: 0.5, pressureOpacity: 0.6, pressureSize: 0.2, minSize: 0.6, streamline: 0.2 }),

  b('pen-studio', 'Studio Pen', 'Inking', { hardness: 0.95, size: 12, spacing: 0.04, streamline: 0.6, taperStart: 0.4, taperEnd: 0.5, pressureSize: 1, minSize: 0.1, speedSize: 0.2 }),
  b('pen-technical', 'Technical Pen', 'Inking', { hardness: 0.98, size: 6, spacing: 0.04, streamline: 0.5, pressureSize: 0 }),
  b('ink-dry', 'Dry Ink', 'Inking', { shape: 'ink', size: 14, spacing: 0.04, streamline: 0.4, grain: 'paper', grainScale: 0.6, grainDepth: 0.45, pressureSize: 1, minSize: 0.15, taperStart: 0.3, taperEnd: 0.4 }),
  b('pen-brush', 'Brush Pen', 'Inking', { shape: 'ink', size: 22, roundness: 0.55, angle: deg(45), spacing: 0.03, streamline: 0.5, pressureSize: 1, minSize: 0.05, taperStart: 0.3, taperEnd: 0.6 }),

  b('paint-round', 'Round Brush', 'Painting', { hardness: 0.6, size: 30, flow: 0.5, spacing: 0.05, pressureSize: 0.6, minSize: 0.3, pressureOpacity: 0.5, minOpacity: 0.3 }),
  b('paint-flat', 'Flat Brush', 'Painting', {
    shape: 'bristle', size: 36, roundness: 0.35, angle: deg(90), rotation: 1, spacing: 0.04, flow: 0.7, pressureSize: 0.4, minSize: 0.4, grain: 'canvas', grainDepth: 0.25,
  }),
  b('paint-gouache', 'Gouache', 'Painting', {
    shape: 'bristle', size: 40, rotation: 1, angle: deg(90), spacing: 0.05, flow: 0.85, scatter: 0.05, jitterOpacity: 0.1, pressureSize: 0.5, minSize: 0.3, grain: 'canvas', grainDepth: 0.35,
  }),
  b('paint-oil', 'Oil Paint', 'Painting', {
    shape: 'bristle', size: 44, roundness: 0.6, angle: deg(90), rotation: 1, spacing: 0.03, pressureSize: 0.5, minSize: 0.3, grain: 'canvas', grainDepth: 0.3, taperEnd: 0.2, taperSize: 0.4,
  }),

  b('air-soft', 'Soft Airbrush', 'Airbrushing', { hardness: 0, size: 120, flow: 0.05, spacing: 0.04, pressureSize: 0, pressureFlow: 1, streamline: 0.2 }),
  b('air-medium', 'Medium Airbrush', 'Airbrushing', { hardness: 0.5, size: 60, flow: 0.12, spacing: 0.04, pressureSize: 0, pressureFlow: 1, streamline: 0.2 }),
  b('air-hard', 'Hard Airbrush', 'Airbrushing', { hardness: 0.9, size: 40, flow: 0.15, spacing: 0.04, pressureSize: 0, pressureFlow: 1, streamline: 0.2 }),
  b('air-spray', 'Spray Paint', 'Airbrushing', { shape: 'spray', size: 80, spacing: 0.15, flow: 0.6, scatter: 1, jitterSize: 0.2, pressureSize: 0, pressureFlow: 0.8 }),
  b('air-splatter', 'Splatter', 'Airbrushing', {
    shape: 'splatter', size: 90, spacing: 0.9, scatter: 1, jitter: 0.6, jitterSize: 0.6, count: 2, countJitter: 1, flipX: true, flipY: true, pressureSize: 0.5, minSize: 0.3, streamline: 0,
  }),

  b('charcoal-vine', 'Vine Charcoal', 'Charcoal', {
    shape: 'charcoal', size: 26, spacing: 0.08, scatter: 1, flow: 0.8, grain: 'paper', grainScale: 0.5, grainDepth: 1, pressureOpacity: 0.8, minOpacity: 0.2, pressureSize: 0.4, minSize: 0.5, tiltSize: 1,
  }),
  b('charcoal-compressed', 'Compressed Charcoal', 'Charcoal', { shape: 'charcoal', size: 40, spacing: 0.08, scatter: 1, flow: 0.9, grain: 'paper', grainDepth: 0.7, grainContrast: 0.3, pressureSize: 0.6, minSize: 0.3 }),
  b('pastel-soft', 'Soft Pastel', 'Charcoal', { shape: 'chalk', size: 50, spacing: 0.1, scatter: 1, jitter: 0.04, flow: 0.7, grain: 'canvas', grainDepth: 0.8, pressureOpacity: 0.6, minOpacity: 0.2 }),

  b('tex-sponge', 'Sponge', 'Textures', { hardness: 0.4, size: 80, spacing: 0.1, grain: 'sponge', grainScale: 0.5, grainDepth: 1, pressureSize: 0, pressureOpacity: 0.5 }),
  b('tex-grit', 'Grit', 'Textures', { hardness: 0.5, size: 60, spacing: 0.08, grain: 'grit', grainScale: 0.4, grainDepth: 1, pressureSize: 0.3 }),
  b('tex-hatch', 'Hatching', 'Textures', { shape: 'hatch', size: 30, spacing: 0.5, pressureSize: 0.4, minSize: 0.5, streamline: 0.2 }),
  b('tex-noise', 'Noise', 'Textures', { hardness: 0.3, size: 50, spacing: 0.06, grain: 'noise', grainScale: 0.15, grainDepth: 0.8, pressureSize: 0.5 }),
]

const builtinById = new Map(BUILTIN.map((x) => [x.id, x]))
export const isBuiltin = (id: string) => builtinById.has(id)
export const builtinBrush = (id: string) => builtinById.get(id)

interface LibraryState {
  /** The brushes the server keeps (imported, made here, changed built-ins). */
  saved: Brush[]
  loaded: boolean
}

export const useBrushLib = create<LibraryState>(() => ({ saved: [], loaded: false }))

/** The library as listed: the built-ins (changed ones as changed), then the rest in the order they were added. */
export function listBrushes(saved: Brush[]): Brush[] {
  const byId = new Map(saved.map((x) => [x.id, x]))
  return [...BUILTIN.map((x) => (byId.get(x.id) ? { ...x, ...byId.get(x.id)!, changed: true } : x)), ...saved.filter((x) => !builtinById.has(x.id))]
}

/** The sets in order: the built-in ones, then the others as they first appear. */
export function listSets(brushes: Brush[]): string[] {
  const sets = [...BUILTIN_SETS]
  for (const x of brushes) if (!sets.includes(x.set)) sets.push(x.set)
  return sets
}

/** A brush by id (falls back to Soft, so a forgotten brush still paints). */
export function brushById(id: string): Brush {
  const saved = useBrushLib.getState().saved.find((x) => x.id === id)
  const base = builtinById.get(id)
  if (saved) return base ? { ...base, ...saved, changed: true } : { ...BASE_STYLE, ...saved }
  return base ?? builtinById.get('soft')!
}

export const brushFileUrl = (name: string) => `/api/brushes/file/${encodeURIComponent(name)}`

async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio': '1' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data as T
}

let loading: Promise<void> | null = null

/** Load the server's brushes (once; again with `force`). */
export function loadBrushes(force = false) {
  if (loading && !force) return loading
  loading = fetch('/api/brushes')
    .then((r) => r.json())
    .then((d: { brushes?: Brush[] }) => useBrushLib.setState({ saved: d.brushes ?? [], loaded: true }))
    .catch(() => useBrushLib.setState({ loaded: true }))
  return loading
}

/** Keep brushes (new ones, or changed: a built-in's id keeps it as changed). */
export async function saveBrushes(list: Brush[]) {
  const clean = list.map(({ changed: _c, ...x }) => x)
  const d = await call<{ brushes: Brush[] }>('brushes', { brushes: clean })
  useBrushLib.setState({ saved: d.brushes })
}

/** Forget brushes (a built-in's id: back to how it comes). */
export async function deleteBrushes(ids: string[]) {
  const d = await call<{ brushes: Brush[] }>('brushes/delete', { ids })
  useBrushLib.setState({ saved: d.brushes })
}

/** Put a shape or grain image (a PNG) in the library; its 'file:<name>' id. */
export async function uploadBrushFile(png: Blob): Promise<string> {
  const res = await fetch('/api/brushes/file', { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Studio': '1' }, body: png })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return `file:${(data as { name: string }).name}`
}

/** A new id for a brush made here or imported. */
export const newBrushId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

const pending = new Map<string, ReturnType<typeof setTimeout>>()

/** Change a brush's settings now and keep them a moment later (a scrubbed number saves once it rests). A built-in
 *  becomes changed. */
export function editBrush(id: string, patch: Partial<BrushStyle> & { name?: string; set?: string }) {
  const now = brushById(id)
  const next: Brush = { ...now, ...patch }
  useBrushLib.setState((s) => ({ saved: s.saved.some((x) => x.id === id) ? s.saved.map((x) => (x.id === id ? next : x)) : [...s.saved, next] }))
  clearTimeout(pending.get(id))
  pending.set(
    id,
    setTimeout(() => {
      pending.delete(id)
      const kept = useBrushLib.getState().saved.find((x) => x.id === id)
      if (kept) void saveBrushes([kept]).catch(() => {})
    }, 600),
  )
}

/** Text to outlines in a vector card (docs/leafer-migration.md, phase 2 step 11): a text on a path becomes one filled
 *  path of its glyphs' outlines, in the text's colour, where the text was (the path it followed goes with it).
 *
 *  The canvas draws the text with the system's fonts and can't give their outlines, so the font file comes from the
 *  server (fonts.ts: the same files) and opentype.js reads the glyphs. Each glyph is placed as the canvas draws it:
 *  at the baseline start Leafer draws that character on (as the SVG writes it), by the glyph's matrix. A style the
 *  font has no file for is drawn as the canvas draws it: italic slanted (Skia's synthetic oblique, a skew of 1/4);
 *  bold stays regular. One undo step. */
import opentype from 'opentype.js'
import { Path, type Group, type Text } from 'leafer-editor'
import type { History } from '../history'
import * as G from './geometry'
import { glyphsOf, isTextPath, specOf } from './textPath'

interface Loaded {
  font: opentype.Font
  /** The file has the italic style (otherwise italic text is slanted). */
  italic: boolean
}
const fonts = new Map<string, Promise<Loaded | null>>()

/** A family's font in a style (cached), or null when the system has no file for it. */
export function loadFont(family: string, bold: boolean, italic: boolean): Promise<Loaded | null> {
  const name = family.split(',')[0].trim()
  const key = `${name}|${bold}|${italic}`
  let p = fonts.get(key)
  if (!p) {
    p = fetch(`/api/font?family=${encodeURIComponent(name)}&bold=${bold ? 1 : 0}&italic=${italic ? 1 : 0}`)
      .then(async (r) => (r.ok ? { font: opentype.parse(await r.arrayBuffer()), italic: r.headers.get('x-font-italic') === '1' } : null))
      .catch(() => null)
    fonts.set(key, p)
    void p.then((v) => v || fonts.delete(key))
  }
  return p
}

/** Where a Text's baseline is, below its top (textPath.ts: Leafer's, with lineHeight = fontSize). */
const baselineOf = (size: number) => size - (size - size * 0.7) / 2

/** The outlines of a text on a path's glyphs, in the text's own coordinates (its parent's: placed by `m`, default
 *  the text's matrix), or null when its font can't be read. */
export async function textOutline(g: Group, m: G.Matrix = g.localTransform): Promise<string | null> {
  const glyphs = glyphsOf(g)
  if (!glyphs) return ''
  const spec = specOf(g)
  const loaded = await loadFont(spec.font, spec.weight === 'bold', spec.italic)
  if (!loaded) return null
  const slant = spec.italic && !loaded.italic ? 0.25 : 0
  const mg = G.multiply(m, glyphs.localTransform)
  const parts: string[] = []
  for (const t of glyphs.children) {
    const ch = String((t as Text).text ?? '')
    if (!ch.trim()) continue
    const row = (t as Text).textDrawData?.rows?.[0] as { x?: number; y?: number } | undefined
    const x = row?.x ?? 0
    const y = row?.y ?? baselineOf(spec.size)
    const d = loaded.font.getPath(ch, 0, 0, spec.size).toPathData(4)
    if (!d) continue
    // The glyph at its baseline start, slanted about the baseline (a synthetic italic), then by its own matrix.
    const place = G.multiply(G.multiply(mg, t.localTransform), { a: 1, b: 0, c: -slant, d: 1, e: x, f: y })
    parts.push(G.transformPath(d, place))
  }
  return parts.join(' ')
}

/** Text on a path → its outlines, one path in its place. Null when its font can't be read (nothing changes). */
export async function outlineText(g: Group, history: History): Promise<Path | null> {
  const parent = g.parent as Group | null
  if (!parent || !isTextPath(g)) return null
  const d = await textOutline(g)
  if (d === null || !g.parent) return null
  const spec = specOf(g)
  const p = new Path({
    path: d, fill: spec.color, opacity: g.opacity, blendMode: g.blendMode, name: spec.text.trim() || undefined,
    editable: true, editInner: 'ArtexNone', data: { vector: 1 },
  } as never)
  history.record([g, p], () => {
    parent.addAt(p, parent.children.indexOf(g))
    g.remove()
  })
  return p
}

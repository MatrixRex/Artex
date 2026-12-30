/** Export of a vector card (docs/leafer-migration.md, phase 2 step 9): its SVG (doc.ts toSVG), a PNG at a chosen scale
 *  and a PDF. An open card exports its live doc; a closed one the SVG saved with its version.
 *
 *  The PDF is vector (jsPDF with svg2pdf.js, loaded when first used), one artboard unit to the point. svg2pdf leaves
 *  out SVG filters (effects, luminance masks), blend modes, alpha masks, see-through gradient stops and one-tile image
 *  patterns (angular and diamond gradients, image fills), so a doc that uses any of them goes in as a picture (4x, at
 *  most 4096 px on the long side) on a page of the same size: it looks right, but isn't vector. */
import { fileUrl } from '../../lib/api'
import { rasterize } from './doc'

export interface Source {
  svg: string
  w: number
  h: number
  /** File name without an extension. */
  name: string
}

export type ExportKind = 'svg' | 'png' | 'pdf'

/** The open vector card's live document as a Source (set by the vector session; null for any other card). */
export const vectorSource: { live: ((stack: string) => Promise<Source> | null) | null } = { live: null }
export const PNG_SCALES = [0.5, 1, 2, 3, 4]

/** A saved version's SVG (a closed card). */
export async function savedSource(svgFile: string, name: string): Promise<Source> {
  const res = await fetch(fileUrl(svgFile))
  if (!res.ok) throw new Error(`Could not load the card's SVG (${res.status})`)
  const svg = await res.text()
  const head = /<svg\b[^>]*>/.exec(svg)?.[0] ?? ''
  const attr = (a: string) => parseFloat(new RegExp(`\\s${a}="([^"]+)"`).exec(head)?.[1] ?? '')
  return { svg, w: attr('width') || 1, h: attr('height') || 1, name }
}

/** A name safe for a file. */
export function fileName(label: string) {
  return (label.trim() || 'vector').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80)
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/** Whether the SVG uses something svg2pdf can't draw (see above; doc.ts writes one-tile patterns with x and y). */
export const needsRasterPDF = (svg: string) => /<filter\b|mix-blend-mode|mask-type="alpha"|stop-opacity|<pattern\b[^>]*\sx="/.test(svg)

export async function pngBlob(src: Source, scale: number): Promise<Blob> {
  // Browsers cap canvases at about 16k px a side.
  const k = Math.min(scale, 16384 / Math.max(src.w, src.h))
  const c = await rasterize(src.svg, src.w, src.h, k)
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Could not make the PNG'))), 'image/png'))
}

export async function pdfBlob(src: Source, mode: 'auto' | 'vector' | 'raster' = 'auto'): Promise<Blob> {
  const [{ jsPDF }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  const pdf = new jsPDF({ unit: 'pt', format: [src.w, src.h], orientation: src.w > src.h ? 'landscape' : 'portrait', compress: true })
  if (mode === 'raster' || (mode === 'auto' && needsRasterPDF(src.svg))) {
    const c = await rasterize(src.svg, src.w, src.h, Math.min(4, 4096 / Math.max(src.w, src.h)))
    pdf.addImage(c, 'PNG', 0, 0, src.w, src.h)
  } else {
    const el = new DOMParser().parseFromString(src.svg, 'image/svg+xml').documentElement
    // svg2pdf measures in the page, so the element is put in it while drawn.
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden;pointer-events:none'
    host.appendChild(el)
    document.body.appendChild(host)
    try {
      await pdf.svg(el, { x: 0, y: 0, width: src.w, height: src.h })
    } finally {
      host.remove()
    }
  }
  return pdf.output('blob')
}

/** Save the card as a file: SVG, PNG at `scale`, or PDF. */
export async function exportFile(src: Source, kind: ExportKind, scale = 1) {
  if (kind === 'svg') return download(new Blob([src.svg], { type: 'image/svg+xml' }), `${src.name}.svg`)
  if (kind === 'png') return download(await pngBlob(src, scale), `${src.name}${scale === 1 ? '' : `@${scale}x`}.png`)
  return download(await pdfBlob(src), `${src.name}.pdf`)
}

/** Vector cards (docs/leafer-migration.md, phase 2). A version is an ordinary image row whose file is the picture the
 *  web app rendered from the SVG, so thumbnails, history, Compare, references treat it like any image. Its
 *  media ({ type: 'vector', files: { doc, svg } }) points at the editable Leafer document (images/<id>.leafer.json)
 *  and the SVG; both are written once and never changed, like every project file. */
import fs from 'node:fs'
import path from 'node:path'
import { kindSpec } from '@studio/core'
import { decodeDataUrl } from './imaging.ts'
import { newId, type Project } from './project.ts'
import { fillKind, isEmpty } from './emptyCard.ts'

export interface SaveVector {
  /** The card to add a version to; omitted: a new card at x, y (page) with the card size w, h. */
  stack?: string
  label?: string
  x?: number
  y?: number
  w?: number
  h?: number
  /** PNG data URL. */
  png: string
  svg: string
  doc: unknown
}

const MAX = 30 * 1024 * 1024

export async function saveVector(p: Project, b: SaveVector) {
  if (typeof b.svg !== 'string' || !b.svg.startsWith('<svg') || b.svg.length > MAX) throw new Error('Bad SVG')
  if (!b.doc || typeof b.doc !== 'object') throw new Error('Bad vector document')
  const docJson = JSON.stringify(b.doc)
  if (docJson.length > MAX) throw new Error('Vector document too large')
  let stack = b.stack ? p.stack(b.stack) : null
  // An empty card drawn into becomes a vector card (emptyCard.ts).
  if (isEmpty(stack)) {
    fillKind(p, stack, 'vector')
    stack = p.stack(stack.id)
  }
  if (b.stack && (!stack || kindSpec(stack.kind).media !== 'vector')) throw new Error('Not a vector card')
  if (!stack) {
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
    stack = p.insertStack(b.label || 'vector', {
      kind: 'vector', label: b.label ?? 'Vector', x: num(b.x, 0), y: num(b.y, 0), w: Math.max(40, num(b.w, 300)), h: Math.max(40, num(b.h, 330)),
    })
  }
  const base = `images/${newId()}`
  const doc = `${base}.leafer.json`
  const svg = `${base}.svg`
  fs.writeFileSync(path.join(p.folder, doc), docJson)
  fs.writeFileSync(path.join(p.folder, svg), b.svg)
  const img = await p.addImage({
    data: decodeDataUrl(b.png), op: 'vector', stack: stack.id, parents: stack.active_image ? [stack.active_image] : [], media: { type: 'vector', files: { doc, svg } }, ext: '.png',
  })
  p.updateStack(stack.id, { active_image: img.id })
  p.touch()
  return { stack: stack.id, image: img.id }
}

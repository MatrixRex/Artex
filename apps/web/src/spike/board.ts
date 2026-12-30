// Leafer spike: the board. Real cards and frames from a project, read-only (nothing is written back).
import { App, Box, Frame, Group, Image, Rect, Text, type IUI } from 'leafer-editor'
import type { Board, BoardStack, HistoryImage } from '@studio/core'

export const LABEL_H = 30
export const PROJECT = new URLSearchParams(location.search).get('p') || 'demo-project'

export const fileUrl = (path: string) => `/api/p/${encodeURIComponent(PROJECT)}/file?p=${encodeURIComponent(path)}`

/** One card on the Leafer board: a group with the picture (clipped), its marks layer, an optional paint layer and the label. */
export interface Card {
  stack: BoardStack
  group: Box
  media: Box
  image: Image
  marks: Group
  label: Text
  versions: HistoryImage[]
  /** Index into versions of the image shown. */
  index: number
  busy: boolean
  busyBadge: Group
  /** Showing the full image (true) or the 512 px thumbnail (false); null: a crop or nothing yet. */
  full: boolean | null
}

export const cards = new Map<string, Card>()
/** Card id of a Leafer group (cards are found from any element inside them). */
export function cardOf(ui: IUI | null | undefined): Card | undefined {
  for (let u: IUI | null | undefined = ui; u; u = u.parent) {
    const id = u.data?.cardId as string | undefined
    if (id) return cards.get(id)
  }
}

export function mediaSize(s: BoardStack) {
  return { w: s.w, h: Math.max(1, s.h - LABEL_H) }
}

/** Show an image version: a plain image, or (a box with no picture yet) its crop of the source image. */
function showPicture(card: Card, file: string | null, thumb?: string) {
  const { w, h } = mediaSize(card.stack)
  const a = card.stack.box
  if (file) {
    card.full = !thumb
    card.image.set({ url: fileUrl(thumb ?? file), x: 0, y: 0, width: w, height: h })
  } else if (a) {
    const [x0, y0, x1, y1] = a.rect.split(',').map(Number)
    const sw = (x1 - x0) * a.w
    const sh = (y1 - y0) * a.h
    const s = Math.min(w / sw, h / sh)
    card.image.set({
      url: fileUrl(a.file),
      width: a.w * s,
      height: a.h * s,
      x: -x0 * a.w * s + (w - sw * s) / 2,
      y: -y0 * a.h * s + (h - sh * s) / 2,
    })
  }
}

function makeCard(s: BoardStack, ox: number, oy: number): Card {
  const { w, h } = mediaSize(s)
  const group = new Box({ x: s.x - ox, y: s.y - oy, width: w, height: s.h, data: { cardId: s.id }, editable: true, overflow: 'show' })
  group.editConfig = { lockRatio: true }
  const bg = new Rect({ width: w, height: h, fill: '#1b1d22', cornerRadius: 6, stroke: '#2c2f36', strokeWidth: 1 })
  const media = new Box({ width: w, height: h, overflow: 'hide', cornerRadius: 6, hittable: true })
  const image = new Image({ width: w, height: h, url: '' })
  const marks = new Group({ name: 'marks' })
  media.add([image, marks])
  const label = new Text({ y: h + 7, width: w, text: s.label || s.id, fill: '#c9ccd3', fontSize: 13, textOverflow: '...', fontFamily: 'Inter, system-ui, sans-serif' })
  const busyBadge = new Group({ x: 8, y: 8, visible: false })
  busyBadge.add([
    new Rect({ width: 104, height: 24, fill: '#000000aa', cornerRadius: 12 }),
    new Text({ x: 12, y: 5, text: 'Generating…', fill: '#fff', fontSize: 12 }),
  ])
  group.add([bg, media, label, busyBadge])
  const card: Card = { stack: s, group, media, image, marks, label, versions: [], index: -1, busy: false, busyBadge, full: null }
  // Thumbnail first, like the tldraw card; updateLod swaps in the full image once the card is big on screen.
  showPicture(card, s.image?.file ?? null, s.image?.thumb)
  return card
}

export async function loadBoard(app: App) {
  const board = (await (await fetch(`/api/p/${encodeURIComponent(PROJECT)}/board`)).json()) as Board
  const frames = new Map<string, Frame>()
  for (const f of board.frames) {
    const frame = new Frame({ x: f.x, y: f.y, width: f.w, height: f.h, fill: '#ffffff08', stroke: '#ffffff18', cornerRadius: 10, overflow: 'show', data: { frameId: f.id } })
    const title = new Text({ x: f.x, y: f.y - 22, text: f.name, fill: '#8b8f98', fontSize: 14, fontWeight: 'bold', hittable: false })
    app.tree.add([frame, title])
    frames.set(f.id, frame)
  }
  for (const s of board.stacks) {
    const frame = s.frame ? frames.get(s.frame) : undefined
    const card = makeCard(s, frame?.x ?? 0, frame?.y ?? 0)
    cards.set(s.id, card)
    ;(frame ?? app.tree).add(card.group)
  }
  return board
}

/** Version history of a card (oldest first), fetched once. */
export async function loadVersions(card: Card) {
  if (card.versions.length || !card.stack.image) return
  const r = await fetch(`/api/p/${encodeURIComponent(PROJECT)}/stacks/${encodeURIComponent(card.stack.id)}/history`)
  const { images } = (await r.json()) as { images: HistoryImage[] }
  card.versions = images
  card.index = Math.max(0, images.findIndex((i) => i.id === card.stack.image?.id))
}

export function currentImageId(card: Card) {
  return card.versions[card.index]?.id ?? card.stack.image?.id ?? 'crop'
}

export function showVersion(card: Card, index: number) {
  const v = card.versions[index]
  if (!v) return
  card.index = index
  showPicture(card, v.file, card.full ? undefined : v.thumb)
}

/** Level of detail, the same rule as the tldraw card: the full image once the card is over 600 device px wide. */
export function updateLod(app: App) {
  const zoom = app.tree.scale as number
  const view = app.tree.canvas.bounds
  for (const c of cards.values()) {
    const img = c.versions[c.index] ?? c.stack.image
    if (c.full === null || !img) continue
    const b = c.media.worldBoxBounds
    const onScreen = b.x < view.width && b.y < view.height && b.x + b.width > 0 && b.y + b.height > 0
    const full = onScreen && c.stack.w * zoom * devicePixelRatio > 600
    if (full !== c.full) showPicture(c, img.file, full ? undefined : img.thumb)
  }
}

export function setBusy(card: Card, busy: boolean) {
  card.busy = busy
  card.busyBadge.visible = busy
  card.image.opacity = busy ? 0.45 : 1
}

// Slide cards (docs/review-pages.md): a deck of 16:9 slides the agent writes as a small spec from a fixed set of
// layouts. Artex owns the page that renders it (server slides.ts), so every deck is valid and exports the same way.

export type SlideLayout = 'cover' | 'hero' | 'grid' | 'variations' | 'versions'

export interface SlideItem {
  /** A card (stack id) on this board. */
  card: string
  /** An image id of that card; none: its current version. */
  version?: string
  /** None: the card's label. */
  caption?: string
}

export interface Slide {
  /** Stable across versions (s1, s2…): page edits aim at it. */
  id: string
  layout: SlideLayout
  title?: string
  text?: string
  items: SlideItem[]
}

export interface SlideDeck {
  title: string
  theme: 'dark' | 'light'
  /** The viewer's Prompts toggle starts on. */
  showPrompts: boolean
  slides: Slide[]
}

/** A slides version's meta (files: { deck, html }): how many slides and pictures it holds. */
export interface SlidesMeta {
  slides: number
  pictures: number
}

export const SLIDE_W = 1600
export const SLIDE_H = 900
export const MAX_SLIDES = 12
/** Pictures a deck may embed (versions of a versions slide count). */
export const MAX_PICTURES = 40

export const SLIDE_LAYOUTS: Record<SlideLayout, { min: number; max: number; help: string }> = {
  cover: { min: 0, max: 1, help: 'big title and text, one optional image as a darkened background (an opening or section page)' },
  hero: { min: 1, max: 1, help: 'one image large on the left, title and notes on the right (one idea in detail)' },
  grid: { min: 2, max: 8, help: 'images in an even grid with captions (a set of ideas side by side)' },
  variations: { min: 2, max: 6, help: 'the first item large as the base, the rest a row of its variations; clicking one swaps it in' },
  versions: { min: 1, max: 1, help: "one card's version history: a large view with a version strip to step through" },
}

const LIMIT = { title: 80, deckTitle: 80, text: 400, caption: 120 }

/** The cards a deck may use: each card's versions (oldest first) and its current one. */
export interface DeckBoard {
  cards: Record<string, { versions: string[]; current: string; label: string }>
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+\n/g, '\n').trim().slice(0, max) : '')

/** A spec as the model wrote it, made safe: unknown fields dropped, lengths and counts clamped, items whose card or
 *  version is gone (or has no picture) removed, slides left without enough items dropped, ids made unique (kept where
 *  given). Throws when no slide is left. */
export function cleanDeck(raw: unknown, board: DeckBoard): SlideDeck {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const used = new Set<string>()
  const slides: Slide[] = []
  for (const s of Array.isArray(r.slides) ? r.slides : []) {
    if (!s || typeof s !== 'object') continue
    const o = s as Record<string, unknown>
    const layout = (Object.keys(SLIDE_LAYOUTS) as SlideLayout[]).find((l) => l === o.layout) ?? 'grid'
    const spec = SLIDE_LAYOUTS[layout]
    const items: SlideItem[] = []
    for (const it of Array.isArray(o.items) ? o.items : []) {
      if (!it || typeof it !== 'object') continue
      const i = it as Record<string, unknown>
      const card = board.cards[String(i.card ?? '')]
      if (!card || !card.current) continue
      const item: SlideItem = { card: String(i.card) }
      const v = String(i.version ?? '')
      if (v && card.versions.includes(v) && v !== card.current) item.version = v
      const caption = str(i.caption, LIMIT.caption)
      if (caption) item.caption = caption
      items.push(item)
    }
    const kept = items.slice(0, spec.max)
    if (kept.length < spec.min) continue
    let id = typeof o.id === 'string' && /^[\w-]{1,24}$/.test(o.id) && !used.has(o.id) ? o.id : ''
    for (let n = slides.length + 1; !id || used.has(id); n++) id = `s${n}`
    used.add(id)
    const slide: Slide = { id, layout, items: kept }
    const title = str(o.title, LIMIT.title)
    const text = str(o.text, LIMIT.text)
    if (title) slide.title = title
    if (text) slide.text = text
    slides.push(slide)
    if (slides.length >= MAX_SLIDES) break
  }
  if (!slides.length) throw new Error('The slides came back empty: none had the pictures its layout needs')
  return trimPictures(
    {
      title: str(r.title, LIMIT.deckTitle) || slides[0].title || 'Slides',
      theme: r.theme === 'light' ? 'light' : 'dark',
      showPrompts: r.showPrompts === true,
      slides,
    },
    board,
  )
}

/** A versions slide shows a card's newest versions, at most this many. */
export const MAX_VERSIONS = 16

/** The image ids a slide shows: an item's version (or the card's current), or a versions slide's versions. */
export function slidePictures(s: Slide, board: DeckBoard): string[] {
  if (s.layout === 'versions') {
    const c = board.cards[s.items[0]?.card ?? '']
    return c ? c.versions.slice(-MAX_VERSIONS) : []
  }
  return s.items.map((i) => i.version ?? board.cards[i.card]?.current ?? '').filter(Boolean)
}

/** Every picture of a deck, once each. */
export const deckPictures = (d: SlideDeck, board: DeckBoard) => [...new Set(d.slides.flatMap((s) => slidePictures(s, board)))]

/** Drops slides from the end until the deck holds at most MAX_PICTURES pictures. */
function trimPictures(d: SlideDeck, board: DeckBoard): SlideDeck {
  while (d.slides.length > 1 && deckPictures(d, board).length > MAX_PICTURES) d.slides.pop()
  return d
}

/** A page edit: the deck with one slide replaced (its id kept), every other slide exactly as it was. */
export function replaceSlide(d: SlideDeck, id: string, next: Slide): SlideDeck {
  return { ...d, slides: d.slides.map((s) => (s.id === id ? { ...next, id } : s)) }
}

/** Page operations without the AI (Slides view's page rail). */
export function moveSlide(d: SlideDeck, id: string, to: number): SlideDeck {
  const from = d.slides.findIndex((s) => s.id === id)
  if (from < 0) return d
  const slides = [...d.slides]
  const [s] = slides.splice(from, 1)
  slides.splice(Math.max(0, Math.min(slides.length, to)), 0, s)
  return { ...d, slides }
}

export function deleteSlide(d: SlideDeck, id: string): SlideDeck {
  if (d.slides.length < 2) throw new Error('A deck keeps at least one slide')
  return { ...d, slides: d.slides.filter((s) => s.id !== id) }
}

export function duplicateSlide(d: SlideDeck, id: string): SlideDeck {
  const i = d.slides.findIndex((s) => s.id === id)
  if (i < 0) return d
  if (d.slides.length >= MAX_SLIDES) throw new Error(`A deck holds up to ${MAX_SLIDES} slides`)
  const ids = new Set(d.slides.map((s) => s.id))
  let n = d.slides.length + 1
  while (ids.has(`s${n}`)) n++
  const slides = [...d.slides]
  slides.splice(i + 1, 0, { ...structuredClone(d.slides[i]), id: `s${n}` })
  return { ...d, slides }
}

/** "Page 2 · variations" (the prompt bar's chip, a version's prompt). */
export const slideName = (d: SlideDeck, id: string) => {
  const i = d.slides.findIndex((s) => s.id === id)
  return i < 0 ? '' : `Page ${i + 1} · ${d.slides[i].title || d.slides[i].layout}`
}

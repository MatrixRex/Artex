/** Slide cards (docs/review-pages.md): the agent lays out a deck of 16:9 slides from board pictures as a spec
 *  (core slides.ts), Artex renders it (slidesPage.ts). A version holds the spec and the page (media.files deck / html)
 *  and its poster is slide 1. Make and edit are jobs (the chat model writes the spec); page operations (move, delete,
 *  duplicate, theme, prompts) change the spec directly. Every change is a new version. */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import {
  MAX_SLIDES, SLIDE_H, SLIDE_LAYOUTS, SLIDE_W, cleanDeck, deckPictures, deleteSlide, duplicateSlide, hasPoster, kindSpec, moveSlide, replaceSlide, slideName,
  slidePictures, MAX_VERSIONS, type DeckBoard, type Slide, type SlideDeck, type SlideLayout, type SlidesMeta,
} from '@studio/core'
import { cardSize, placeBeside, placeLoose } from './layout.ts'
import { newId, type ImageRow, type Project, type StackRow } from './project.ts'
import { queue } from './queue.ts'
import { askJson, roleRef } from './ai/index.ts'
import { layOut, pageHtml, posterPng, type DeckView, type PicView, type SlideInput } from './slidesPage.ts'

/** Pictures the model is shown (thumbnails attached) when it writes a deck. */
const MAX_SHOWN = 24
const isSlides = (s: StackRow | null | undefined) => !!s && kindSpec(s.kind).media === 'slides'

// -- the board a deck may use ------------------------------------------------------------------------------------------

/** Every card with a picture that a deck may show (not slide cards, not deleted). */
export function deckBoard(p: Project): DeckBoard {
  const cards: DeckBoard['cards'] = {}
  for (const s of p.stacks()) {
    if (!s.active_image || !hasPoster(s.kind) || isSlides(s)) continue
    cards[s.id] = { versions: p.stackImages(s.id).map((i) => i.id), current: s.active_image, label: s.label || s.id }
  }
  return { cards }
}

/** The pictures offered to the model: each source card's current version, and with `versions` its other versions. */
function offered(p: Project, board: DeckBoard, sources: string[], versions: boolean) {
  const out: { card: string; version: string; label: string; prompt: string; op: string; current: boolean; variationOf: string; n: number }[] = []
  for (const id of sources) {
    const c = board.cards[id]
    const s = p.stack(id)
    if (!c || !s) continue
    const ids = versions ? c.versions.slice(-MAX_VERSIONS) : [c.current]
    for (const v of ids) {
      const img = p.image(v)
      if (!img) continue
      out.push({ card: id, version: v, label: c.label, prompt: img.prompt.slice(0, 300), op: img.op, current: v === c.current, variationOf: s.origin && board.cards[s.origin] ? s.origin : '', n: c.versions.indexOf(v) + 1 })
    }
  }
  return out
}

/** The cards a new deck is made from: the selection's picture cards, and with `variations` the cards made from them. */
function gatherSources(p: Project, board: DeckBoard, stacks: string[], variations: boolean) {
  const picked = stacks.filter((id) => board.cards[id])
  if (!variations) return picked
  const set = new Set(picked)
  for (const s of p.stacks()) if (s.origin && set.has(s.origin) && board.cards[s.id]) set.add(s.id)
  return [...set]
}

// -- rendering ----------------------------------------------------------------------------------------------------------

async function picData(file: string) {
  const buf = await sharp(file).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 86, alphaQuality: 90 }).toBuffer()
  return `data:image/webp;base64,${buf.toString('base64')}`
}

/** The deck as the page draws it, and each picture's file (for the poster). */
async function deckView(p: Project, d: SlideDeck, board: DeckBoard) {
  const pics: Record<string, PicView> = {}
  const files: Record<string, string> = {}
  for (const id of deckPictures(d, board)) {
    const img = p.image(id)
    if (!img?.stack) continue
    const c = board.cards[img.stack]
    files[id] = p.imagePath(img)
    pics[id] = { src: await picData(files[id]), w: img.w, h: img.h, label: c?.label ?? '', prompt: img.prompt, n: (c?.versions.indexOf(id) ?? 0) + 1, op: img.op }
  }
  const slides = d.slides.map((s) => {
    const input: SlideInput = {
      id: s.id, layout: s.layout, title: s.title, text: s.text,
      items: s.items.map((i) => ({ pic: i.version ?? board.cards[i.card]?.current ?? '', caption: i.caption ?? '' })).filter((i) => pics[i.pic]),
    }
    if (s.layout === 'versions') {
      const c = board.cards[s.items[0]?.card ?? '']
      input.versions = { pics: slidePictures(s, board).filter((id) => pics[id]), current: s.items[0]?.version ?? c?.current ?? '' }
    }
    return layOut(input)
  })
  const view: DeckView = { title: d.title, theme: d.theme, showPrompts: d.showPrompts, project: p.name, made: new Date().toISOString().slice(0, 10), slides, pics }
  return { view, files }
}

export function readDeck(p: Project, img: ImageRow | null): SlideDeck {
  const f = img?.media?.type === 'slides' ? img.media.files.deck : ''
  if (!f) throw new Error('Not a slide card')
  return JSON.parse(fs.readFileSync(p.abs(f), 'utf8')) as SlideDeck
}

function current(p: Project, stack: string) {
  const s = p.stack(stack)
  if (!isSlides(s) || !s!.active_image) throw new Error('Not a slide card')
  const img = p.image(s!.active_image)!
  return { s: s!, img, deck: readDeck(p, img), sources: ((img.media?.meta?.sources as string[] | undefined) ?? []).filter((x) => typeof x === 'string') }
}

/** A new version of a slide card holding `deck`: the spec, the page and the poster (slide 1). */
export async function addDeckVersion(p: Project, stack: string, deck: SlideDeck, o: { op: ImageRow['op']; prompt: string; parents?: string[]; sources: string[]; params?: Record<string, unknown> }) {
  const board = deckBoard(p)
  const { view, files } = await deckView(p, deck, board)
  const base = newId()
  const deckFile = `images/${base}.deck.json`
  const htmlFile = `images/${base}.html`
  fs.writeFileSync(path.join(p.folder, deckFile), JSON.stringify(deck, null, 1))
  fs.writeFileSync(path.join(p.folder, htmlFile), pageHtml(view))
  const poster = await sharp(await posterPng(view, view.slides[0], files)).webp({ quality: 90 }).toBuffer()
  const meta: SlidesMeta & { sources: string[] } = { slides: deck.slides.length, pictures: Object.keys(view.pics).length, sources: o.sources }
  const img = await p.addImage({ data: poster, op: o.op, stack, parents: o.parents ?? [], prompt: o.prompt, params: o.params ?? {}, media: { type: 'slides', files: { deck: deckFile, html: htmlFile }, meta: { ...meta } } })
  const s = p.stack(stack)!
  p.updateStack(stack, { active_image: img.id, busy: false, status: '', error: '', ...(s.w ? {} : cardSize(SLIDE_W, SLIDE_H)) })
  p.touch()
  return img
}

// -- the model's instructions --------------------------------------------------------------------------------------------

const layoutTable = () =>
  (Object.keys(SLIDE_LAYOUTS) as SlideLayout[]).map((l) => `- "${l}" (${SLIDE_LAYOUTS[l].min}–${SLIDE_LAYOUTS[l].max} items): ${SLIDE_LAYOUTS[l].help}`).join('\n')

const SHAPE =
  '{"title": "deck title", "theme": "dark" or "light", "showPrompts": true or false, "slides": [{"id": "s1", "layout": "...", ' +
  '"title": "short slide title", "text": "optional short notes", "items": [{"card": "card id", "version": "version id, only for a version that is not the current one", "caption": "optional"}]}]}'

const RULES =
  'Rules: use only the card and version ids listed. Keep titles short (at most 8 words), text at most 2 short lines or 3 ' +
  'bullets ("- " lines), captions at most 6 words (leave the caption out to show the card name). Do not describe the ' +
  'pictures at length: the reviewer sees them. A card and its variations belong together on their own "variations" slide, ' +
  'the original first; show every variation listed unless the request asks you to pick. A card without variations goes ' +
  'on a "grid" slide with other such cards, or a "hero" slide when it stands alone. Use "versions" only when the request ' +
  'is about history or versions. Start with a "cover" only for decks of 3 or more slides or when asked. "Page" or ' +
  '"ideation page" means the whole card, not one slide: make exactly one slide only when the request says one slide or ' +
  'a single slide. ' +
  `At most ${MAX_SLIDES} slides. "showPrompts" is true only when the request asks to show the prompts. "theme" is dark ` +
  'unless asked for light.'

type Offer = ReturnType<typeof offered>

function pictureList(list: Offer) {
  return list
    .map((o, i) => `${i + 1}. card "${o.card}" ("${o.label}"), version "${o.version}" (v${o.n}${o.current ? ', current' : ''}, ${o.op})${o.variationOf ? `, a variation of card "${o.variationOf}"` : ''}${o.prompt ? `; prompt: ${JSON.stringify(o.prompt)}` : ''}`)
    .join('\n')
}

/** Small thumbnails of the offered pictures, in the list's order. */
async function thumbs(p: Project, list: Offer) {
  return Promise.all(list.slice(0, MAX_SHOWN).map(async (o) => ({ data: await sharp(p.imagePath(p.image(o.version)!)).resize(384, 384, { fit: 'inside' }).webp({ quality: 80 }).toBuffer(), mime: 'image/webp' })))
}

const intro =
  'You lay out slides for a game-art studio: an ideation page that the art director (the reviewer) looks at to pick ' +
  'directions. You never write HTML: you return a JSON spec that Artex renders with its own 16:9 template.\n' +
  `Layouts:\n${layoutTable()}\n`

function makePrompt(text: string, list: Offer) {
  return (
    intro +
    `Pictures you can use (the attached images are the first ${Math.min(list.length, MAX_SHOWN)}, in this order):\n${pictureList(list)}\n` +
    `${RULES}\nRequest: ${text || 'Make an ideation page of these pictures.'}\n` +
    `Return ONLY JSON: ${SHAPE}`
  )
}

function deckEditPrompt(deck: SlideDeck, text: string, list: Offer) {
  return (
    intro +
    `The deck now:\n${JSON.stringify(deck)}\n` +
    `Pictures you can use (the attached images are the first ${Math.min(list.length, MAX_SHOWN)}, in this order):\n${pictureList(list)}\n` +
    `${RULES}\nChange the deck as asked and nothing else. Every slide you are not asked to change stays exactly as it is, ` +
    'with the same id and in the same order. New slides get new ids (s followed by a number not used yet). Pages are ' +
    'numbered from 1 in the order of "slides".\n' +
    `Request: ${text}\n` +
    `Return ONLY JSON: {"deck": ${SHAPE}, "changed": ["ids of slides you changed or added"], "deleted": ["ids of slides you removed"]}`
  )
}

function pageEditPrompt(deck: SlideDeck, slide: Slide, text: string, list: Offer) {
  const n = deck.slides.findIndex((s) => s.id === slide.id) + 1
  return (
    intro +
    `The deck (for context; only page ${n} changes):\n${JSON.stringify(deck)}\n` +
    `Page ${n}, the one to change:\n${JSON.stringify(slide)}\n` +
    `Pictures you can use (the attached images are the first ${Math.min(list.length, MAX_SHOWN)}, in this order):\n${pictureList(list)}\n` +
    `${RULES}\nChange only this page, as asked; keep what the request does not mention. You may change its layout.\n` +
    `Request: ${text}\n` +
    'Return ONLY JSON: {"layout": "...", "title": "...", "text": "...", "items": [{"card": "...", "version": "...", "caption": "..."}]}'
  )
}

// -- which page an edit is about ----------------------------------------------------------------------------------------

/** A page the text names ("page 2", "slide 3", "the cover", "the variations page", "the last page"), or '' when it
 *  names none or more than one. */
export function namedPage(deck: SlideDeck, text: string): string {
  const t = text.toLowerCase()
  const n = /\b(?:page|slide)\s*(?:#|no\.?\s*)?(\d{1,2})\b/.exec(t)
  if (n) return deck.slides[Number(n[1]) - 1]?.id ?? ''
  const ord = /\b(first|second|third|fourth|fifth|last)\s+(?:page|slide)\b/.exec(t)
  if (ord) {
    const i = ord[1] === 'last' ? deck.slides.length - 1 : ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(ord[1])
    return deck.slides[i]?.id ?? ''
  }
  for (const l of Object.keys(SLIDE_LAYOUTS) as SlideLayout[]) {
    if (!new RegExp(l === 'cover' ? '\\bcover\\b' : `\\b${l} (page|slide)\\b`).test(t)) continue
    const hits = deck.slides.filter((s) => s.layout === l)
    if (hits.length === 1) return hits[0].id
  }
  return ''
}

/** Asking for a page operation ("add a page", "delete page 3", "move…") goes to the whole deck even with a page named. */
const deckOp = (text: string) => /\b(add|insert|new|delete|remove|drop|move|reorder|swap|duplicate|copy)\b[^.]*\b(page|slide)s?\b/i.test(text)

// -- jobs ---------------------------------------------------------------------------------------------------------------

interface SlidesPayload {
  stack: string
  mode: 'make' | 'edit'
  text: string
  display: string
  sources: string[]
  versions: boolean
  prompts: boolean
  /** edit: the slide id it is aimed at ('' for the whole deck). */
  page: string
}

const refToken = /\{\{ref:([\w-]+)\}\}/g
const refsOf = (text: string) => [...new Set([...text.matchAll(refToken)].map((m) => m[1]))]
const readable = (p: Project, text: string) => text.replace(refToken, (_, id) => `@${p.stack(id)?.label || id}`).trim()
/** For the model: a pasted card becomes its id, so it can use it. */
const forModel = (p: Project, text: string) => text.replace(refToken, (_, id) => `card "${id}" ("${p.stack(id)?.label || id}")`).trim()

export interface MakeSlides {
  stacks: string[]
  text?: string
  variations?: boolean
  versions?: boolean
  prompts?: boolean
}

/** Make slides: a new slide card beside the selection; the deck is written by a job. Returns the card's id. */
export function runMakeSlides(p: Project, r: MakeSlides) {
  const board = deckBoard(p)
  const text = String(r.text ?? '')
  const stacks = [...new Set([...(r.stacks ?? []), ...refsOf(text)])]
  const sources = gatherSources(p, board, stacks, r.variations !== false)
  if (!sources.length) throw new Error('Select the cards with pictures to put on the slides')
  const label = readable(p, text).slice(0, 60) || 'Slides'
  const s = p.insertStack('slides', { kind: 'slides', label, busy: true, status: 'Writing the slides…', origin: sources[0] })
  const size = cardSize(SLIDE_W, SLIDE_H)
  if (p.stack(sources[0])?.x != null) placeBeside(p, sources[0], [{ id: s.id, ...size }])
  else placeLoose(p, [{ id: s.id, ...size }])
  p.touch()
  queue.enqueue(p, 'Make slides', 'Slides ready', [
    { type: 'slides', payload: { stack: s.id, mode: 'make', text: forModel(p, text), display: readable(p, text), sources, versions: !!r.versions, prompts: !!r.prompts, page: '' } satisfies SlidesPayload },
  ])
  return s.id
}

/** Edit a slide card by prompt (the prompt bar's Edit): aimed at `page` when given, else at a page the text names,
 *  else the whole deck. */
export function runSlidesEdit(p: Project, stack: string, text: string, page = '') {
  const { s, deck, sources } = current(p, stack)
  if (s.busy) throw new Error('This card is busy')
  if (!text.trim()) throw new Error('Say what to change')
  const plain = readable(p, text)
  const target = deckOp(plain) ? '' : namedPage(deck, plain) || (deck.slides.some((x) => x.id === page) ? page : '')
  const more = refsOf(text).filter((id) => deckBoard(p).cards[id])
  p.updateStack(stack, { busy: true, error: '', status: target ? `Changing ${slideName(deck, target).split(' · ')[0].toLowerCase()}…` : 'Changing the slides…' })
  p.touch()
  queue.enqueue(p, 'Edit slides', 'Slides changed', [
    { type: 'slides', payload: { stack, mode: 'edit', text: forModel(p, text), display: plain, sources: [...new Set([...sources, ...deck.slides.flatMap((x) => x.items.map((i) => i.card)), ...more])], versions: true, prompts: deck.showPrompts, page: target } satisfies SlidesPayload },
  ])
  return { wait: stack }
}

queue.register<SlidesPayload>('slides', {
  async run(p, j) {
    const board = deckBoard(p)
    const sources = j.sources.filter((id) => board.cards[id])
    if (!sources.length) throw new Error('The cards these slides were made from are gone')
    const list = offered(p, board, sources, j.mode === 'edit' || j.versions)
    const images = await thumbs(p, list)
    if (j.mode === 'make') {
      const { data, usage } = await askJson(makePrompt(j.text, list), images)
      const deck = cleanDeck(data, board)
      if (j.prompts) deck.showPrompts = true
      await addDeckVersion(p, j.stack, deck, { op: 'generate', prompt: j.display || 'Ideation slides', sources, params: { chat_model: roleRef('text'), usage } })
      return
    }
    const { img, deck } = current(p, j.stack)
    if (j.page) {
      const old = deck.slides.find((s) => s.id === j.page)
      if (!old) throw new Error('That page is gone')
      const { data, usage } = await askJson(pageEditPrompt(deck, old, j.text, list), images)
      // The page is cleaned alone (as a one-slide deck), then swapped in: the other pages are never touched.
      const page = cleanDeck({ ...deck, slides: [{ ...(data as object), id: old.id }] }, board).slides[0]
      const next = replaceSlide(deck, old.id, page)
      await addDeckVersion(p, j.stack, next, { op: 'edit', prompt: `${slideName(deck, old.id).split(' · ')[0]}: ${j.display}`, parents: [img.id], sources, params: { page: old.id, chat_model: roleRef('text'), usage } })
      return
    }
    const { data, usage } = await askJson<{ deck?: unknown; changed?: unknown; deleted?: unknown }>(deckEditPrompt(deck, j.text, list), images)
    const next = keepUntouched(deck, cleanDeck(data.deck ?? data, board), data.changed, data.deleted)
    await addDeckVersion(p, j.stack, next, { op: 'edit', prompt: j.display, parents: [img.id], sources, params: { chat_model: roleRef('text'), usage } })
  },
  fail: (p, j, error) => {
    p.updateStack(j.stack, { busy: false, status: '', error })
    p.touch()
  },
})

/** A whole-deck edit, checked: a slide the model did not list as changed comes back exactly as it was, and one it
 *  dropped without listing it as deleted is put back where it was. */
export function keepUntouched(old: SlideDeck, next: SlideDeck, changed: unknown, deleted: unknown): SlideDeck {
  const ch = new Set(Array.isArray(changed) ? changed.map(String) : [])
  const del = new Set(Array.isArray(deleted) ? deleted.map(String) : [])
  const before = new Map(old.slides.map((s) => [s.id, s]))
  const slides = next.slides.map((s) => (before.has(s.id) && !ch.has(s.id) ? before.get(s.id)! : s))
  old.slides.forEach((s, i) => {
    if (del.has(s.id) || slides.some((x) => x.id === s.id)) return
    slides.splice(Math.min(i, slides.length), 0, s)
  })
  return { ...next, slides: slides.slice(0, MAX_SLIDES) }
}

// -- page operations (no AI) ----------------------------------------------------------------------------------------------

export type SlidesOp =
  | { op: 'move'; id: string; to: number }
  | { op: 'delete'; id: string }
  | { op: 'duplicate'; id: string }
  | { op: 'theme'; theme: 'dark' | 'light' }
  | { op: 'prompts'; on: boolean }

export async function slidesOp(p: Project, stack: string, o: SlidesOp) {
  const { s, img, deck, sources } = current(p, stack)
  if (s.busy) throw new Error('This card is busy')
  const name = 'id' in o ? slideName(deck, o.id).split(' · ')[0] : ''
  const [next, prompt] =
    o.op === 'move' ? [moveSlide(deck, o.id, o.to), `Moved ${name.toLowerCase()} to page ${o.to + 1}`]
    : o.op === 'delete' ? [deleteSlide(deck, o.id), `Deleted ${name.toLowerCase()}`]
    : o.op === 'duplicate' ? [duplicateSlide(deck, o.id), `Duplicated ${name.toLowerCase()}`]
    : o.op === 'theme' ? [{ ...deck, theme: o.theme === 'light' ? 'light' : 'dark' } as SlideDeck, `${o.theme === 'light' ? 'Light' : 'Dark'} theme`]
    : [{ ...deck, showPrompts: !!o.on }, o.on ? 'Prompts shown' : 'Prompts hidden']
  const v = await addDeckVersion(p, stack, next, { op: 'edit', prompt, parents: [img.id], sources })
  return v.id
}

// -- export --------------------------------------------------------------------------------------------------------------

/** The page files of slide cards, named after them (one alone, several zipped). */
export function slidesFiles(p: Project, stackIds: string[]) {
  const used = new Set<string>()
  const files: { name: string; data: Buffer }[] = []
  for (const id of stackIds) {
    const s = p.stack(id)
    const img = s?.active_image ? p.image(s.active_image) : null
    const file = img?.media?.type === 'slides' ? img.media.files.html : ''
    if (!s || !file) continue
    const base = (s.label || s.id).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'slides'
    let name = `${base}.html`
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base}_${k}.html`
    used.add(name.toLowerCase())
    files.push({ name, data: fs.readFileSync(p.abs(file)) })
  }
  if (!files.length) throw new Error('No slides to export')
  return files
}

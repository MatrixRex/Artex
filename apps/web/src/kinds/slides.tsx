/** Slide card (docs/review-pages.md): a deck of 16:9 slides the agent wrote (server slides.ts), shown on the board as its
 *  poster (slide 1). Play runs the page live in the card, in a sandboxed frame; double-click opens Slides view: the page
 *  over the card, a page list (go, move, duplicate, delete), theme and prompts. The page tells Artex which slide it shows
 *  (postMessage), so the prompt bar's edit goes to that page. Every change is a new version. */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Pause, Play, Presentation, Trash2 } from 'lucide-react'
import { api, currentProjectId, fileUrl } from '../lib/api'
import type { BoardStack, SlideDeck } from '../lib/types'
import { IconButton, PanelHeader, Segmented, Toggle } from '../components/ui'
import { attempt, useStudio } from '../studio/store'
import { BarSep } from '../studio/contextBar'
import { boardView } from '../studio/boardView'
import { afterRender } from '../leafer/afterRender'
import type { BoardCtx } from '../leafer/boardCtx'
import type { CardAction } from '../studio/CardActions'
import type { KindActions, KindView, OpenView, OverlayBox } from './types'
import { CANVAS } from '../lib/palette'

export type SlidesOp =
  | { op: 'move'; id: string; to: number }
  | { op: 'delete'; id: string }
  | { op: 'duplicate'; id: string }
  | { op: 'theme'; theme: 'dark' | 'light' }
  | { op: 'prompts'; on: boolean }

const filesOf = (s: BoardStack | undefined) => (s?.image?.media?.type === 'slides' ? s.image.media.files : null)
export const isSlides = (s: BoardStack | undefined) => !!filesOf(s)
const pageUrl = (s: BoardStack, page?: string | null) => `${fileUrl(filesOf(s)!.html)}${page ? `#slide=${page}` : ''}`
export const slidesExportUrl = (ids: string[]) => `/api/p/${encodeURIComponent(currentProjectId())}/slides-export?stacks=${ids.map(encodeURIComponent).join(',')}`

// -- the deck of a card's version (its spec file, fetched once per file) ---------------------------------------------------

const decks = new Map<string, Promise<SlideDeck>>()
function loadDeck(file: string) {
  let d = decks.get(file)
  if (!d) {
    d = fetch(fileUrl(file)).then((r) => (r.ok ? (r.json() as Promise<SlideDeck>) : Promise.reject(new Error(`The slides could not be read (${r.status})`))))
    d.catch(() => decks.delete(file))
    decks.set(file, d)
  }
  return d
}

export function useDeck(s: BoardStack | undefined): SlideDeck | null {
  const file = filesOf(s)?.deck ?? ''
  const [deck, setDeck] = useState<{ file: string; deck: SlideDeck } | null>(null)
  useEffect(() => {
    if (!file) return
    let gone = false
    loadDeck(file).then((d) => !gone && setDeck({ file, deck: d }), () => {})
    return () => {
      gone = true
    }
  }, [file])
  return deck && deck.file === file ? deck.deck : null
}

/** "Page 2 · The prop set". */
export const pageName = (d: SlideDeck | null, id: string | null | undefined) => {
  const i = d && id ? d.slides.findIndex((s) => s.id === id) : -1
  return i < 0 ? '' : `Page ${i + 1} · ${d!.slides[i].title || d!.slides[i].layout}`
}

// -- which slide each card shows, and which card plays -------------------------------------------------------------------

/** pages: the slide on show per card (from its page, or picked in Slides view; null: the whole deck). playing: the card
 *  running its page in place. */
export const useSlides = create<{ pages: Record<string, string | null>; playing: string | null; card: string | null }>(() => ({ pages: {}, playing: null, card: null }))

/** The page's frames by window, so a message says which card it came from. */
const frames = new Map<Window, string>()
let listening = false
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('message', (e) => {
    const m = (e.data as { artexSlides?: { slide?: string } } | null)?.artexSlides
    const id = e.source ? frames.get(e.source as Window) : undefined
    if (!m?.slide || !id) return
    if (useSlides.getState().pages[id] !== m.slide) useSlides.setState((st) => ({ pages: { ...st.pages, [id]: m.slide! } }))
  })
}

export const setPage = (card: string, page: string | null) => useSlides.setState((st) => ({ pages: { ...st.pages, [card]: page } }))

/** The card's page in a frame, sandboxed by the server (no same-origin access, no network). It opens on the card's page
 *  and follows it when it is picked here. */
function SlideFrame({ s, className, style }: { s: BoardStack; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const page = useSlides((st) => st.pages[s.id])
  // Only a new version reloads the frame (opening on the page shown); the page moves by message.
  const html = filesOf(s)?.html
  const [url, setUrl] = useState(() => pageUrl(s, page))
  useEffect(() => {
    if (html) setUrl(pageUrl(s, useSlides.getState().pages[s.id]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html])
  useEffect(() => {
    listen()
    const w = ref.current?.contentWindow
    if (!w) return
    frames.set(w, s.id)
    return () => {
      frames.delete(w)
    }
  }, [s.id, url])
  useEffect(() => {
    if (page) ref.current?.contentWindow?.postMessage({ artexSlides: { go: page } }, '*')
  }, [page])
  // No sandbox attribute: the server's CSP header sandboxes the page already (an opaque origin, its own inline script
  // only, no network), and some embedded browsers refuse to load a frame that has one.
  return <iframe ref={ref} src={url} title={s.label || 'Slides'} referrerPolicy="no-referrer" className={className} style={style} />
}

// -- on the board: Play runs the page in the card ------------------------------------------------------------------------

const stopPlaying = () => useSlides.setState({ playing: null })

function SlidesControls({ s, box, selected }: { s: BoardStack; box: OverlayBox; selected: boolean }) {
  const playing = useSlides((st) => st.playing === s.id)
  const open = useSlides((st) => st.card === s.id)
  useEffect(() => {
    if (!playing) return
    const key = (e: KeyboardEvent) => e.key === 'Escape' && stopPlaying()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [playing])
  if (open || !filesOf(s)) return null
  if (playing)
    return (
      <div className="pointer-events-auto absolute overflow-hidden rounded-xs ring-1 ring-sel" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <SlideFrame s={s} className="size-full border-0 bg-canvas" />
        <button className="absolute right-1 top-1 grid size-5 place-items-center rounded-inner bg-scrim/60 text-fg-2 transition hover:bg-hover hover:text-fg active:bg-press" title="Stop (Esc): show the poster again" onClick={stopPlaying}>
          <Pause className="size-3" />
        </button>
      </div>
    )
  return (
    <div className="pointer-events-auto absolute flex items-center gap-1 rounded-btn bg-scrim/60 px-1 py-0.5 text-caption text-fg-2" style={{ left: box.x + 6, top: box.y + box.h - 26 }} onPointerDown={(e) => e.stopPropagation()}>
      <button className="grid size-5 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press" title="Play: the live page in the card (Esc stops)" onClick={() => useSlides.setState({ playing: s.id })}>
        <Play className="size-3" />
      </button>
      {selected && <span className="pr-1">{s.image?.media?.meta?.slides as number} pages</span>}
    </div>
  )
}

// -- Slides view (the open view) -----------------------------------------------------------------------------------------

const closeView = () => useSlides.setState({ card: null })

const slidesOpen: OpenView = {
  id: 'slides',
  label: 'Slides view',
  hint: 'The live page over the card, its pages, theme and prompts (double-click)',
  icon: Presentation,
  toolbar: true,
  useCard: () => useSlides((s) => s.card),
  card: () => useSlides.getState().card,
  opens: (_b, card) => isSlides(card.stack),
  enter: (b, card) => {
    useSlides.setState({ card: card.stack.id, playing: null })
    b.app.editor.select(card)
    // The deck large: the board zooms to the open card.
    boardView()?.zoomToSelectionOrFit()
  },
  exit: closeView,
  bar: SlidesBar,
  inspector: SlidesInspector,
  overlay: SlidesOverlay,
  promptBar: true,
  onKey(_b, e) {
    if (!useSlides.getState().card) return false
    if (e.key === 'Escape') return closeView(), true
    return false
  },
  doubleTap: () => true,
}

/** The page over the card where it is on screen (measured after every board render). */
function SlidesOverlay({ b }: { b: BoardCtx }) {
  const id = useSlides((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const card = id ? b.sync.cards.get(id) : undefined
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  useEffect(() => {
    if (!card) return setBox(null)
    return afterRender(b.app, () => {
      const r = card.worldBoxBounds
      setBox((p) => (p && p.x === r.x && p.y === r.y && p.w === r.width && p.h === r.height ? p : { x: r.x, y: r.y, w: r.width, h: r.height }))
    })
  }, [card, b])
  if (!box || !s || !isSlides(s)) return null
  return (
    <div
      className="absolute z-(--z-ui) overflow-hidden rounded-pop ring-1 ring-sel"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <SlideFrame s={s} className="size-full border-0 bg-canvas" />
    </div>
  )
}

const op = (id: string, o: SlidesOp) => attempt(() => api.slidesOp(id, o))

/** The context bar in Slides view: the page on show (previous / next), theme, prompts, export, Done. */
function SlidesBar() {
  const id = useSlides((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const deck = useDeck(s)
  const page = useSlides((st) => (id ? st.pages[id] : null))
  if (!id || !s) return null
  const i = deck ? Math.max(0, deck.slides.findIndex((x) => x.id === page)) : 0
  const go = (k: number) => deck && setPage(id, deck.slides[Math.max(0, Math.min(deck.slides.length - 1, i + k))].id)
  return (
    <>
      <Presentation className="size-3.5 shrink-0 text-fg-faint" />
      <span className="shrink-0 truncate font-medium text-fg">{s.label || 'Slides'}</span>
      <BarSep />
      <IconButton icon={ChevronLeft} label="Previous page" size="sm" disabled={!deck || i === 0} onClick={() => go(-1)} />
      <span className="min-w-0 max-w-64 truncate tabular-nums text-fg-2">{deck ? pageName(deck, deck.slides[i]?.id) : 'Loading…'}</span>
      <span className="shrink-0 tabular-nums text-fg-faint">{deck ? `${i + 1} / ${deck.slides.length}` : ''}</span>
      <IconButton icon={ChevronRight} label="Next page" size="sm" disabled={!deck || i >= deck.slides.length - 1} onClick={() => go(1)} />
      <BarSep />
      {deck && (
        <Segmented
          className="w-28 shrink-0"
          value={deck.theme}
          onChange={(v) => v !== deck.theme && void op(id, { op: 'theme', theme: v })}
          options={[
            { value: 'dark', label: 'Dark', title: 'Dark page (a new version)' },
            { value: 'light', label: 'Light', title: 'Light page (a new version)' },
          ]}
        />
      )}
      {deck && (
        <button className={`bar-btn h-6 ${deck.showPrompts ? 'bar-btn-on' : ''}`} disabled={s.busy} title="Show the prompts under the pictures when the page opens (a new version)" onClick={() => void op(id, { op: 'prompts', on: !deck.showPrompts })}>
          Prompts
        </button>
      )}
      <BarSep />
      <a className="btn-ghost btn-sm" href={slidesExportUrl([id])} title="The page as one HTML file: opens in any browser, offline">
        <Download className="size-3" /> HTML file
      </a>
      <button className="btn-ghost btn-sm" title="Open the page in a browser tab" onClick={() => window.open(pageUrl(s, page), '_blank', 'noopener')}>
        <ExternalLink className="size-3" /> Open
      </button>
      <span className="hidden min-w-0 truncate text-fg-faint @3xl:inline">Edits in the prompt bar go to the page on show</span>
      <button className="btn-primary btn-sm ml-auto" onClick={closeView}>
        Done
      </button>
    </>
  )
}

function SlidesInspector() {
  const id = useSlides((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  if (!s) return null
  return (
    <>
      <PanelHeader icon={Presentation} iconClass="text-fg-muted">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-body font-medium text-fg">{s.label || 'Slides'}</div>
          <div className="text-caption text-fg-faint">Slides view · Esc closes</div>
        </div>
      </PanelHeader>
      <SlidesFacts s={s} />
      <PageList s={s} />
    </>
  )
}

/** The pages as list rows: click goes there; on hover move up / down, duplicate, delete (each a new version). */
function PageList({ s }: { s: BoardStack }) {
  const deck = useDeck(s)
  const page = useSlides((st) => st.pages[s.id])
  if (!deck) return null
  const on = page ?? deck.slides[0]?.id
  return (
    <section className="flex flex-col py-1">
      <div className="flex h-8 items-center px-3 text-caption font-medium text-fg-muted">Pages</div>
      {deck.slides.map((x, i) => (
        <div key={x.id} className={`group flex cursor-default items-center gap-2 py-1 pr-2 pl-3 text-callout ${x.id === on ? 'bg-sel/15' : 'hover:bg-hover'}`} onClick={() => setPage(s.id, x.id)}>
          <span className="w-4 shrink-0 text-right tabular-nums text-fg-faint">{i + 1}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-fg-2">{x.title || 'Untitled'}</span>
            <span className="block text-caption text-fg-faint">
              {x.layout} · {x.layout === 'versions' ? 'versions of 1 card' : `${x.items.length} picture${x.items.length === 1 ? '' : 's'}`}
            </span>
          </span>
          <span className="hidden shrink-0 group-hover:flex" onClick={(e) => e.stopPropagation()}>
            <IconButton icon={ArrowUp} label="Move up" size="sm" disabled={i === 0 || s.busy} onClick={() => void op(s.id, { op: 'move', id: x.id, to: i - 1 })} />
            <IconButton icon={ArrowDown} label="Move down" size="sm" disabled={i === deck.slides.length - 1 || s.busy} onClick={() => void op(s.id, { op: 'move', id: x.id, to: i + 1 })} />
            <IconButton icon={Copy} label="Duplicate" size="sm" disabled={s.busy} onClick={() => void op(s.id, { op: 'duplicate', id: x.id })} />
            <IconButton icon={Trash2} label="Delete" size="sm" disabled={deck.slides.length < 2 || s.busy} onClick={() => void op(s.id, { op: 'delete', id: x.id })} />
          </span>
        </div>
      ))}
    </section>
  )
}

/** What the version holds, and its theme and prompts (each change a new version). */
function SlidesFacts({ s }: { s: BoardStack }) {
  const deck = useDeck(s)
  const meta = s.image?.media?.meta as { slides?: number; pictures?: number } | undefined
  if (!meta) return null
  return (
    <section className="flex flex-col gap-2 border-b border-line bg-raised px-3 py-2 text-callout text-fg-muted">
      <div className="flex items-center gap-2">
        <Presentation className="size-3.5 shrink-0 text-fg-faint" />
        <span>
          {meta.slides} page{meta.slides === 1 ? '' : 's'} · {meta.pictures} picture{meta.pictures === 1 ? '' : 's'} · 16:9
        </span>
      </div>
      {deck && (
        <div className="flex items-center gap-2">
          <Segmented
            className="flex-1"
            value={deck.theme}
            onChange={(v) => v !== deck.theme && void op(s.id, { op: 'theme', theme: v })}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
            ]}
          />
          <Toggle on={deck.showPrompts} title="Show the prompts under the pictures when the page opens" onChange={(on) => void op(s.id, { op: 'prompts', on })}>
            Prompts
          </Toggle>
        </div>
      )}
      <div className="text-caption text-fg-faint">Change it with the prompt bar: the whole deck, or the page on show in Slides view.</div>
    </section>
  )
}

// -- the kind ------------------------------------------------------------------------------------------------------------

function slidesActions(s: BoardStack): KindActions {
  if (!filesOf(s)) return {}
  const tools: CardAction[] = [
    { label: 'Play in the card', icon: Play, hint: 'The live page on the board (Esc stops)', run: () => useSlides.setState({ playing: s.id }), order: 30 },
    { label: 'Open in a browser tab', icon: ExternalLink, run: () => window.open(pageUrl(s, useSlides.getState().pages[s.id]), '_blank', 'noopener'), order: 31 },
  ]
  return { tools }
}

export const slidesView: KindView = {
  icon: Presentation,
  iconClass: 'text-fg-muted',
  look: { fill: CANVAS.card, stroke: CANVAS.cardEdge },
  labelRow: true,
  controls: SlidesControls,
  open: slidesOpen,
  actions: slidesActions,
  inspector: [SlidesFacts],
}

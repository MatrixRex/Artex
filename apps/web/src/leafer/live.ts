/** The live-draw budget (docs/card-system.md §2.3): the board shows posters, and only a few cards whose kind draws live
 *  (KindView.live: an animation, a video) are redrawn every frame. An animation plays while it is selected or hovered,
 *  or for every card on screen with Play all on; a video only after its Play button (usePlaying.started). At most
 *  MAX_LIVE at a time (selected first), none off screen, far out (the block tier) or while the window is hidden. The
 *  loop runs only while the board has a live kind's card. A playing card has `live` set (card.ts) and its kind's draw
 *  reads the time from it. */
import { create } from 'zustand'
import { EditorEvent, type App, type IUI } from 'leafer-editor'
import { studio, useStudio } from '../studio/store'
import { kindView } from '../kinds'
import { CardElement } from './card'
import type { LeaferSync } from './sync'

export const MAX_LIVE = 12
const KEY = 'artex.playAll'

function savedPlayAll() {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** playAll: every animation on screen plays; started: cards whose Play button was pressed (a video), and paused ones
 *  (an animation stopped while selected). */
export const usePlaying = create<{ playAll: boolean; started: Set<string>; paused: Set<string>; live: string[] }>(() => ({
  playAll: savedPlayAll(),
  started: new Set(),
  paused: new Set(),
  live: [],
}))

export function setPlayAll(on: boolean) {
  usePlaying.setState({ playAll: on })
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* not kept */
  }
}

/** Play / pause one card (its in-card button). */
export function togglePlay(id: string, play: boolean) {
  usePlaying.setState((s) => {
    const started = new Set(s.started)
    const paused = new Set(s.paused)
    if (play) {
      started.add(id)
      paused.delete(id)
    } else {
      started.delete(id)
      paused.add(id)
    }
    return { started, paused }
  })
}

/** Is a card playing now (for its controls). */
export const useIsPlaying = (id: string) => usePlaying((s) => s.live.includes(id))

export class LiveDriver {
  /** Cards whose kind draws live. */
  private ids = new Set<string>()
  private frame = 0
  private hover: string | null = null
  private playing = new Set<CardElement>()
  private offs: (() => void)[] = []

  constructor(
    private app: App,
    private sync: LeaferSync,
  ) {
    const collect = () => {
      this.ids = new Set((studio.get().board?.stacks ?? []).filter((s) => kindView(s.kind).live).map((s) => s.id))
      this.kick()
    }
    collect()
    this.offs.push(useStudio.subscribe((s, prev) => (s.board !== prev.board ? collect() : s.selected !== prev.selected && this.kick())))
    this.offs.push(usePlaying.subscribe(() => this.kick()))
    const onHover = () => {
      let u: IUI | null | undefined = app.editor.hoverTarget
      while (u && !(u instanceof CardElement)) u = u.parent
      const id = u instanceof CardElement ? u.stack.id : null
      if (id !== this.hover) {
        this.hover = id
        this.kick()
      }
    }
    app.editor.on(EditorEvent.HOVER, onHover)
    this.offs.push(() => app.editor.off(EditorEvent.HOVER, onHover))
    const onVis = () => this.kick()
    document.addEventListener('visibilitychange', onVis)
    this.offs.push(() => document.removeEventListener('visibilitychange', onVis))
  }

  dispose() {
    for (const off of this.offs) off()
    cancelAnimationFrame(this.frame)
    this.stopAll()
  }

  private kick() {
    if (!this.frame && this.ids.size) this.frame = requestAnimationFrame(this.tick)
    if (!this.ids.size) this.stopAll()
  }

  private stopAll() {
    for (const c of this.playing) this.stop(c)
    this.playing.clear()
    if (usePlaying.getState().live.length) usePlaying.setState({ live: [] })
  }

  private stop(c: CardElement) {
    c.live = null
    c.forceRender()
  }

  /** The cards that should play now, selected first, capped. */
  private wanted(): CardElement[] {
    if (document.hidden) return []
    const { playAll, started, paused } = usePlaying.getState()
    const selected = new Set(studio.get().selected)
    const view = this.app.tree.canvas.bounds
    const out: { c: CardElement; rank: number }[] = []
    for (const id of this.ids) {
      const c = this.sync.cards.get(id)
      if (!c || !c.visible) continue
      const live = kindView(c.stack.kind).live
      if (!live || (live.plays && !live.plays(c.stack))) continue
      const b = c.worldBoxBounds
      if (b.x > view.width || b.y > view.height || b.x + b.width < 0 || b.y + b.height < 0 || b.width < 24) continue
      const sel = selected.has(id)
      const on = started.has(id) || (live.auto && !paused.has(id) && (sel || this.hover === id || playAll))
      if (on) out.push({ c, rank: sel ? 0 : this.hover === id ? 1 : started.has(id) ? 2 : 3 })
    }
    return out.sort((a, b) => a.rank - b.rank).slice(0, MAX_LIVE).map((x) => x.c)
  }

  private tick = (now: number) => {
    this.frame = 0
    const want = new Set(this.wanted())
    for (const c of this.playing) if (!want.has(c)) this.stop(c)
    for (const c of want) {
      if (!c.live) c.live = { since: now, now }
      else c.live.now = now
      c.forceRender()
    }
    this.playing = want
    const ids = [...want].map((c) => c.stack.id)
    const prev = usePlaying.getState().live
    if (ids.length !== prev.length || ids.some((id, i) => id !== prev[i])) usePlaying.setState({ live: ids })
    // Keep going while something plays or could start (hover, a pan bringing one on screen).
    if (this.ids.size && !document.hidden) this.frame = requestAnimationFrame(this.tick)
  }
}

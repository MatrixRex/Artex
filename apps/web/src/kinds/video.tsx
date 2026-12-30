/** Video card (docs/card-system.md §3.5): an imported .mp4 / .webm, shown on the board as its poster. Its Play button
 *  plays it in the card (drawn from a <video> into the board, so it keeps the board's order and zoom), within the
 *  live-draw budget (leafer/live.ts). Double-click opens Video view: play, a scrubber, the in / out range, Set poster,
 *  Extract frame (a new image card) and Extract frames (a new animation card from in to out). The browser takes every
 *  poster and frame (kinds/videoFrames.ts). */
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { Clapperboard, Film, Image as ImageIcon, Pause, Play, Video } from 'lucide-react'
import { api, fileUrl } from '../lib/api'
import { videoMeta, type BoardStack } from '../lib/types'
import { PanelHeader, Segmented } from '../components/ui'
import { attempt, useStudio } from '../studio/store'
import { BarSep } from '../studio/contextBar'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { togglePlay, useIsPlaying } from '../leafer/live'
import type { CardAction } from '../studio/CardActions'
import type { CardElement } from '../leafer/card'
import { frameCanvas, framesSheet, isVideoFile, MAX_FRAMES, probeVideo, seek } from './videoFrames'
import type { KindActions, KindView, OpenView, OverlayBox } from './types'
import { CANVAS } from '../lib/palette'

const metaOf = (s: BoardStack) => videoMeta(s.image?.media)
const srcOf = (s: BoardStack) => {
  const f = s.image?.media?.files.video
  return f ? fileUrl(f) : ''
}
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`

// -- players: one <video> per card that plays or is open in Video view ------------------------------------------------

const players = new Map<string, { v: HTMLVideoElement; src: string }>()

/** The card's player (made on first use, muted and looping); it redraws the card when a frame is ready. */
function player(s: BoardStack): HTMLVideoElement | null {
  const src = srcOf(s)
  if (!src) return null
  const cur = players.get(s.id)
  if (cur && cur.src === src) return cur.v
  if (cur) dropPlayer(s.id)
  const v = document.createElement('video')
  v.muted = true
  v.loop = true
  v.playsInline = true
  v.preload = 'auto'
  v.src = src
  const redraw = () => mountedLeafer?.sync.cards.get(s.id)?.forceRender()
  v.addEventListener('loadeddata', redraw)
  v.addEventListener('seeked', redraw)
  const meta = metaOf(s)
  if (meta?.poster) v.currentTime = meta.poster
  players.set(s.id, { v, src })
  return v
}

function dropPlayer(id: string) {
  const p = players.get(id)
  if (!p) return
  p.v.pause()
  p.v.removeAttribute('src')
  p.v.load()
  players.delete(id)
}

/** The time shown on a card (its player's, else where its poster was taken). */
const timeOf = (s: BoardStack) => players.get(s.id)?.v.currentTime ?? metaOf(s)?.poster ?? 0

/** Re-render every `ms` while `on` (a time readout). */
function useTicker(on: boolean, ms = 200) {
  const [, set] = useState(0)
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => set((n) => n + 1), ms)
    return () => clearInterval(t)
  }, [on, ms])
}

// -- the frame actions ---------------------------------------------------------------------------------------------------

/** The frame at the card's current time, as a PNG data URL (the player is made and seeked first if needed). */
async function grabFrame(s: BoardStack) {
  const v = player(s)
  if (!v) throw new Error('This card has no video')
  if (v.readyState < 2) await new Promise((r) => v.addEventListener('loadeddata', r, { once: true }))
  await seek(v, v.currentTime)
  return { png: frameCanvas(v).toDataURL('image/png'), time: v.currentTime }
}

export const extractFrame = (s: BoardStack) =>
  attempt(async () => {
    const f = await grabFrame(s)
    return api.extractFrame(s.id, f.png, f.time)
  }, 'Extracting the frame')

export const setPoster = (s: BoardStack) =>
  attempt(async () => {
    const f = await grabFrame(s)
    return api.setPoster(s.id, f.png, f.time)
  }, 'Setting the poster')

export const extractFrames = (s: BoardStack, fps: number) =>
  attempt(async () => {
    const m = metaOf(s)
    if (!m) throw new Error('This card has no video')
    const from = m.in ?? 0
    const to = m.out ?? m.duration
    const sheet = await framesSheet(srcOf(s), from, to, fps)
    return api.extractFrames(s.id, sheet.png, sheet.grid, from, to)
  }, 'Extracting frames')

/** Videos dropped or imported: one video card each (the first into `into`, an empty card). */
export async function importVideoFiles(files: File[], at: { x: number; y: number }, into?: string) {
  for (const [i, f] of files.filter(isVideoFile).entries()) {
    await attempt(async () => {
      const { poster, meta } = await probeVideo(f)
      return api.addVideo(f, poster, meta, { x: at.x + i * 360, y: at.y }, i === 0 ? into : undefined)
    }, `Importing ${f.name}`)
  }
}

// -- Video view (the open view) ----------------------------------------------------------------------------------------

const useVideoView = create<{ card: string | null; rate: number }>(() => ({ card: null, rate: 12 }))

function closeView() {
  const id = useVideoView.getState().card
  useVideoView.setState({ card: null })
  // Kept only while it plays.
  const card = id ? mountedLeafer?.sync.cards.get(id) : null
  if (id && !card?.live) dropPlayer(id)
  card?.forceRender()
}

const videoOpen: OpenView = {
  id: 'video',
  label: 'Video view',
  hint: 'Scrub, set in / out and the poster, extract frames (double-click)',
  icon: Clapperboard,
  toolbar: true,
  useCard: () => useVideoView((s) => s.card),
  card: () => useVideoView.getState().card,
  opens: (_b, card) => !!metaOf(card.stack),
  enter: (b, card) => {
    useVideoView.setState({ card: card.stack.id })
    b.app.editor.select(card)
    player(card.stack)
  },
  exit: closeView,
  bar: VideoBar,
  inspector: VideoInspector,
  onKey(_b, e) {
    const id = useVideoView.getState().card
    if (!id) return false
    if (e.key === 'Escape') return closeView(), true
    if (e.key === ' ') {
      togglePlay(id, !mountedLeafer?.sync.cards.get(id)?.live)
      return true
    }
    return false
  },
  doubleTap: () => true,
}

/** The context bar in Video view: play, the scrubber and time, in / out, Set poster, the extracts and Done. */
function VideoBar() {
  const id = useVideoView((s) => s.card)
  const rate = useVideoView((s) => s.rate)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const playing = useIsPlaying(id ?? '')
  useTicker(!!id)
  const m = s && metaOf(s)
  if (!id || !s || !m) return null
  const v = players.get(id)?.v
  const t = v?.currentTime ?? 0
  const range = (u: { in?: number | null; out?: number | null }) => attempt(() => api.setVideoRange(id, u))
  return (
    <>
      <Video className="size-3.5 shrink-0 text-fg-faint" />
      <span className="shrink-0 truncate text-fg-2">
        <span className="font-medium text-fg">{s.label || 'Video'}</span>
      </span>
      <BarSep />
      <button className="btn-ghost btn-sm btn-icon" title={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={() => togglePlay(id, !playing)}>
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
      </button>
      <input
        type="range"
        className="w-44 shrink-0"
        min={0}
        max={m.duration || 0}
        step={1 / (m.fps || 30)}
        value={t}
        title="Scrub"
        onChange={(e) => {
          togglePlay(id, false)
          const p = player(s)
          if (p) {
            p.pause()
            p.currentTime = Number(e.target.value)
          }
        }}
      />
      <span className="shrink-0 tabular-nums text-fg-muted">
        {fmt(t)} / {fmt(m.duration)}
      </span>
      <BarSep />
      <button className="btn-ghost btn-sm" title={`Start of Extract frames${m.in != null ? ` (now ${fmt(m.in)})` : ''}`} onClick={() => range({ in: t })}>
        In{m.in != null && <span className="text-fg-faint"> {fmt(m.in)}</span>}
      </button>
      <button className="btn-ghost btn-sm" title={`End of Extract frames${m.out != null ? ` (now ${fmt(m.out)})` : ''}`} onClick={() => range({ out: t })}>
        Out{m.out != null && <span className="text-fg-faint"> {fmt(m.out)}</span>}
      </button>
      {(m.in != null || m.out != null) && (
        <button className="btn-ghost btn-sm" title="The whole video again" onClick={() => range({ in: null, out: null })}>
          Clear
        </button>
      )}
      <BarSep />
      <button className="btn-ghost btn-sm" title="Make this frame the board picture (a new version)" onClick={() => void setPoster(s)}>
        Set poster
      </button>
      <button className="btn-ghost btn-sm" title="A new image card with this frame" onClick={() => void extractFrame(s)}>
        <ImageIcon className="size-3" /> Extract frame
      </button>
      <Segmented
        className="w-28 shrink-0"
        value={String(rate)}
        onChange={(v) => useVideoView.setState({ rate: Number(v) })}
        options={[8, 12, 24].map((n) => ({ value: String(n), label: String(n), title: `${n} frames a second` }))}
      />
      <button className="btn-ghost btn-sm" title={`A new animation card: frames from in to out at ${rate} fps (at most ${MAX_FRAMES})`} onClick={() => void extractFrames(s, rate)}>
        <Film className="size-3" /> Extract frames
      </button>
      <button className="btn-primary btn-sm ml-auto" onClick={closeView}>
        Done
      </button>
    </>
  )
}

function VideoInspector() {
  const id = useVideoView((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  if (!s) return null
  return (
    <>
      <PanelHeader icon={Video} iconClass="text-fg-muted">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-body font-medium text-fg">{s.label || 'Video'}</div>
          <div className="text-caption text-fg-faint">Video view · Space plays, Esc closes</div>
        </div>
      </PanelHeader>
      <VideoFacts s={s} />
    </>
  )
}

/** What the version holds: length, size, fps (guessed), the range and where the poster is. */
function VideoFacts({ s }: { s: BoardStack }) {
  const m = metaOf(s)
  if (!m) return null
  return (
    <section className="flex flex-col gap-1 border-b border-line bg-raised px-3 py-2 text-callout text-fg-muted">
      <div className="flex items-center gap-2">
        <Video className="size-3.5 shrink-0 text-fg-faint" />
        <span>
          {fmt(m.duration)} · {m.w} × {m.h} · {m.fps} fps
        </span>
      </div>
      <div className="text-fg-faint">
        Poster at {fmt(m.poster ?? 0)}
        {(m.in != null || m.out != null) && ` · range ${fmt(m.in ?? 0)}–${fmt(m.out ?? m.duration)}`}
      </div>
    </section>
  )
}

// -- in-card controls ---------------------------------------------------------------------------------------------------

/** Play / pause and the time at the card's bottom left (a video plays only after its Play button). */
function VideoControls({ s, box: p, selected }: { s: BoardStack; box: OverlayBox; selected: boolean }) {
  const playing = useIsPlaying(s.id)
  useTicker(playing, 250)
  const m = metaOf(s)
  if (!m) return null
  return (
    <div className="pointer-events-auto absolute flex items-center gap-1 rounded-btn bg-scrim/60 px-1 py-0.5 text-caption text-fg-2" style={{ left: p.x + 6, top: p.y + p.h - 26 }} onPointerDown={(e) => e.stopPropagation()}>
      <button className="grid size-5 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press" title={playing ? 'Pause' : 'Play'} onClick={() => togglePlay(s.id, !playing)}>
        {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
      </button>
      {(selected || playing) && (
        <span className="pr-1 tabular-nums">
          {fmt(playing ? timeOf(s) : (m.poster ?? 0))} / {fmt(m.duration)}
        </span>
      )}
    </div>
  )
}

// -- the kind ------------------------------------------------------------------------------------------------------------

function videoActions(s: BoardStack): KindActions {
  if (!metaOf(s)) return {}
  const tools: CardAction[] = [
    { label: 'Extract frame', icon: ImageIcon, hint: 'A new image card with the frame shown (the poster, or where it is paused)', run: () => void extractFrame(s), order: 30 },
    { label: 'Extract frames', icon: Film, hint: `A new animation card from the in to the out point (at most ${MAX_FRAMES} frames)`, sub: [8, 12, 24].map((n) => ({ label: `${n} fps`, run: () => void extractFrames(s, n) })), order: 31 },
    { label: 'Set poster', hint: 'Make the frame shown the board picture (a new version)', run: () => void setPoster(s), order: 32 },
  ]
  return { tools }
}

export const videoView: KindView = {
  icon: Video,
  iconClass: 'text-fg-muted',
  look: { fill: CANVAS.letterbox, stroke: CANVAS.cardEdge },
  labelRow: true,
  draw(card: CardElement, ctx, d) {
    const s = card.stack
    const held = useVideoView.getState().card === s.id
    if (!card.live && !held) {
      if (players.has(s.id)) dropPlayer(s.id)
      return card.drawPoster(ctx, d.tier, d.w, d.h)
    }
    const v = player(s)
    if (v && card.live && v.paused) void v.play().catch(() => {})
    if (v && !card.live && !v.paused) v.pause()
    if (!v || v.readyState < 2) return card.drawPoster(ctx, d.tier, d.w, d.h)
    const k = Math.min(d.w / (v.videoWidth || 1), d.h / (v.videoHeight || 1))
    const dw = (v.videoWidth || 1) * k
    const dh = (v.videoHeight || 1) * k
    ctx.drawImage(v, (d.w - dw) / 2, (d.h - dh) / 2, dw, dh)
  },
  live: { auto: false, plays: (s) => !!metaOf(s) },
  controls: VideoControls,
  open: videoOpen,
  actions: videoActions,
  inspector: [VideoFacts],
}

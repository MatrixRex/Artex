/** Card parts shared by both canvases (tldraw's card shape and the Leafer overlay): the note's formatted text, the
 *  version stepper and the working overlay with Stop. */
import { useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, Square } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import { parseBox, type BoardStack } from '../lib/types'
import { attempt } from '../studio/store'

/** Keeps a press on a control from reaching the canvas (which would select or drag the card). */
const stopEventPropagation = (e: { stopPropagation(): void }) => e.stopPropagation()

/** The note's text: paragraphs, "- " / "1. " lists and **bold** (all the agent is asked to use). */
export function NoteText({ text, className }: { text: string; className?: string }) {
  const bold = (line: string) => line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i} className="font-semibold text-fg">{part}</strong> : part))
  const blocks: React.ReactNode[] = []
  let list: { ordered: boolean; items: string[] } | null = null
  const flush = () => {
    if (!list) return
    const Tag = list.ordered ? 'ol' : 'ul'
    blocks.push(
      <Tag key={blocks.length} className={clsx('m-0 flex flex-col gap-1 pl-4', list.ordered ? 'list-decimal' : 'list-disc')}>
        {list.items.map((t, i) => <li key={i}>{bold(t)}</li>)}
      </Tag>,
    )
    list = null
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const m = line.match(/^(?:([-*•])|(\d+)[.)])\s+(.*)$/)
    if (m) {
      const ordered = !m[1]
      if (list && list.ordered !== ordered) flush()
      list ??= { ordered, items: [] }
      list.items.push(m[3])
    } else {
      flush()
      if (line) blocks.push(<p key={blocks.length} className="m-0">{bold(line.replace(/^#+\s*/, ''))}</p>)
    }
  }
  flush()
  return <div className={clsx('selectable-text flex flex-col gap-2 text-body text-fg-2', className)}>{blocks}</div>
}

/** ‹ 2/3 › in the card's label row: step through the versions (the current one is what the card shows). The arrows show
 *  only while `active` (the card selected or hovered) or while one of them has keyboard focus; otherwise just the count. */
export function VersionStepper({ s, active = true }: { s: BoardStack; active?: boolean }) {
  const i = s.image ? s.versionIds.indexOf(s.image.id) : -1
  const go = (d: number) => {
    const next = s.versionIds[i + d]
    if (next) attempt(() => api.setActive(s.id, next))
  }
  const arrow = clsx('rounded-inner px-0.5 transition hover:bg-hover hover:text-fg active:bg-press', active ? 'pointer-events-auto disabled:pointer-events-none disabled:opacity-40' : 'pointer-events-none opacity-0 group-focus-within:opacity-100')
  return (
    <span className={clsx('group flex items-center text-caption', active ? 'text-fg-muted' : 'text-fg-faint')} title={`Version ${i + 1} of ${s.versions} (all versions: Inspector)`}>
      <button className={arrow} aria-label="Previous version" disabled={i <= 0 || s.busy} onPointerDown={stopEventPropagation} onClick={() => go(-1)}>
        <ChevronLeft className="size-3.5" />
      </button>
      <span className="tabular-nums">
        {i + 1}/{s.versions}
      </span>
      <button className={arrow} aria-label="Next version" disabled={i >= s.versions - 1 || s.busy} onPointerDown={stopEventPropagation} onClick={() => go(1)}>
        <ChevronRight className="size-3.5" />
      </button>
    </span>
  )
}

/** Working overlay: the current step (a second line says what the agent's last check found) and Stop. */
export function Busy({ text, stack }: { text: string; stack: string }) {
  const [step, detail] = text.split('\n', 2)
  const [stopping, setStopping] = useState(false)
  return (
    <div className="shimmer absolute inset-0 grid place-items-center bg-scrim/45">
      <div className="flex max-w-[90%] flex-col items-center gap-1">
        <div className="flex items-center gap-1.5 rounded-full bg-scrim/60 py-1 pl-3 pr-1 text-caption text-ai-fg">
          <Loader2 className="size-3.5 shrink-0 animate-spin" /> <span className="truncate">{stopping ? 'Stopping…' : step}</span>
          <button
            className="pointer-events-auto ml-0.5 grid size-4 shrink-0 place-items-center rounded-full text-fg-2 transition hover:bg-danger hover:text-on-accent active:bg-danger/80 disabled:pointer-events-none disabled:opacity-40"
            title="Stop (an agent edit keeps its latest try)"
            disabled={stopping}
            onPointerDown={stopEventPropagation}
            onClick={() => {
              setStopping(true)
              attempt(() => api.stopStack(stack))
            }}
          >
            <Square className="size-2 fill-current" />
          </button>
        </div>
        {detail && !stopping && <div className="line-clamp-2 rounded-inner bg-scrim/60 px-2 py-0.5 text-center text-caption text-fg-2" title={detail}>{detail}</div>}
      </div>
    </div>
  )
}

/** A working card too small on screen for Busy (zoomed out): a strong shimmer over the card and a spinner at its centre,
 *  which may stand out past a tiny card so it still shows far out. */
export function BusyFar({ x, y, w, h, r }: { x: number; y: number; w: number; h: number; r: number }) {
  const big = Math.min(w, h) >= 40
  return (
    <>
      <div className="shimmer-strong absolute" style={{ left: x, top: y, width: w, height: h, borderRadius: r }} />
      <div className="absolute grid place-items-center" style={{ left: x + w / 2, top: y + h / 2 }}>
        <div className={clsx('-translate-x-1/2 -translate-y-1/2 rounded-full bg-scrim/60 text-ai-fg', big ? 'p-1' : 'p-0.5')}>
          <Loader2 className={clsx('animate-spin', big ? 'size-5' : 'size-3')} />
        </div>
      </div>
    </>
  )
}

/** A box with no picture yet: the box cropped out of the source with CSS. */
export function SourceCrop({ s }: { s: BoardStack }) {
  const b = s.box && parseBox(s.box.rect)
  if (!b || !s.box) return <div className="grid h-full place-items-center text-callout text-fg-ghost">{s.busy ? '' : 'no image'}</div>
  const [x0, y0, x1, y1] = b
  const w = Math.max(0.001, x1 - x0)
  const h = Math.max(0.001, y1 - y0)
  return (
    <div className="grid h-full place-items-center bg-raised opacity-80">
      <div
        className="max-h-full max-w-full"
        style={{
          aspectRatio: `${w * s.box.w} / ${h * s.box.h}`,
          width: w * s.box.w >= h * s.box.h ? '100%' : 'auto',
          height: h * s.box.h > w * s.box.w ? '100%' : 'auto',
          backgroundImage: `url("${fileUrl(s.box.file)}")`,
          backgroundSize: `${100 / w}% ${100 / h}%`,
          backgroundPosition: `${w < 1 ? (x0 / (1 - w)) * 100 : 0}% ${h < 1 ? (y0 / (1 - h)) * 100 : 0}%`,
        }}
      />
    </div>
  )
}

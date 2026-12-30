import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Brush, Eraser, Expand, Loader2, PenLine, Redo2, Trash2, Undo2, X } from 'lucide-react'
import clsx from 'clsx'
import { api } from '../lib/api'
import type { BoardStack } from '../lib/types'
import { attempt } from '../studio/store'
import { usePrompt } from '../studio/prompt'
import { ImageViewer, type Pt } from './ImageViewer'
import { ExtendFrame, MAX_EXT, extForAspect, type Ext } from './ExtendFrame'
import { useModal } from './useModal'
import { RefInput, plainOf, refIdsOf, type RefInputHandle } from './RefInput'
import { CardPickButton } from '../kinds/chatAttach'
import { IconButton, NumberField, Segmented } from './ui'
import { CANVAS } from '../lib/palette'
import { useJob } from '../studio/ai'
import { Approximate, SetUpAi } from './AiNotice'

const ASPECTS: [string, number][] = [['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['3:2', 3 / 2], ['2:3', 2 / 3], ['16:9', 16 / 9], ['9:16', 9 / 16]]

export type EditorMode = 'brush' | 'extend'

/** Mask undo steps kept (each is a full-size snapshot). */
const UNDO_STEPS = 20

/** Full-screen image editor: brush a mask to repaint, or extend the canvas (outpaint); cropping is the card's Edit view. */
export function ImageEditor({ stack, mode: initial, onClose }: { stack: BoardStack; mode: EditorMode; onClose: () => void }) {
  const modal = useModal(onClose)
  const [mode, setMode] = useState<EditorMode>(initial)
  const [text, setText] = useState('')
  const [size, setSize] = useState(4) // brush, % of the image width
  const [smoothing, setSmoothing] = useState(40) // 0-100: how much the stroke trails the pointer
  const [erase, setErase] = useState(false)
  const [painted, setPainted] = useState(false)
  const [hover, setHover] = useState<Pt | null>(null)
  const [steps, setSteps] = useState({ undo: 0, redo: 0 })
  const [ext, setExt] = useState<Ext>({ left: 25, right: 25, top: 0, bottom: 0 })
  const [keepOriginal, setKeepOriginal] = useState(true)
  const [busy, setBusy] = useState(false)
  const mask = useRef<HTMLCanvasElement | null>(null)
  const field = useRef<RefInputHandle>(null)
  // The text field takes the focus on open (it was an autofocus input), so typing starts right away.
  useEffect(() => field.current?.focus(), [])
  const last = useRef<Pt | null>(null)
  const undos = useRef<ImageData[]>([])
  const redos = useRef<ImageData[]>([])
  const draft = usePrompt((s) => s.draft)
  const img = stack.image!
  // A vector card is only repainted (the shapes in the painted part are replaced); extend is a picture tool.
  const vector = stack.kind === 'vector'

  /** Draws the stroke on to p. Smoothing makes the stroke trail the pointer (a weighted average of where it has been), so
   *  hand jitter is ironed out; `exact` (the stroke's end) catches up to the pointer. */
  const paint = useCallback(
    (raw: Pt, exact = false) => {
      const c = mask.current
      if (!c) return
      const prev = last.current
      const follow = exact ? 1 : 1 - smoothing * 0.0095
      const p = prev ? { x: prev.x + (raw.x - prev.x) * follow, y: prev.y + (raw.y - prev.y) * follow } : raw
      const ctx = c.getContext('2d')!
      ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over'
      ctx.strokeStyle = CANVAS.mask
      ctx.lineWidth = (size / 100) * c.width
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      const to = { x: p.x * c.width, y: p.y * c.height }
      const from = prev ? { x: prev.x * c.width, y: prev.y * c.height } : to
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x + 0.01, to.y)
      ctx.stroke()
      last.current = p
      if (!erase) setPainted(true)
    },
    [erase, size, smoothing],
  )

  const snap = () => mask.current!.getContext('2d')!.getImageData(0, 0, mask.current!.width, mask.current!.height)
  const counted = () => setSteps({ undo: undos.current.length, redo: redos.current.length })

  /** Remember the mask before a change (a stroke or Clear mask), so it can be undone. */
  function checkpoint() {
    if (!mask.current) return
    undos.current = [...undos.current, snap()].slice(-UNDO_STEPS)
    redos.current = []
    counted()
  }

  /** Undo (back) or redo a mask change. */
  function step(back: boolean) {
    const c = mask.current
    const from = back ? undos.current : redos.current
    const to = back ? redos.current : undos.current
    const prev = from.pop()
    if (!c || !prev) return
    to.push(snap())
    c.getContext('2d')!.putImageData(prev, 0, 0)
    setPainted(prev.data.some((v, i) => i % 4 === 3 && v > 0))
    counted()
  }

  function clearMask() {
    const c = mask.current
    if (!c || !painted) return
    checkpoint()
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height)
    setPainted(false)
  }

  /** White where painted, transparent elsewhere, at the image's size. */
  function maskDataUrl() {
    const src = mask.current!
    const c = document.createElement('canvas')
    c.width = src.width
    c.height = src.height
    const ctx = c.getContext('2d')!
    ctx.drawImage(src, 0, 0)
    ctx.globalCompositeOperation = 'source-in'
    ctx.fillStyle = '#fff' // ui-allow: mask data (white = repaint), not a UI colour
    ctx.fillRect(0, 0, c.width, c.height)
    return c.toDataURL('image/png')
  }

  async function submit() {
    setBusy(true)
    const common = { stack: stack.id, styles: draft.styles, quality: draft.quality, model: draft.model || undefined }
    const ok =
      mode === 'brush'
        ? await attempt(() => api.edit({ ...common, kind: 'inpaint', text, mask: maskDataUrl(), agent: draft.agentEdit && !vector }))
        : await attempt(() => api.edit({ ...common, kind: 'extend', text, redraw: !keepOriginal, extend: { left: ext.left / 100, right: ext.right / 100, top: ext.top / 100, bottom: ext.bottom / 100 } }))
    setBusy(false)
    if (ok) onClose()
  }

  // A masked edit needs words besides its reference chips.
  const job = useJob('imageEdit', draft.model)
  const can = job.ready && (mode === 'brush' ? painted && !!plainOf(text, false).trim() : ext.left + ext.right + ext.top + ext.bottom > 0)

  /** Brush keys: Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) undo and redo the mask, [ and ] resize. The text field keeps its own undo. */
  function keys(e: React.KeyboardEvent) {
    if (mode !== 'brush' || e.target instanceof HTMLInputElement) return
    const k = e.key.toLowerCase()
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
      e.preventDefault()
      step(k === 'z' && !e.shiftKey)
    } else if (e.key === '[' || e.key === ']') setSize((v) => Math.min(20, Math.max(1, v + (e.key === ']' ? 1 : -1))))
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) flex flex-col bg-canvas/97" onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' ? onClose() : keys(e))}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-body font-semibold text-fg">{stack.label || 'Image'}</span>
        <Segmented
          className="ml-2 whitespace-nowrap"
          size="md"
          value={mode}
          onChange={(m) => (m === 'extend' ? (setMode('extend'), setHover(null)) : setMode(m))}
          options={[
            { value: 'brush', icon: Brush, label: 'Masked edit' },
            ...(vector ? [] : [{ value: 'extend' as const, icon: Expand, label: 'Extend' }]),
          ]}
        />
        {mode === 'brush' && (
          <div className="ml-2 flex items-center gap-2 whitespace-nowrap text-callout text-fg-muted">
            <Segmented
              size="md"
              value={erase ? 'erase' : 'paint'}
              onChange={(v) => setErase(v === 'erase')}
              options={[
                { value: 'paint', icon: Brush, label: 'Paint' },
                { value: 'erase', icon: Eraser, label: 'Erase' },
              ]}
            />
            <span title="Brush size ([ and ])">Size</span>
            <input type="range" className="w-20" min={1} max={20} value={size} onChange={(e) => setSize(Number(e.target.value))} title="Brush size ([ and ])" />
            <span title="Smoothing: the stroke trails the pointer to even out a shaky hand, and catches up when you let go">Smoothing</span>
            <input type="range" className="w-20" min={0} max={100} step={5} value={smoothing} onChange={(e) => setSmoothing(Number(e.target.value))} title={`Smoothing ${smoothing}%`} />
            <span className="mx-1 h-4 w-px bg-line" />
            <div className="flex items-center gap-1">
              <IconButton icon={Undo2} label="Undo (Ctrl+Z)" disabled={!steps.undo} onClick={() => step(true)} />
              <IconButton icon={Redo2} label="Redo (Ctrl+Shift+Z)" disabled={!steps.redo} onClick={() => step(false)} />
            </div>
            <button className="btn-ghost" disabled={!painted} onClick={clearMask} title="Clear the whole mask (Ctrl+Z brings it back)">
              <Trash2 className="size-3.5" /> Clear mask
            </button>
          </div>
        )}
        <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
      </div>

      <div className="relative min-h-0 flex-1">
        {mode === 'extend' ? (
          <ExtendFrame img={img} ext={ext} onChange={setExt} />
        ) : (
          <ImageViewer
            path={img.file}
            checker
            cursor={hover ? 'none' : 'crosshair'}
            onHover={setHover}
            onToolDown={(p) => {
              checkpoint()
              last.current = null
              paint(p)
            }}
            onToolMove={(p) => paint(p)}
            onToolUp={(p) => {
              paint(p, true)
              last.current = null
            }}
            overlay={({ w, h }, scale) => (
              <>
                <canvas
                  ref={(c) => {
                    if (c && (c.width !== w || c.height !== h)) {
                      c.width = w
                      c.height = h
                    }
                    mask.current = c
                  }}
                  className="pointer-events-none absolute inset-0 h-full w-full opacity-55"
                />
                {hover && (
                  // The brush outline, dark and light so it shows on any picture; dashed while erasing.
                  <svg className="pointer-events-none absolute inset-0 overflow-visible" width={w} height={h}>
                    <circle cx={hover.x * w} cy={hover.y * h} r={(size / 200) * w} fill="none" stroke={CANVAS.outlineDark} strokeWidth={3 / scale} />
                    <circle cx={hover.x * w} cy={hover.y * h} r={(size / 200) * w} fill="none" stroke={CANVAS.outlineLight} strokeWidth={1.25 / scale} strokeDasharray={erase ? `${4 / scale} ${3 / scale}` : undefined} />
                  </svg>
                )}
              </>
            )}
          />
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-line p-3" onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && can && submit()}>
        {mode === 'extend' && (
          <div className="flex flex-wrap items-center gap-2 text-callout text-fg-muted">
            <span className="text-fg-faint" title="Drag the frame's handles to make room (Shift: both opposite sides). Or pick a shape:">
              Shape
            </span>
            {ASPECTS.map(([label, r]) => (
              <button key={label} className="btn-ghost btn-sm" onClick={() => setExt(extForAspect(img, r))} title={`Pad to ${label}, image centred`}>
                {label}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-line" />
            <button
              className={clsx('chip', keepOriginal && 'chip-on')}
              onClick={() => setKeepOriginal((v) => !v)}
              title={
                keepOriginal
                  ? 'Keep original: your pixels stay exactly as they are; the new part is joined on and the join is repaired (one extra pass). Click to redraw the whole picture instead.'
                  : 'Redraw whole: the AI redraws the whole picture at the new size, so everything is consistent, but your original part is redrawn too (softer, may change a little). Click to keep the original.'
              }
            >
              {keepOriginal ? 'Keep original' : 'Redraw whole'}
            </button>
            <span className="mx-1 h-4 w-px bg-line" />
            {(['left', 'right', 'top', 'bottom'] as const).map((k) => (
              <NumberField key={k} label={k} unit="%" width="sm" value={ext[k]} min={0} max={MAX_EXT} onChange={(v) => setExt({ ...ext, [k]: Math.round(v) })} />
            ))}
          </div>
        )}
        {mode === 'brush' && !vector && (
          <button
            className={clsx('chip', draft.agentEdit && 'chip-on')}
            onClick={() => usePrompt.setState((s) => ({ draft: { ...s.draft, agentEdit: !s.draft.agentEdit } }))}
            title={
              draft.agentEdit
                ? 'Agent: the AI looks at the picture and the painted area, writes the full instruction from your words, checks the result and tries again if it missed. Click for a plain edit (your words as they are).'
                : 'Plain: your words go to the image model as they are. Click to let the agent write the instruction and check the result.'
            }
          >
            {draft.agentEdit ? <Bot className="size-3.5" /> : <PenLine className="size-3.5" />} {draft.agentEdit ? 'Agent' : 'Plain'}
          </button>
        )}
        <CardPickButton
          inDialog
          title="Reference pictures: the model sees them after this one (or copy a card on the board first and paste it here)"
          picked={refIdsOf(text)}
          can={(s) => s.id !== stack.id && s.kind !== 'chat' && !!s.image}
          onToggle={(s) => setText((t) => (t.includes(`{{ref:${s.id}}}`) ? t.replaceAll(`{{ref:${s.id}}}`, '').replace(/ {2,}/g, ' ').trim() : `${t.trimEnd()} {{ref:${s.id}}} `.trimStart()))}
        />
        <div className="min-w-0 flex-1">
          <RefInput
            ref={field}
            className="field h-auto max-h-24 min-h-7 overflow-y-auto py-1 leading-snug"
            value={text}
            onChange={setText}
            onKeyDown={(e) => {
              // Enter (or Ctrl+Enter) runs; Shift+Enter falls through to RefInput as a new line.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (can && !busy) submit()
              }
            }}
            placeholder={mode === 'brush' ? 'What should the painted area become? Paste or pick a card to use it as a reference' : 'Optional: what to put in the new space (it is filled to match either way)'}
          />
        </div>
        {!job.ready ? <SetUpAi /> : job.caps?.mask === false && <Approximate what="masked edits" />}
        <button className="btn-ai" disabled={!can || busy} onClick={submit}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {mode === 'brush' ? (draft.agentEdit && !vector ? 'Agent edit' : 'Edit') : 'Extend'}
        </button>
      </div>
    </div>
  )
}

/** A card's paint layers (the version it shows), in the edit modes' layout (components/EditMode.tsx). In Image edit
 *  they are the left sidebar's list (add, pick, hide, rename, drag to reorder, delete), and the Inspector has the active
 *  layer's blend mode and opacity, then Apply (flatten them into a new version) and Render paint with AI. Outside it
 *  the Inspector has a one-line entry that enters Paint mode. Leafer canvas only. */
import { useRef, useState } from 'react'
import { Loader2, Merge, Paintbrush, Plus, Sparkles, Trash2 } from 'lucide-react'
import { api } from '../../lib/api'
import { caps, type BoardStack, type PaintBlend } from '../../lib/types'
import { usePrompt } from '../../studio/prompt'
import { attempt, useStudio } from '../../studio/store'
import { IconButton, NumberField, Section } from '../../components/ui'
import { EditLayers, LayerRow, dropAt, type DropAt } from '../../components/EditMode'
import { paintController } from './controller'
import type { CardPaint } from './layers'
import { BLEND_MODES, usePaint } from './state'

/** The Inspector's line for a paint layered card outside Paint mode: how many layers, and Edit (enters Paint mode). */
export function PaintLayersEntry({ s }: { s: BoardStack }) {
  const count = usePaint((st) => st.cards[s.id]?.layers.length ?? 0)
  const ctl = paintController
  if (!ctl || !s.image || !caps(s.kind).paint) return null
  return (
    <div className="flex h-8 items-center gap-1.5 border-b border-line px-3 text-caption text-fg-2">
      <Paintbrush className="size-3.5 text-fg-faint" />
      <span className="flex-1">
        Paint layers{count ? <span className="text-fg-faint">: {count}</span> : <span className="text-fg-ghost"> · none yet</span>}
      </span>
      <button className="btn-ghost btn-sm" title="Paint this card (B): its layers are listed on the left" onClick={() => ctl.enter(s.id)}>
        {count ? 'Edit' : 'Paint'}
      </button>
    </div>
  )
}

/** Run fn on the card's paint, if it has any. */
function withCard(id: string, fn: (c: CardPaint) => void) {
  const c = paintController?.cardPaint(id)
  if (c) fn(c)
}

/** The left sidebar in Paint mode: the painted card's layers, top first as in other apps. */
export function PaintLayersSide() {
  const id = usePaint((st) => st.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const card = usePaint((st) => (id ? st.cards[id] : undefined))
  const dragged = useRef<string | null>(null)
  const [over, setOver] = useState<{ id: string; at: DropAt } | null>(null)
  const ctl = paintController
  if (!s || !ctl) return null
  if (!s.image || !caps(s.kind).paint) {
    return (
      <EditLayers>
        <p className="px-3 py-1 text-callout text-fg-faint">Not drawn yet: only its box on the source can be cropped.</p>
      </EditLayers>
    )
  }
  const layers = card?.layers ?? []
  const top = [...layers].reverse()
  const drop = (target: string, at: DropAt) => {
    const from = dragged.current
    dragged.current = null
    setOver(null)
    if (!from || from === target || !card) return
    // moveLayer takes the index after the dragged one is taken out (bottom first).
    const rest = layers.filter((l) => l.id !== from)
    const t = rest.findIndex((l) => l.id === target)
    withCard(s.id, (c) => ctl.layers.moveLayer(c, from, at === 'above' ? t + 1 : t))
  }
  return (
    <EditLayers
      count={layers.length}
      note={card?.saving ? 'saving…' : undefined}
      actions={
        <>
          <IconButton size="sm" icon={Plus} label="New layer above the active one" onClick={() => withCard(s.id, (c) => ctl.layers.addLayer(c, c.activeLayer ? c.layers.indexOf(c.activeLayer) + 1 : c.layers.length))} />
          <IconButton size="sm" icon={Trash2} label="Delete the active layer" disabled={!card?.active} onClick={() => withCard(s.id, (c) => c.active && ctl.layers.removeLayer(c, c.active))} />
        </>
      }
    >
      {!top.length && <p className="px-3 py-1 text-callout text-fg-faint">Paint on the card to start a layer.</p>}
      {top.map((l) => (
        <LayerRow
          key={l.id}
          name={l.name}
          selected={card?.active === l.id}
          hidden={!l.visible}
          drop={over?.id === l.id ? over.at : null}
          onClick={() => withCard(s.id, (c) => ctl.layers.setActive(c, l.id))}
          onRename={(name) => withCard(s.id, (c) => ctl.layers.setLayer(c, l.id, { name: name || l.name }))}
          onToggleHidden={() => withCard(s.id, (c) => ctl.layers.setLayer(c, l.id, { visible: !l.visible }))}
          draggable
          onDragStart={(e) => {
            dragged.current = l.id
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(e) => {
            if (!dragged.current) return
            e.preventDefault()
            setOver({ id: l.id, at: dropAt(e) })
          }}
          onDragLeave={() => over?.id === l.id && setOver(null)}
          onDrop={(e) => (e.preventDefault(), drop(l.id, over?.at ?? 'above'))}
          onDragEnd={() => ((dragged.current = null), setOver(null))}
        />
      ))}
    </EditLayers>
  )
}

/** The Inspector in Image edit: the active layer (blend mode, opacity), then what to do with the paint. */
export function PaintLayerProps({ s }: { s: BoardStack }) {
  const card = usePaint((st) => st.cards[s.id])
  const ctl = paintController
  if (!ctl || !caps(s.kind).paint) return null
  const l = card?.layers.find((x) => x.id === card.active)
  return (
    <>
      <Section id="paint.layer" title="Layer">
        {l ? (
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-callout text-fg">{l.name}</span>
            <select className="field h-6 w-auto min-w-0 py-0 text-callout" value={l.blend} onChange={(e) => withCard(s.id, (c) => ctl.layers.setLayer(c, l.id, { blend: e.target.value as PaintBlend }))} title="Blend mode">
              {BLEND_MODES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
            <NumberField
              title="Opacity: drag sideways, or click to type or slide"
              value={l.opacity}
              min={0}
              max={1}
              step={0.01}
              scale={100}
              unit="%"
              onChange={(v) => withCard(s.id, (c) => ctl.layers.setLayer(c, l.id, { opacity: v }))}
            />
          </div>
        ) : (
          <p className="text-callout text-fg-faint">Paint on the card to start a layer.</p>
        )}
      </Section>
      {!!card?.layers.length && <PaintActions s={s} />}
    </>
  )
}

/** Apply paint (flatten into a new version) and Render paint with AI (its note while its form is open). */
function PaintActions({ s }: { s: BoardStack }) {
  const [busy, setBusy] = useState(false)
  const [render, setRender] = useState<string | null>(null)
  const ctl = paintController!
  // The paint-over goes the way of Apply marks: the picture with the paint on it, and what to do with it.
  const sendRender = async () => {
    const d = usePrompt.getState().draft
    const note = render?.trim()
    const text =
      "The coloured paint is a rough paint-over: redraw those areas properly in the picture's own style, keeping their shapes and colours, and blend them in. Leave everything else as it is." +
      (note ? `\nWhat was painted: ${note}` : '')
    setBusy(true)
    const marks = await ctl.paintOver(s.id)
    if (marks) {
      const ok = await attempt(() => api.edit({ stack: s.id, kind: 'marks', text, marks, styles: d.styles, quality: d.quality, model: d.model || undefined }))
      if (ok !== undefined) setRender(null)
    }
    setBusy(false)
  }
  const apply = async () => {
    setBusy(true)
    await attempt(() => ctl.layers.apply(s.id))
    setBusy(false)
  }
  return (
    <Section id="paint.actions" title="Paint">
      <div className="flex flex-wrap gap-1">
        <button className="chip" disabled={busy || s.busy} onClick={apply} title="Flatten the visible layers over the picture into a new version (the layers stay on this version)">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Merge className="size-3.5" />} Apply paint
        </button>
        <button className="chip" disabled={busy || s.busy} onClick={() => setRender(render === null ? '' : null)} title="Turn your rough paint into finished art: the AI redraws the painted parts in the picture's style">
          <Sparkles className="size-3.5" /> Render paint with AI…
        </button>
      </div>
      {render !== null && (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-caption text-fg-muted">
            The AI gets the picture with your visible paint on it and redraws the painted parts as finished art in the picture's
            style, keeping their shapes and colours. The rest is asked to stay as it is, but may shift slightly. The result is a
            new version; your layers stay on this one.
          </p>
          <div className="flex gap-2">
            <input
              className="field min-w-0 flex-1"
              autoFocus
              value={render}
              placeholder="What you painted (optional), e.g. a red scarf"
              onChange={(e) => setRender(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') void sendRender()
                if (e.key === 'Escape') setRender(null)
              }}
            />
            <button className="btn-ai" disabled={busy} onClick={() => void sendRender()}>
              Render
            </button>
          </div>
        </div>
      )}
    </Section>
  )
}

import { IconButton, PanelHeader, Section, Tabs, Toggle } from '../components/ui'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { TilePreview, seamScore, verdict } from '../components/TilePreview'
import { Bot, Check, ChevronDown, ChevronRight, Copy, CornerDownLeft, ImageUp, Maximize2, Repeat, ScrollText, Wand2, X, Layers as LayersIcon, Star, Plus } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import { imageEffectFilter } from '../lib/imageProcess'
import { caps, hasPoster, type BoardPatch, type BoardStack, type CardProps, type ContextUsed, type HistoryImage } from '../lib/types'
import { kindView } from '../kinds'
import { ConvertCallout } from '../kinds/image'
import { CommitInput } from '../components/common'
import { ImageViewer } from '../components/ImageViewer'
import { useModal } from '../components/useModal'
import { attempt, useStudio } from '../studio/store'
import { ErrorHelp } from '../components/ErrorHelp'
import { VersionTree } from './EditPanel'
import { setDraft, usePrompt } from '../studio/prompt'
import { ViewsStrip } from './ViewsPanel'
import { SourceCrop } from '../components/CardParts'
import { RunsList } from '../studio/Runs'
import { unityAsset } from '../studio/CardActions'
import { PaintLayersEntry } from '../leafer/paint/PaintLayersPanel'
import { useOpenView } from '../leafer/openViews'
import { Approximate } from '../components/AiNotice'

type StackPatch = NonNullable<BoardPatch['stacks']>[number]

const PROP_LABEL: Record<string, string> = { polycount: 'Polycount', size_m: 'Size (m)', category: 'Category' }

const OP_LABEL: Record<string, string> = {
  import: 'Imported', generate: 'Generated', variation: 'Variation', edit: 'Edit', inpaint: 'Inpaint', extract: 'Extracted',
  refine: 'Refined', solid: 'Made solid', view: 'View', remove_bg: 'Background removed', upscale: 'Upscaled', branch: 'Branched', crop: 'Cropped',
  paint: 'Painted', vector: 'Vector', poster: 'New poster', render: 'Rendered', rerender: 'Re-rendered', composite: 'Composite',
}

export const opLabel = (op: string) => OP_LABEL[op] ?? op

/** Right panel: changes with the canvas selection. */
export function Inspector({ children }: { children?: (s: BoardStack, history: HistoryImage[]) => React.ReactNode }) {
  const selected = useStudio((s) => s.selected)
  const stacks = useStudio((s) => s.stacks)
  const board = useStudio((s) => s.board)
  const sel = selected.map((id) => stacks[id]).filter(Boolean)
  // An open card (Image edit, Vector edit) has the Inspector of its open view.
  const Open = useOpenView()?.view.inspector
  // A kind with its own Inspector (a note).
  const Panel = sel.length === 1 ? kindView(sel[0].kind).panel : undefined

  return (
    <aside className="flex min-h-0 w-[280px] shrink-0 flex-col border-l border-line bg-panel">
      {Open ? (
        <Open />
      ) : sel.length === 1 && Panel ? (
        <Panel key={sel[0].id} s={sel[0]} />
      ) : sel.length === 1 ? (
        <StackInspector key={sel[0].id} s={sel[0]} extra={children} />
      ) : sel.length > 1 ? (
        <MultiInspector stacks={sel} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col p-3 text-body text-fg-faint">
          <div className="mb-1 text-title3 font-semibold text-fg">{board?.name}</div>
          <div className="mb-4">
            {board?.stacks.length ?? 0} cards · {board?.frames.length ?? 0} frames
          </div>
          <p>Select a card to see its versions and actions. Drop or paste images on the canvas to add them.</p>
          <RunsList />
        </div>
      )}
    </aside>
  )
}

type CardTab = 'versions' | 'details'
const TAB_KEY = 'artex.inspector.tab'
const lastTab = (): CardTab => {
  try {
    const t = localStorage.getItem(TAB_KEY)
    return t === 'details' ? t : 'versions'
  } catch {
    return 'versions'
  }
}

/** One card: a header, a small preview (click for the full view), then Versions | Details. It opens on the tab used
 *  last in this browser. */
function StackInspector({ s, extra }: { s: BoardStack; extra?: (s: BoardStack, history: HistoryImage[]) => React.ReactNode }) {
  const board = useStudio((st) => st.board)
  const isCover = !!s.image && board?.coverImage === s.image.id
  const [history, setHistory] = useState<HistoryImage[]>([])
  const [tab, setPicked] = useState<CardTab>(lastTab)
  const pick = (t: CardTab) => {
    setPicked(t)
    try {
      localStorage.setItem(TAB_KEY, t)
    } catch {
      /* not kept */
    }
  }
  const rev = useStudio((st) => st.board?.rev)
  useEffect(() => {
    api.history(s.id).then((r) => setHistory(r.images), () => setHistory([]))
  }, [s.id, s.versions, s.image?.id, rev])
  const patch = (u: Omit<StackPatch, 'id'>) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, ...u }] }))

  return (
    <>
      <PanelHeader icon={kindView(s.kind).icon}>
        <CommitInput value={s.label} placeholder={s.id} onCommit={(v) => patch({ label: v })} className="min-w-0 flex-1 font-medium" />
        {s.image && board && (
          <IconButton
            icon={ImageUp}
            size="sm"
            className={clsx(isCover && 'text-sel-fg hover:text-sel-fg')}
            label={isCover ? 'This is the project image (shown on Home): click to show the canvas preview instead' : 'Use this image as the project image (shown on Home)'}
            onClick={() => attempt(() => api.setCover(board.id, isCover ? { clear: true } : { image: s.image!.id }))}
          />
        )}
        <IconButton
          icon={Check}
          size="sm"
          className={clsx(s.final && 'text-success hover:text-success')}
          label={s.final ? 'Final: click to make it not final' : 'Mark final (done, picked for a batch export)'}
          onClick={() => patch({ final: !s.final })}
        />
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <CardPreview s={s} />
        {s.error && (
          <div className="m-3 flex flex-col gap-2">
            <div className="rounded-pop border border-danger/40 bg-danger/10 px-3 py-2 text-callout text-danger">{s.error}</div>
            <CardErrorHelp id={s.id} error={s.error} />
          </div>
        )}
        <Tabs<CardTab>
          label="Card"
          value={tab}
          onChange={pick}
          tabs={[
            { value: 'versions', label: <>Versions{history.length > 1 && <span className="font-normal text-fg-faint">{history.length}</span>}</> },
            { value: 'details', label: 'Details' },
          ]}
        />
        <div role="tabpanel" aria-label={tab}>
          {tab === 'versions' && (
            <>
              <VersionTree s={s} history={history} />
              <ImageEffectsSection s={s} />
              <PaintLayersEntry s={s} />
              <ViewsStrip s={s} />
            </>
          )}
          {tab === 'details' && <CardDetails s={s} history={history} />}
        </div>
        {extra?.(s, history)}
      </div>
    </>
  )
}

/** The card's picture, 120 px high: a click opens it full size. Tile shows it repeated, with the seam verdict under it. */
/** Help with a card's error; "Try again" runs the failed jobs of the newest batch that worked on it. */
function CardErrorHelp({ id, error }: { id: string; error: string }) {
  const batch = useStudio((st) => st.batches.find((b) => b.failed > 0 && b.stacks.includes(id))?.id)
  return <ErrorHelp error={error} onRetry={batch === undefined ? undefined : () => void attempt(() => api.retryBatch(batch))} />
}

function CardPreview({ s }: { s: BoardStack }) {
  // Tile preview stays on while you click through cards (checking a set of textures).
  const [tiled, setTiled] = useState(() => sessionStorage.getItem('studio.tiled') === '1')
  const [tileFull, setTileFull] = useState(false)
  const [full, setFull] = useState(false)
  useEffect(() => sessionStorage.setItem('studio.tiled', tiled ? '1' : ''), [tiled])
  const open = () => s.image && (tiled ? setTileFull(true) : setFull(true))
  return (
    <>
      <div
        className={clsx('checker group/preview relative grid h-30 place-items-center overflow-hidden border-b border-line', s.image && 'cursor-zoom-in')}
        onClick={open}
        title={s.image ? (tiled ? 'Open the tile preview full screen' : 'Open full size (wheel zooms, drag pans)') : undefined}
      >
        {s.image && tiled ? (
          <div
            className="absolute inset-0"
            style={{
              backgroundImage: `url("${fileUrl(s.image.file)}")`,
              backgroundSize: `${Math.round(40 * (s.image.w / s.image.h))}px 40px`,
              backgroundPosition: 'center',
              ...(s.effects?.bw ? { filter: imageEffectFilter(s.effects) } : {}),
            }}
          />
        ) : s.image ? (
          <img
            src={fileUrl(s.image.file)}
            className="absolute inset-0 h-full w-full object-contain"
            style={s.effects?.bw ? { filter: imageEffectFilter(s.effects) } : undefined}
            draggable={false}
          />
        ) : s.box ? (
          <div className="absolute inset-0" title="Its crop of the source: double-click the card to adjust it">
            <SourceCrop s={s} />
          </div>
        ) : (
          <span className="text-callout text-fg-ghost">No image yet</span>
        )}
        {s.image && (
          <div className={clsx('absolute top-2 right-2 flex gap-1 transition', tiled ? 'opacity-100' : 'opacity-0 group-hover/preview:opacity-100')} onClick={(e) => e.stopPropagation()}>
            <button className={clsx('chip', tiled ? 'chip-on' : 'bg-raised/90')} onClick={() => setTiled((v) => !v)} title="Tile preview: see the image repeated, to check it tiles">
              <Repeat className="size-3.5" /> Tile
            </button>
            <button className="chip aspect-square justify-center bg-raised/90 px-0" onClick={open} title={tiled ? 'Open the tile preview full screen (tile size, tile edges, Make seamless)' : 'Open full size'}>
              <Maximize2 className="size-3.5" />
            </button>
          </div>
        )}
      </div>
      {s.image && tiled && <SeamVerdict file={s.image.file} />}
      {tileFull && s.image && createPortal(<TilePreview stack={s} onClose={() => setTileFull(false)} />, document.body)}
      {full && s.image && createPortal(<FullView s={s} onClose={() => setFull(false)} />, document.body)}
    </>
  )
}

/** The current version full screen: wheel zooms, drag pans, double-click fits. */
function FullView({ s, onClose }: { s: BoardStack; onClose: () => void }) {
  const modal = useModal(onClose)
  const img = s.image!
  const n = s.versionIds.indexOf(img.id) + 1
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) flex flex-col bg-canvas/97" onKeyDown={(e) => e.stopPropagation()}>
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-3 text-body">
        <span className="truncate font-medium text-fg">{s.label || img.prompt || s.id}</span>
        <span className="text-callout text-fg-faint">
          {n > 0 && s.versions > 1 ? `v${n} of ${s.versions} · ` : ''}
          {img.w} × {img.h}
        </span>
        <span className="text-caption text-fg-ghost">Wheel zooms · drag pans · double-click fits</span>
        <IconButton icon={X} className="ml-auto" label="Close (Esc)" onClick={onClose} />
      </div>
      <div className="relative min-h-0 flex-1">
        <ImageViewer path={img.file} effects={s.effects} checker cursor="grab" />
      </div>
    </div>
  )
}

/** Details tab: rating, the prompt (Insert puts it in the bar), tags, the agent's note and the full prompt (folded),
 *  how and when this version was made, and facts about the card. */
function CardDetails({ s, history }: { s: BoardStack; history: HistoryImage[] }) {
  const [showPrompt, setShowPrompt] = useState(false)
  const current = history.find((h) => h.id === s.image?.id)
  const patch = (u: Omit<StackPatch, 'id'>) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, ...u }] }))
  return (
    <>
      {kindView(s.kind).inspector?.map((Section, i) => <Section key={i} s={s} history={history} />)}
      <div className="flex flex-col gap-3 border-b border-line p-3 text-callout text-fg-muted">
        <div className="flex items-center gap-2">
          <span className="text-fg-faint">Rating</span>
          <span className="flex" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} role="radio" aria-checked={s.rating === n} onClick={() => patch({ rating: s.rating === n ? 0 : n })} title={s.rating === n ? 'Clear the rating' : `Rate ${n}`}>
                <Star className={clsx('size-3.5', n <= s.rating ? 'fill-star text-star' : 'text-fg-ghost hover:text-fg-faint')} />
              </button>
            ))}
          </span>
        </div>
        {current?.prompt && (
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 text-body text-fg">{current.prompt}</div>
            <button
              className="btn-ghost btn-sm"
              title="Put this prompt in the bar (replaces what is there)"
              onClick={() => {
                const text = typeof current.params.input === 'string' && current.params.input ? current.params.input : current.prompt
                setDraft({ text })
              }}
            >
              <CornerDownLeft className="size-3" /> Insert
            </button>
          </div>
        )}
        {Array.isArray(current?.params.approximate) && (
          <div className="flex items-center gap-2">
            <Approximate what="this" />
            <span className="min-w-0 flex-1 text-fg-muted">{(current.params.approximate as string[]).map((a) => (a === 'mask' ? 'masked area' : 'transparency')).join(', ')}</span>
          </div>
        )}
        {Array.isArray(current?.params.context) && current.params.context.length > 0 && (
          <div className="flex items-start gap-2" title="The project context modules this version was made with">
            <ScrollText className="mt-0.5 size-3.5 shrink-0 text-fg-faint" />
            <span className="min-w-0 flex-1 text-fg-2">{(current.params.context as ContextUsed[]).map((c) => c.name).join(', ')}</span>
          </div>
        )}
        <label className="lbl">
          Tags
          <CommitInput
            value={s.tags.join(', ')}
            placeholder="e.g. hero, garden, night"
            onCommit={(v) => patch({ tags: v.split(',').map((t) => t.trim()).filter(Boolean) })}
          />
        </label>
        {current?.params.agent ? <AgentNote agent={current.params.agent as AgentInfo} /> : null}
        {current?.params.reprompt ? <RepromptNote info={current.params.reprompt as { request?: string; thinking?: string }} /> : null}
        {current?.resolved && (
          <div>
            <button className="flex items-center gap-1 text-fg-faint hover:text-fg-2" aria-expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)}>
              {showPrompt ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Full prompt sent
            </button>
            {showPrompt && (
              <div className="mt-1 whitespace-pre-wrap rounded-field bg-raised px-3 py-2 text-caption leading-snug text-fg-muted">
                {current.resolved}
                <button className="btn-ghost btn-sm mt-1" onClick={() => navigator.clipboard.writeText(current.resolved)}>
                  <Copy className="size-3" /> Copy
                </button>
              </div>
            )}
          </div>
        )}
        {current && (
          <div className="flex items-center gap-2 text-caption">
            <span className="text-fg-faint">{opLabel(current.op)}</span>
            <span className="text-fg-ghost">{new Date(current.created).toLocaleString()}</span>
            <span className="ml-auto text-fg-ghost">
              {current.w} × {current.h}
            </span>
          </div>
        )}
      </div>
      <CardProperties s={s} />
      <CardFacts s={s} />
    </>
  )
}

function MultiInspector({ stacks }: { stacks: BoardStack[] }) {
  return (
    <>
      <PanelHeader icon={LayersIcon}>
        <div className="flex-1 truncate text-body font-medium text-fg">{stacks.length} cards selected</div>
      </PanelHeader>
      <div className="flex flex-col gap-3 p-3">
      <div className="grid grid-cols-4 gap-2">
        {stacks.slice(0, 16).map((s) => (
          <div key={s.id} className="checker aspect-square overflow-hidden rounded-xs">
            {s.image && <img src={fileUrl(s.image.thumb)} className="size-full object-contain" style={s.effects?.bw ? { filter: imageEffectFilter(s.effects) } : undefined} />}
          </div>
        ))}
      </div>
      <div className="text-callout text-fg-faint">
        {stacks.filter((s) => s.final).length} final · {stacks.filter((s) => s.box).length} from boxes · {stacks.filter((s) => s.busy).length} working
      </div>
      {(() => {
        const bare = stacks.filter((s) => caps(s.kind).pictureEdits && s.image && (s.image.op === 'import' || !s.description))
        return bare.length > 0 && <ConvertCallout ids={bare.map((s) => s.id)} imported={bare.some((s) => s.image!.op === 'import')} described={false} />
      })()}
      <div className="text-caption text-fg-ghost">Actions for the selection are on the toolbar above it and in its right-click menu.</div>
      </div>
    </>
  )
}

/** Live image processing effects (non-destructive on the board, applied on export). */
function ImageEffectsSection({ s }: { s: BoardStack }) {
  if (!s.image || !hasPoster(s.kind)) return null
  const bw = !!s.effects?.bw
  const setBw = (on: boolean) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, effects: on ? { ...s.effects, bw: true } : null }] }))
  return (
    <Section id="inspector.effects" title="Image processing">
      <div className="flex flex-wrap gap-1">
        <Toggle on={bw} title="Live black-and-white effect (applied on export)" onChange={setBw}>
          Black &amp; white
        </Toggle>
      </div>
    </Section>
  )
}

/** A property's name as typed: lowercase words joined by _ (e.g. "Wall thickness" → wall_thickness). */
const propName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '_').slice(0, 40)

/** The card's optional properties: name / value rows to change or remove, Add (the usual ones or your own name) and
 *  Generate (the 3D metadata preset fills in polycount, size and category from the picture). */
function CardProperties({ s }: { s: BoardStack }) {
  // Rows added here and not given a value yet (a property is only kept once it has one).
  const [pending, setPending] = useState<string[]>([])
  const [other, setOther] = useState('')
  const metadata = usePrompt((st) => st.presets.find((p) => p.id === 'snip-3d-metadata'))
  const save = (props: CardProps) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, props }] }))
  const setValue = (k: string, raw: string) => {
    const v = raw.trim()
    const { [k]: _, ...rest } = s.props
    setPending((p) => p.filter((x) => x !== k))
    save(v ? { ...rest, [k]: v !== '' && Number.isFinite(Number(v)) ? Number(v) : v } : rest)
  }
  const add = (k: string) => {
    if (k && !(k in s.props) && !pending.includes(k)) setPending((p) => [...p, k])
  }
  const rows = [...Object.keys(s.props), ...pending.filter((k) => !(k in s.props))]
  return (
    <section className="flex flex-col gap-2 border-b border-line p-3 text-callout text-fg-muted" aria-label="Properties">
      <div className="flex items-center gap-2">
        <span className="font-medium text-fg-2">Properties</span>
        {metadata && s.image && (
          <button
            className="btn-ghost btn-sm ml-auto"
            disabled={s.busy}
            title={`Run the "${metadata.name}" preset: the AI fills in polycount, size and category from the picture`}
            onClick={() => attempt(() => api.edit({ stack: s.id, kind: 'edit', text: `{{preset:${metadata.id}}}` }), 'Filling in the properties')}
          >
            <Wand2 className="size-3" /> Generate
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1">
          {rows.map((k) => (
            <div key={k} className="contents">
              <span className="text-fg-faint">{PROP_LABEL[k] ?? k}</span>
              <CommitInput value={s.props[k] ?? ''} placeholder="Value" className="h-6 py-0 text-callout" onCommit={(v) => setValue(k, v)} />
              <IconButton
                size="sm"
                icon={X}
                label={`Remove ${PROP_LABEL[k] ?? k}`}
                onClick={() => (k in s.props ? setValue(k, '') : setPending((p) => p.filter((x) => x !== k)))}
              />
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {Object.keys(PROP_LABEL)
          .filter((k) => !rows.includes(k))
          .map((k) => (
            <button key={k} className="chip" onClick={() => add(k)}>
              <Plus className="size-3" /> {PROP_LABEL[k]}
            </button>
          ))}
        <input
          className="field h-6 min-w-0 flex-1 py-0 text-callout"
          placeholder="Other: name, Enter"
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            add(propName(other))
            setOther('')
          }}
        />
      </div>
    </section>
  )
}

/** Read-only facts about a card: the boxes cut from it, 3D, Unity. */
function CardFacts({ s }: { s: BoardStack }) {
  const found = useStudio((st) => (caps(s.kind).pictureEdits && s.image ? st.board?.stacks.filter((x) => x.box?.file === s.image?.file).length ?? 0 : 0))
  if (!s.model_status && !s.unity && !found) return null
  return (
    <section className="flex flex-col gap-1 border-b border-line p-3 text-callout text-fg-muted">
      {found > 0 && <div>{found} box{found > 1 ? 'es' : ''} cut from this image</div>}
      {s.model_status && <div>3D: {s.model_status}</div>}
      {s.unity && (
        <div className="truncate" title={s.unity.path}>
          Unity: {unityAsset(s.unity)}
          {s.unity.status ? ` · ${s.unity.status}` : ''}
        </div>
      )}
    </section>
  )
}

interface AgentInfo {
  thinking?: string
  prompt?: string
  ok?: boolean
  issue?: string
  retried?: boolean
  stopped?: boolean
  /** Each try: the instruction sent and what the check said about its result. */
  tries?: { prompt: string; ok: boolean; issue: string }[]
}

/** An agent edit, folded to its verdict: what it saw and planned, and how each try's check went (it retries until the
 *  check passes). */
function AgentNote({ agent }: { agent: AgentInfo }) {
  const [open, setOpen] = useState(false)
  const [tries, setTries] = useState(false)
  const list = agent.tries ?? []
  const n = list.length
  const summary = agent.stopped
    ? `Stopped after ${n || 1} ${n > 1 ? 'tries' : 'try'}`
    : agent.ok === false
      ? `Still off after ${n || 1} ${n > 1 ? 'tries' : 'try'}`
      : n > 1 ? `Passed on try ${n}` : agent.retried ? 'Fixed after a check' : 'Checked'
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="rounded-field border border-line bg-raised/60 text-caption leading-snug text-fg-2">
      <button className="flex h-7 w-full items-center gap-1 px-2 text-left font-medium text-fg-2 transition hover:text-fg" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Chevron className="size-3 text-fg-faint" />
        <Bot className="size-3.5 text-ai-fg" /> Agent note
        <span className={clsx('ml-auto font-normal', agent.ok === false ? 'text-warn' : 'text-fg-faint')}>{summary}</span>
      </button>
      {open && (
        <div className="px-2 pb-2">
          {agent.thinking}
          {agent.ok === false && agent.issue && <div className="mt-1 text-warn">Check: {agent.issue}</div>}
          {(agent.prompt || n > 0) && (
            <button className="mt-1 flex items-center gap-1 text-fg-faint hover:text-fg-2" onClick={() => setTries((v) => !v)}>
              {tries ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {n > 1 ? `The ${n} tries` : 'Instruction it wrote'}
            </button>
          )}
          {tries &&
            (n > 1 ? (
              <ol className="mt-1 flex flex-col gap-2">
                {list.map((t, i) => (
                  <li key={i} className={clsx('border-l-2 pl-2', t.ok ? 'border-success/60' : 'border-danger/50')}>
                    <div className={t.ok ? 'text-success' : 'text-danger'}>
                      Try {i + 1}: {t.ok ? 'passed' : t.issue || 'missed'}
                    </div>
                    <div className="whitespace-pre-wrap text-fg-muted">{t.prompt}</div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="mt-1 whitespace-pre-wrap text-fg-muted">{agent.prompt}</div>
            ))}
        </div>
      )}
    </div>
  )
}

function RepromptNote({ info }: { info: { request?: string; thinking?: string } }) {
  return (
    <div className="rounded-field border border-line bg-raised/60 px-2 py-1 text-caption leading-snug text-fg-2">
      <div className="font-medium text-fg">Re-prompted: {info.request}</div>
      {info.thinking && <div className="mt-0.5 text-fg-faint">{info.thinking}</div>}
    </div>
  )
}

/** Under the tiled preview: whether each seam matches, measured on the image. */
function SeamVerdict({ file }: { file: string }) {
  const [score, setScore] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    setScore(null)
    seamScore(fileUrl(file)).then(setScore, () => setScore(null))
  }, [file])
  if (!score) return <div className="border-b border-line px-3 py-1 text-caption text-fg-faint">Measuring the seams…</div>
  const x = verdict(score.x), y = verdict(score.y)
  return (
    <div className="border-b border-line px-3 py-1 text-caption text-fg-faint" title="The step across each seam compared with the step between neighbouring pixels inside the image">
      Left/right: <span className={x.ok ? 'text-success' : 'text-warn'}>{x.text}</span> · Top/bottom:{' '}
      <span className={y.ok ? 'text-success' : 'text-warn'}>{y.text}</span>
      {!(x.ok && y.ok) && <span className="text-fg-ghost"> · Adjust › Make seamless fixes it</span>}
    </div>
  )
}

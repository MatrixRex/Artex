import { useEffect, useRef, useState } from 'react'
import { Plug, RotateCcw, ScrollText, X } from 'lucide-react'
import { api } from '../lib/api'
import { prompts, type GlobalSettings, type Preset } from '../lib/types'
import { attempt } from '../studio/store'
import { loadPresets, usePrompt } from '../studio/prompt'
import { openAiProviders } from '../studio/ai'
import { useModal } from './useModal'
import { IconButton, NumberField } from './ui'

interface Props {
  settings: GlobalSettings
  onChange: (s: Partial<GlobalSettings>) => void
  /** With a project open; without it the project's own parts are left out. */
  onContext?: () => void
  onClose: () => void
}

export function SettingsDialog({ settings: s, onChange, onContext, onClose }: Props) {
  const modal = useModal(onClose)
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={onClose}>
      <div className="material-sheet max-h-full w-[480px] max-w-full overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">Settings</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="flex flex-col gap-3">
          {onContext && <div className="flex items-center gap-2 rounded-pop border border-line p-3">
            <ScrollText className="size-4 shrink-0 text-fg-muted" />
            <div className="min-w-0 flex-1">
              <div className="text-body text-fg-2">Project context</div>
              <div className="text-caption leading-snug text-fg-faint">The brief, art style, rules and linked guides every AI step reads</div>
            </div>
            <button className="btn" onClick={onContext}>
              Edit…
            </button>
          </div>}
          <div className="grid grid-cols-3 gap-3">
            <div className="lbl" title="Jobs to run at once at the start; the limit rises while calls keep succeeding">
              Parallel jobs (start)
              <SettingNumber value={s.parallel} onCommit={(v) => onChange({ parallel: v })} />
            </div>
            <div className="lbl" title="The parallel limit never rises above this">
              Parallel max
              <SettingNumber value={s.max_parallel} onCommit={(v) => onChange({ max_parallel: v })} />
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-pop border border-line p-3">
            <Plug className="size-4 shrink-0 text-fg-muted" />
            <div className="min-w-0 flex-1">
              <div className="text-body text-fg-2">AI providers</div>
              <div className="text-caption leading-snug text-fg-faint">Connections, keys and the model for each job (all projects)</div>
            </div>
            <button className="btn" onClick={openAiProviders}>
              Set up…
            </button>
          </div>
          <label className="lbl">
            Quality (all projects)
            <select className="field" value={s.quality} onChange={(e) => onChange({ quality: e.target.value })}>
              {['low', 'medium', 'high'].map((q) => (
                <option key={q}>{q}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-body text-fg-2">
            <input type="checkbox" checked={s.notify} onChange={(e) => onChange({ notify: e.target.checked })} />
            Windows notification when a batch is done
          </label>
          <SystemPrompts />
          {onContext && <Storage />}
        </div>
      </div>
    </div>
  )
}

/** What the studio sends to the AI for its own operations (Extract, Detect…): 'action' presets, edited here, Reset
 *  restores the shipped text. Folded: they rarely need changing. */
function SystemPrompts() {
  const presets = usePrompt((st) => st.presets).filter((p) => p.kind === 'action')
  const [open, setOpen] = useState('')
  const [text, setText] = useState('')
  useEffect(() => void loadPresets(), [])
  const kindOf = (p: Preset) => p.id.replace(/^action-/, '') as prompts.ActionKind
  const edited = (p: Preset) => p.prompt.trim() !== prompts.ACTION_TEMPLATES[kindOf(p)]
  async function save(p: Preset) {
    if (await attempt(() => api.savePreset({ ...p, prompt: text }))) {
      await loadPresets()
      setOpen('')
    }
  }
  async function reset(p: Preset) {
    await attempt(() => api.resetPreset(p.id))
    await loadPresets()
    setOpen('')
  }
  if (!presets.length) return null
  return (
    <details className="mt-1 rounded-pop border border-line p-3 text-body">
      <summary className="cursor-pointer text-caption font-medium text-fg-faint">System prompts (all projects)</summary>
      <div className="mt-1 text-caption leading-snug text-fg-ghost">
        What the studio sends to the AI for its own steps. You rarely need to change these; Reset puts the original back.
      </div>
      <div className="mt-2 flex flex-col gap-1">
        {presets.map((p) =>
          open === p.id ? (
            <div key={p.id} className="flex flex-col gap-2 rounded-field bg-raised p-2">
              <div className="text-body text-fg">{prompts.ACTION_NAMES[kindOf(p)] ?? p.name}</div>
              <div className="text-caption leading-snug text-fg-faint">{prompts.ACTION_HELP[kindOf(p)]}</div>
              <textarea className="field" rows={10} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
              <div className="flex items-center gap-2">
                <button className="btn-ghost" title="Back to the original text" onClick={() => reset(p)}>
                  <RotateCcw className="size-3.5" /> Reset
                </button>
                <button className="btn ml-auto" onClick={() => setOpen('')}>
                  Cancel
                </button>
                <button className="btn-primary" onClick={() => save(p)} disabled={!text.trim()}>
                  Save
                </button>
              </div>
            </div>
          ) : (
            <button
              key={p.id}
              className="flex flex-col rounded-field px-2 py-1 text-left transition hover:bg-hover active:bg-press"
              onClick={() => {
                setText(p.prompt)
                setOpen(p.id)
              }}
            >
              <span className="flex items-center gap-2 text-body text-fg-2">
                {prompts.ACTION_NAMES[kindOf(p)] ?? p.name}
                {edited(p) && <span className="text-caption text-warn">edited</span>}
              </span>
              <span className="line-clamp-1 text-caption text-fg-faint">{prompts.ACTION_HELP[kindOf(p)]}</span>
            </button>
          ),
        )}
      </div>
    </details>
  )
}

/** This project's unused images (not a version of any card, not an input to one): free their disk space. */
function Storage() {
  const [info, setInfo] = useState<{ images: number; bytes: number; cards: number } | null>(null)
  const [done, setDone] = useState('')
  useEffect(() => {
    api.purgeInfo().then(setInfo, () => setInfo(null))
  }, [done])
  if (!info) return null
  const mb = (info.bytes / 1048576).toFixed(1)
  return (
    <div className="mt-1 rounded-pop border border-line p-3 text-body">
      <div className="mb-1 text-caption font-medium text-fg-faint">Storage (this project)</div>
      {info.images || info.cards ? (
        <div className="flex items-center gap-2">
          <span className="text-fg-2">
            {info.images} unused image{info.images === 1 ? '' : 's'} ({mb} MB){info.cards ? `, ${info.cards} removed card(s)` : ''}
          </span>
          <button
            className="btn-danger ml-auto"
            onClick={async () => {
              if (!confirm(`Delete ${info.images} unused image(s) (${mb} MB) and ${info.cards} removed card(s) for good? This cannot be undone.`)) return
              const r = await api.purge()
              setDone(`Freed ${(r.bytes / 1048576).toFixed(1)} MB`)
            }}
          >
            Purge
          </button>
        </div>
      ) : (
        <div className="text-fg-faint">{done || 'Nothing unused: every image is part of a card’s history.'}</div>
      )}
    </div>
  )
}

/** A whole number from 1 to 64 that is saved when an edit ends, not on every step of a drag. */
function SettingNumber({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(value)
  const cur = useRef(value)
  useEffect(() => ((cur.current = value), setV(value)), [value])
  const change = (x: number) => ((cur.current = Math.round(x)), setV(cur.current))
  return <NumberField value={v} min={1} max={64} onChange={change} onDone={() => cur.current !== value && onCommit(cur.current)} />
}

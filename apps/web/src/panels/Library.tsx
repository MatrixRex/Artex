import { useState } from 'react'
import { Pencil, Plus, RotateCcw, Sparkles, Star, Trash2, Type } from 'lucide-react'
import clsx from 'clsx'
import { api } from '../lib/api'
import { ASPECTS, PRESET_MODES, type Aspect, type Preset, type PresetKind } from '../lib/types'
import { attempt } from '../studio/store'
import { loadPresets, presetInserter, setDraft, toggleFavorite, toggleStyle, usePrompt } from '../studio/prompt'
import { RecipesSection } from '../studio/Runs'
import { useModal } from '../components/useModal'
import { IconButton } from '../components/ui'

const KINDS: { kind: PresetKind; title: string; hint: string }[] = [
  { kind: 'style', title: 'Styles', hint: 'Art direction added to everything you generate or edit. Click to turn on; several can be stacked.' },
  { kind: 'snippet', title: 'Prompt presets', hint: 'Click to insert as a chip (or type / in the prompt). Starred ones are buttons in the bar.' },
]

/** Presets: saved styles and prompt presets, shared by all projects. Starred ones come first. The system prompts (also
 *  'action' presets) are in Settings. */
export function Library({ extra }: { extra?: React.ReactNode }) {
  const presets = usePrompt((s) => s.presets)
  const active = usePrompt((s) => s.draft.styles)
  const [editing, setEditing] = useState<Partial<Preset> | null>(null)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-4">
      {KINDS.map(({ kind, title, hint }) => (
        <section key={kind} className="border-b border-line pb-2">
          <div className="flex h-8 items-center pr-2 pl-3">
            <span className="text-caption font-semibold text-fg-2">{title}</span>
            <IconButton size="sm" className="ml-auto" icon={Plus} label={`New ${kind}`} onClick={() => setEditing({ kind, name: '', prompt: '' })} />
          </div>
          <div className="px-3 pb-2 text-caption text-fg-faint">{hint}</div>
          {presets
            .filter((p) => p.kind === kind)
            .map((p) => (
              <div key={p.id} className={clsx('group flex items-start gap-2 py-1 pr-2 pl-3 transition', active.includes(p.id) ? 'bg-sel/15' : 'hover:bg-hover')}>
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() =>
                    p.kind === 'style'
                      ? toggleStyle(p)
                      : presetInserter.current
                        ? presetInserter.current(p.id)
                        : setDraft({ text: [usePrompt.getState().draft.text.trim(), `{{preset:${p.id}}}`].filter(Boolean).join(' ') })
                  }
                >
                  <div className={clsx('flex items-center gap-1.5 text-body', active.includes(p.id) ? 'text-fg' : 'text-fg-2')}>
                    {p.kind === 'style' ? <Sparkles className="size-3.5 shrink-0" /> : <Type className="size-3.5 shrink-0" />}
                    <span className="truncate">{p.name}</span>
                  </div>
                  <div className="line-clamp-2 text-caption leading-snug text-fg-faint">{p.prompt}</div>
                </button>
                <button
                  className={clsx('btn-ghost btn-sm btn-icon', !p.favorite && 'hidden group-hover:inline-flex')}
                  title={p.favorite ? 'Unfavourite' : 'Favourite: show first' + (p.kind === 'snippet' ? ' and as a button in the bar' : '')}
                  onClick={() => attempt(() => toggleFavorite(p))}
                >
                  <Star className={clsx('size-3.5', p.favorite ? 'fill-star text-star' : 'text-fg-faint')} />
                </button>
                <div className="hidden shrink-0 group-hover:flex">
                  <IconButton size="sm" icon={Pencil} label="Edit" onClick={() => setEditing(p)} />
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label="Delete"
                    onClick={async () => {
                      if (!confirm(`Delete "${p.name}"?`)) return
                      await attempt(() => api.deletePreset(p.id))
                      loadPresets()
                    }}
                  />
                </div>
              </div>
            ))}
        </section>
      ))}
      <RecipesSection />
      {extra}
      {editing && <PresetEditor preset={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

export function PresetEditor({ preset, onClose }: { preset: Partial<Preset>; onClose: () => void }) {
  const modal = useModal(onClose)
  const [p, setP] = useState(preset)
  const set = (u: Partial<Preset>) => setP((x) => ({ ...x, ...u }))
  const setDefault = (u: Partial<NonNullable<Preset['defaults']>>) => set({ defaults: { ...p.defaults, ...u } })
  async function save() {
    if (!p.name?.trim()) return
    if (await attempt(() => api.savePreset(p))) {
      await loadPresets()
      onClose()
    }
  }
  const label = p.kind === 'style' ? 'Art direction (added to every prompt that uses this style)' : 'Prompt text'
  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-popover) grid place-items-center bg-scrim/50" onClick={onClose}>
      <div
        className="material-sheet flex w-[560px] flex-col gap-3 p-5"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <h2 className="text-title3 font-semibold text-fg">
          {p.id ? 'Edit' : 'New'} {p.kind === 'snippet' ? 'prompt preset' : p.kind}
        </h2>
        <label className="lbl">
          Name
          <input className="field" value={p.name ?? ''} onChange={(e) => set({ name: e.target.value })} autoFocus />
        </label>
        <label className="lbl">
          {label}
          <textarea className="field" rows={4} value={p.prompt ?? ''} onChange={(e) => set({ prompt: e.target.value })} />
        </label>
        {p.kind === 'snippet' && (
          <div className="flex flex-col gap-2 text-callout text-fg-2">
            <div className="flex items-center gap-2" role="radiogroup" aria-label="What it does to a card">
              <span className="text-fg-faint">On a card it makes</span>
              {PRESET_MODES.map((m) => (
                <button
                  key={m.value}
                  role="radio"
                  aria-checked={(p.mode ?? 'edit') === m.value}
                  className={clsx('chip', (p.mode ?? 'edit') === m.value && 'chip-on')}
                  title={m.hint}
                  onClick={() => set({ mode: m.value })}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="text-caption text-fg-faint">{PRESET_MODES.find((m) => m.value === (p.mode ?? 'edit'))!.hint}</div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!p.favorite} onChange={(e) => set({ favorite: e.target.checked })} />
              Favourite (a button in the bar)
            </label>
            <label className="flex items-center gap-2" title="For colour fixes: the model sees the original next to the image it edits">
              <input type="checkbox" checked={!!p.options?.attachOriginal} onChange={(e) => set({ options: { ...p.options, attachOriginal: e.target.checked } })} />
              When editing, attach the card's original (source crop or first version) as a reference
            </label>
            <label className="flex items-center gap-2" title="Restyles keep the exact cut-out shape">
              <input type="checkbox" checked={!!p.options?.keepOutline} onChange={(e) => set({ options: { ...p.options, keepOutline: e.target.checked } })} />
              Keep the original outline on transparent images
            </label>
            <label className="flex items-center gap-2" title="Make solid uses it: the fixes the AI check listed">
              <input type="checkbox" checked={!!p.options?.withNote} onChange={(e) => set({ options: { ...p.options, withNote: e.target.checked } })} />
              When editing, add the card's latest note (e.g. its AI check) as the fixes to make
            </label>
          </div>
        )}
        {p.kind === 'style' && (
          <>
            <label className="lbl">
              Avoid
              <input className="field" value={p.avoid ?? ''} placeholder="text, watermarks, photorealism…" onChange={(e) => set({ avoid: e.target.value })} />
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label className="lbl">
                Aspect when picked
                <select className="field" value={p.defaults?.aspect ?? ''} onChange={(e) => setDefault({ aspect: (e.target.value || undefined) as Aspect | undefined })}>
                  <option value="">Keep</option>
                  {ASPECTS.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
              <label className="lbl">
                Background
                <select
                  className="field"
                  value={p.defaults?.transparent === undefined ? '' : p.defaults.transparent ? 'yes' : 'no'}
                  onChange={(e) => setDefault({ transparent: e.target.value === '' ? undefined : e.target.value === 'yes' })}
                >
                  <option value="">Keep</option>
                  <option value="yes">Transparent</option>
                  <option value="no">Opaque</option>
                </select>
              </label>
              <label className="lbl">
                Quality
                <select className="field" value={p.defaults?.quality ?? ''} onChange={(e) => setDefault({ quality: e.target.value || undefined })}>
                  <option value="">Keep</option>
                  {['low', 'medium', 'high'].map((q) => (
                    <option key={q}>{q}</option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}
        <div className="flex items-center gap-2 pt-1">
          {p.builtin && (
            <button
              className="btn-ghost"
              title="Back to the built-in text"
              onClick={async () => {
                await attempt(() => api.resetPreset(p.id!))
                await loadPresets()
                onClose()
              }}
            >
              <RotateCcw className="size-3.5" /> Reset
            </button>
          )}
          <button className="btn ml-auto" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={save} disabled={!p.name?.trim()}>
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

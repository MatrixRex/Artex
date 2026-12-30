import { useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Play, Plus, Save, Trash2, X } from 'lucide-react'
import { STEPS, chatLinks, type Recipe, type RecipeInput, type Step, type StepType } from '../lib/types'
import { api } from '../lib/api'
import { attempt, studio } from '../studio/store'
import { usePrompt } from '../studio/prompt'
import { useModal } from './useModal'
import { IconButton, NumberField } from './ui'

export interface EditorDraft {
  id?: string
  name: string
  description: string
  input: RecipeInput
  steps: Step[]
  builtin?: boolean
  /** Agent plans: why the AI chose these steps, the suggested budget and the goal text. */
  explanation?: string
  maxImages?: number
  goal?: string
  /** A chat's plan: it runs on the cards the chat is linked to, not the selection. */
  chat?: string
}

/** Edit a recipe (or an Agent plan): an ordered list of steps with their settings. Run it or save it. */
export function RecipeEditor({ draft, onClose, onSaved }: { draft: EditorDraft; onClose: () => void; onSaved?: () => void }) {
  const modal = useModal(onClose)
  const [r, setR] = useState<EditorDraft>(draft)
  const [input, setInput] = useState(draft.goal ?? '')
  const [budget, setBudget] = useState(draft.maxImages ?? 60)
  const [busy, setBusy] = useState('')
  // The list from the store, filtered here (a selector that filters returns a new list every time and loops).
  const presets = usePrompt((s) => s.presets)
  const styles = presets.filter((p) => p.kind === 'style')
  const snippets = presets.filter((p) => p.kind === 'snippet')
  const selection = studio.get().selected
  // A chat's plan works on the chat's cards (the server takes them from the chat when it starts).
  const chatCards = draft.chat ? chatOf(draft.chat) : null
  const set = (u: Partial<EditorDraft>) => setR((x) => ({ ...x, ...u }))
  const setStep = (i: number, s: Step) => set({ steps: r.steps.map((x, j) => (j === i ? s : x)) })
  const move = (i: number, d: number) => {
    const steps = [...r.steps]
    const [s] = steps.splice(i, 1)
    steps.splice(Math.max(0, Math.min(steps.length, i + d)), 0, s)
    set({ steps })
  }

  async function save() {
    setBusy('Saving')
    const ok = await attempt(() => api.saveRecipe({ id: r.id, name: r.name, description: r.description, input: r.input, steps: r.steps }))
    setBusy('')
    if (ok) {
      onSaved?.()
      onClose()
    }
  }

  async function run() {
    setBusy('Starting')
    const ok = await attempt(() => api.startRun({ name: r.name, steps: r.steps, input, selection, chat: draft.chat, maxImages: budget }))
    setBusy('')
    if (ok) onClose()
  }

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={onClose}>
      <div className="material-sheet flex max-h-[90vh] w-[720px] max-w-full flex-col" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line p-4">
          <input className="field flex-1 text-title3 font-semibold" value={r.name} onChange={(e) => set({ name: e.target.value })} placeholder="Recipe name" />
          <IconButton icon={X} label="Close (Esc)" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {r.explanation && <div className="mb-3 rounded-pop bg-ai/10 px-3 py-2 text-body text-fg-2">{r.explanation}</div>}
          <div className="mb-3 grid grid-cols-[1fr_auto] gap-2">
            <input className="field" value={r.description} onChange={(e) => set({ description: e.target.value })} placeholder="What it does (shown in the Library)" />
            <select className="field w-44" value={r.input} onChange={(e) => set({ input: e.target.value as RecipeInput })} title="What the recipe starts from">
              <option value="text">Starts from text</option>
              <option value="selection">Starts from selected cards</option>
              <option value="both">Text and/or selection</option>
            </select>
          </div>
          <ol className="flex flex-col gap-2">
            {r.steps.map((s, i) => {
              const info = STEPS[s.type]
              return (
                <li key={i} className="rounded-pop border border-line bg-raised p-3">
                  <div className="flex items-center gap-2">
                    <span className="grid size-6 place-items-center shrink-0 rounded-full bg-control text-caption font-medium tabular-nums text-fg-2">{i + 1}</span>
                    <select className="field w-56" value={s.type} onChange={(e) => setStep(i, { type: e.target.value as StepType, params: {} })}>
                      {(Object.keys(STEPS) as StepType[]).map((t) => (
                        <option key={t} value={t}>
                          {STEPS[t].label}
                        </option>
                      ))}
                    </select>
                    <span className="min-w-0 flex-1 truncate text-callout text-fg-faint">{info.help}</span>
                    <div className="flex items-center gap-0.5">
                      <IconButton size="sm" icon={ArrowUp} label="Move up" disabled={!i} onClick={() => move(i, -1)} />
                      <IconButton size="sm" icon={ArrowDown} label="Move down" disabled={i === r.steps.length - 1} onClick={() => move(i, 1)} />
                      <IconButton size="sm" icon={Trash2} label="Remove this step" onClick={() => set({ steps: r.steps.filter((_, j) => j !== i) })} />
                    </div>
                  </div>
                  {s.note && <div className="mt-1 pl-8 text-caption text-fg-faint">{s.note}</div>}
                  {info.params.length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2 pl-8">
                      {info.params.map((pm) => {
                        const v = s.params?.[pm.key] ?? pm.default
                        const put = (val: unknown) => setStep(i, { ...s, params: { ...s.params, [pm.key]: val } })
                        return (
                          <label key={pm.key} className={pm.type === 'text' || pm.type === 'styles' ? 'lbl col-span-3' : 'lbl'}>
                            {pm.label}
                            {pm.type === 'text' ? (
                              <input className="field" value={String(v ?? '')} onChange={(e) => put(e.target.value)} />
                            ) : pm.type === 'number' ? (
                              <NumberField value={Number(v ?? 0)} onChange={put} />
                            ) : pm.type === 'boolean' ? (
                              <input type="checkbox" className="mt-1 size-4" checked={!!v} onChange={(e) => put(e.target.checked)} />
                            ) : pm.type === 'preset' ? (
                              <select className="field" value={String(v)} onChange={(e) => put(e.target.value)}>
                                {snippets.map((x) => (
                                  <option key={x.id} value={x.id}>
                                    {x.name}
                                  </option>
                                ))}
                              </select>
                            ) : pm.type === 'select' ? (
                              <select className="field" value={String(v)} onChange={(e) => put(e.target.value)}>
                                {pm.options!.map((o) => (
                                  <option key={o}>{o}</option>
                                ))}
                              </select>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {styles.map((st) => {
                                  const on = ((v as string[]) ?? []).includes(st.id)
                                  return (
                                    <button
                                      key={st.id}
                                      className={on ? 'chip chip-on' : 'chip'}
                                      onClick={() => put(on ? (v as string[]).filter((x) => x !== st.id) : [...((v as string[]) ?? []), st.id])}
                                    >
                                      {st.name}
                                    </button>
                                  )
                                })}
                                {s.type === 'restyle' && !((v as string[]) ?? []).length && <span className="text-caption text-fg-faint">none picked = all styles</span>}
                              </div>
                            )}
                          </label>
                        )
                      })}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
          <button className="btn-ghost mt-2" onClick={() => set({ steps: [...r.steps, { type: 'generate', params: {} }] })}>
            <Plus className="size-3.5" /> Add step
          </button>
          <div className="mt-2 text-caption text-fg-ghost">Text settings can use {'{{input}}'}: the text you give when you run it.</div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line p-4">
          <input className="field min-w-48 flex-1" value={input} onChange={(e) => setInput(e.target.value)} placeholder={r.input === 'selection' ? 'Optional text input' : 'Input text (the brief)'} />
          <NumberField label="Max images" title="The run stops before a step would go over this many images" value={budget} min={1} max={500} onChange={(v) => setBudget(Math.round(v))} />
          <span className="max-w-64 truncate text-callout text-fg-faint" title={chatCards ? chatCards.join(', ') : undefined}>
            {chatCards ? (chatCards.length ? `On the chat's cards: ${chatCards.join(', ')}` : 'The chat has no cards') : selection.length ? `${selection.length} selected` : 'no selection'}
          </span>
          {busy && <Loader2 className="size-4 animate-spin text-ai-fg" />}
          <button className="btn" onClick={save} disabled={!!busy || !r.name.trim() || !r.steps.length}>
            <Save className="size-3.5" /> {r.id ? 'Save' : 'Save as recipe'}
          </button>
          <button className="btn-ai" onClick={run} disabled={!!busy || !r.steps.length}>
            <Play className="size-3.5" /> Run
          </button>
        </div>
      </div>
    </div>
  )
}

/** The names of the cards a chat is linked to. */
function chatOf(id: string) {
  const { stacks } = studio.get()
  const s = stacks[id]
  return chatLinks(s?.origin, s?.thread)
    .map((x) => stacks[x])
    .filter((x) => x && x.kind !== 'chat')
    .map((x) => x.label || x.id)
}

export const recipeToDraft = (r: Recipe): EditorDraft => ({ ...r })

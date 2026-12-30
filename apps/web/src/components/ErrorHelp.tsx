import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { api } from '../lib/api'
import type { ErrorHelp as Help, ToolPermission } from '../lib/types'
import { loadAi, openAiProviders, useAi } from '../studio/ai'

export interface HelpActions {
  onRun: (action: number) => void
  onAllow: (tool: string, permission: ToolPermission) => void
  onSettings: () => void
  /** Run what failed again; absent when it cannot be. */
  onRetry?: () => void
}

/** The Text model's help under an error: what it means, what Artex may run for it, and what to do by hand. */
export function HelpCard({ help, busy, error, onRun, onAllow, onSettings, onRetry }: { help: Help; busy?: boolean; error?: string } & HelpActions) {
  const fixed = help.actions.some((a) => a.state === 'done')
  return (
    <div className="pointer-events-auto flex w-full flex-col gap-2 rounded-pop border border-ai/35 bg-ai/10 px-3 py-2">
      <div className="text-caption font-medium text-ai-fg">The model's suggestion</div>
      {help.explanation && <div className="selectable-text break-words text-callout text-fg">{help.explanation}</div>}
      {help.permission && <div className="text-caption text-warn">This looks like a permission problem.</div>}
      {help.actions.map((a, i) => (
        <div key={i} className="flex flex-col gap-1">
          {a.why && <div className="selectable-text break-words text-callout text-fg-2">{a.why}</div>}
          {a.tool && (
            <>
              <code className="selectable-text max-h-24 overflow-y-auto break-all rounded-field bg-raised px-2 py-1 text-caption text-fg-muted">
                {a.tool} {a.args}
              </code>
              {a.result && <div className={clsx('selectable-text line-clamp-3 break-all text-caption', a.state === 'failed' ? 'text-danger' : 'text-fg-muted')}>{a.result}</div>}
              {a.permission === 'never' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 text-caption text-warn">
                    {a.tool} of {help.connection} needs your permission.
                  </span>
                  <button type="button" className="btn-ghost btn-sm" onClick={onSettings}>
                    Settings…
                  </button>
                  <button type="button" className="btn-outline btn-sm" disabled={busy} onClick={() => onAllow(a.tool!, 'ask')} title="Artex asks each time before running it">
                    Allow, ask first
                  </button>
                  <button type="button" className="btn-outline btn-sm" disabled={busy} onClick={() => onAllow(a.tool!, 'always')} title="Artex may run it by itself, also in chat">
                    Always allow
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-end gap-2">
                  {a.state === 'done' && <span className="text-caption text-success">Done</span>}
                  <button type="button" className="btn-primary btn-sm" disabled={busy || a.state === 'running'} onClick={() => onRun(i)}>
                    {a.state === 'running' ? 'Running…' : a.state === 'idle' ? 'Run' : 'Run again'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ))}
      {help.other.length > 0 && (
        <div className="flex flex-col gap-1">
          <div className="text-caption font-medium text-fg-faint">Other ways to solve it</div>
          <ul className="selectable-text list-disc pl-4 text-callout text-fg-muted">
            {help.other.map((o, i) => (
              <li key={i} className="break-words">
                {o}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <div className="text-caption text-danger">{error}</div>}
      <div className="flex items-center gap-2">
        <span className="t-hint min-w-0 flex-1">Asked your Text model, which uses your plan or credits.</span>
        {fixed && onRetry && (
          <button type="button" className="btn-outline btn-sm shrink-0" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    </div>
  )
}

/** Under a shown error: asks for help with it by itself, and shows nothing when there is none to give. */
export function ErrorHelp({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const [help, setHelp] = useState<Help | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const ready = useAi((s) => !!s.state?.status.text.ready)
  // Permissions changed in the settings dialog show here once it closes.
  const settings = useAi((s) => s.open)
  useEffect(() => {
    if (!ready || settings) return
    let on = true
    setAsking(true)
    api.errorHelp(error).then(
      (r) => on && (setHelp(r.help), setAsking(false)),
      () => on && setAsking(false),
    )
    return () => {
      on = false
    }
  }, [error, ready, settings])
  useEffect(() => {
    setHelp(null)
    setFailed('')
  }, [error])

  if (!help)
    return asking ? (
      <div className="flex items-center gap-2 text-caption text-fg-faint">
        <Loader2 className="size-3.5 animate-spin" /> Asking your Text model about this…
      </div>
    ) : null
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    setFailed('')
    try {
      await run()
    } catch (e) {
      setFailed((e as Error).message)
    }
    setBusy(false)
  }
  return (
    <HelpCard
      help={help}
      busy={busy}
      error={failed}
      onRun={(i) => void act(async () => setHelp((await api.runHelp(help.id, i)).help))}
      onAllow={(tool, permission) =>
        void act(async () => {
          await api.setToolPermission(help.entry, tool, permission)
          await loadAi(false)
          setHelp((await api.errorHelp(error)).help)
        })
      }
      onSettings={openAiProviders}
      onRetry={onRetry}
    />
  )
}

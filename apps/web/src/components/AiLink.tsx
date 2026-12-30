/** Adding an MCP server from a link (server ai/link.ts): the link, what will run, and where it stands. Everything the
 *  text model or the page wrote is shown as plain text. */
import { useState } from 'react'
import { externalPrompt, LINK_BUSY, type LinkFlow, type LinkPlan, type McpCall, type McpConfig } from '../lib/types'
import { McpPreview } from './AiProvidersDialog'

const JOB_NAMES = { ask: 'Text', image: 'Pictures', model3d: '3D models' } as const

export function LinkForm({ canSetUp, onSetUp, onCancel }: { canSetUp: boolean; onSetUp: (link: string) => void; onCancel: () => void }) {
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState<'' | 'done' | 'byhand'>('')
  const ready = /^https:\/\/\S+\.\S+/.test(link.trim())
  async function copy() {
    try {
      await navigator.clipboard.writeText(externalPrompt(link.trim()))
      setCopied('done')
    } catch {
      setCopied('byhand')
    }
  }
  return (
    <form
      className="flex flex-col gap-3 rounded-pop border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && canSetUp) onSetUp(link.trim())
      }}
    >
      <label className="lbl">
        Link to an MCP server or its instructions
        <input className="field" value={link} autoFocus spellCheck={false} placeholder="https://github.com/owner/mcp-server" onChange={(e) => (setLink(e.target.value), setCopied(''))} />
      </label>
      <div className="t-hint">
        {canSetUp
          ? 'Your Text model reads the page and writes a plan. Nothing runs until you approve it. Uses your plan or credits.'
          : 'Connect a Text model above, or copy the prompt for a coding agent.'}
      </div>
      {copied === 'byhand' && <textarea className="field" rows={6} readOnly aria-label="Prompt" value={externalPrompt(link.trim())} onFocus={(e) => e.target.select()} />}
      <div className="flex items-center gap-2">
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn ml-auto" disabled={!ready} title="For Claude Code, Codex or another coding agent to set it up" onClick={() => void copy()}>
          {copied === 'done' ? 'Copied' : 'Copy prompt'}
        </button>
        <button type="submit" className="btn-primary" disabled={!ready || !canSetUp}>
          Set up
        </button>
      </div>
    </form>
  )
}

export interface LinkActions {
  /** Go on from the step shown: install, continue, turn on or try again. */
  onNext: (secrets?: Record<string, string>) => void
  /** Run one of the by-hand steps. */
  onRun: (step: number) => void
  /** Cancel, or close a finished one. */
  onCancel: () => void
}

const TITLE: Record<LinkFlow['step'], string> = {
  reading: 'Reading the link…',
  planning: 'Planning the set-up…',
  review: 'Check what will run',
  installing: 'Installing…',
  manual: 'Your turn',
  connecting: 'Starting it…',
  mapping: 'Matching its tools to jobs…',
  confirm: 'Check the jobs',
  testing: 'Testing the connection…',
  done: 'Connected',
  failed: 'That did not work',
  cancelled: 'Cancelled',
}

const Label = ({ children }: { children: string }) => <div className="text-caption font-medium text-fg-faint">{children}</div>
const Code = ({ children }: { children: string }) => <code className="block break-all rounded-field bg-raised px-3 py-1 text-caption text-fg-muted">{children}</code>

function Review({ plan, secrets, onSecret }: { plan: LinkPlan; secrets: Record<string, string>; onSecret: (key: string, value: string) => void }) {
  return (
    <>
      <div className="break-words text-body text-fg-2">{plan.summary}</div>
      <div className="t-hint">
        Written by your Text model.
        <span className="block break-all">
          From {plan.source.url}
          {plan.source.commit ? ` at ${plan.source.commit.slice(0, 7)}` : ''}
        </span>
        {plan.folder && <span className="block break-all">Into {plan.folder}</span>}
      </div>
      {plan.needs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-caption">
          <span className="text-fg-faint">Needs:</span>
          {plan.needs.map((n) =>
            n.found ? (
              <span key={n.name} className="text-fg-muted">
                {n.name} (found)
              </span>
            ) : (
              <a key={n.name} className="text-danger underline" href={n.page} target="_blank" rel="noreferrer">
                {n.name} (missing: get it)
              </a>
            ),
          )}
        </div>
      )}
      {plan.steps.length > 0 && (
        <div className="flex flex-col gap-1">
          <Label>Commands to run</Label>
          {plan.steps.map((s, i) => (
            <div key={i}>
              <Code>{`${i + 1}. ${s.argv.join(' ')}`}</Code>
              {s.why && <div className="text-caption text-fg-faint">{s.why}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Label>The server</Label>
        <McpPreview config={plan.server} />
      </div>
      {plan.secrets.map((s) => (
        <label key={`${s.where}.${s.name}`} className="lbl">
          {s.label || s.name} ({s.name}){s.optional ? ', optional' : ''}
          <input type="password" className="field" autoComplete="off" value={secrets[`${s.where}.${s.name}`] ?? ''} onChange={(e) => onSecret(`${s.where}.${s.name}`, e.target.value)} />
        </label>
      ))}
      {plan.manual.length > 0 && (
        <div className="flex flex-col gap-1">
          <Label>After installing, you</Label>
          {plan.manual.map((m, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="break-words text-caption text-fg-muted">{m.text}</div>
              {m.command && <Code>{m.command}</Code>}
            </div>
          ))}
        </div>
      )}
      {plan.warnings.map((w, i) => (
        <div key={i} className="break-words text-caption text-warn">
          {w}
        </div>
      ))}
      <div className="t-hint">These download and run other people’s code with your user’s rights. Artex can’t check what it does.</div>
    </>
  )
}

function Jobs({ config }: { config: McpConfig }) {
  const jobs = (['ask', 'image', 'model3d'] as const).flatMap((k) => ((config[k] ?? []) as McpCall[]).map((call) => ({ name: JOB_NAMES[k], call })))
  return (
    <>
      {jobs.map(({ name, call }, i) => (
        <div key={i} className="flex flex-col gap-1">
          <Label>{`${name}: ${call.tool}${call.poll ? `, then ${call.poll.tool} until done` : ''}`}</Label>
          <Code>{JSON.stringify(call.args)}</Code>
        </div>
      ))}
      {config.folder && <div className="t-hint break-all">Reads results from {config.folder}</div>}
    </>
  )
}

/** The by-hand steps: run with a click, or copy the whole line into a terminal. */
function ByHand({ flow, onRun }: { flow: LinkFlow; onRun: (step: number) => void }) {
  const [copied, setCopied] = useState(-1)
  return (
    <>
      {flow.plan?.manual.map((m, i) => {
        const ran = flow.runs?.[i]
        return (
          <div key={i} className="flex flex-col gap-1">
            <div className="break-words text-caption text-fg-2">{m.text}</div>
            {m.command && (
              <>
                <div className="flex items-center gap-2">
                  <button className="btn-primary btn-sm" disabled={ran?.state === 'running'} onClick={() => onRun(i)}>
                    {m.signIn ? 'Open sign-in window' : 'Run'}
                  </button>
                  <button className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(m.command!).then(() => setCopied(i))}>
                    {copied === i ? 'Copied' : 'Copy command'}
                  </button>
                  {ran && (
                    <span className={`text-caption ${ran.state === 'failed' ? 'text-danger' : 'text-fg-faint'}`}>
                      {ran.state === 'running' ? 'Running…' : ran.state === 'done' ? 'Done' : 'Failed'}
                    </span>
                  )}
                </div>
                <Code>{m.command}</Code>
                {ran?.log && <div className="whitespace-pre-wrap break-words text-caption text-fg-faint">{ran.log.split('\n').slice(-4).join('\n')}</div>}
              </>
            )}
          </div>
        )
      })}
    </>
  )
}

/** The one set-up going on: what it waits for and what can be done about it. */
export function LinkPane({ flow, onNext, onRun, onCancel }: { flow: LinkFlow } & LinkActions) {
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const busy = LINK_BUSY.includes(flow.step)
  const seconds = Math.max(0, Math.round((Date.now() - flow.since) / 1000))
  const plan = flow.plan
  const missing = plan?.needs.some((n) => !n.found)
  const unfilled = plan?.secrets.find((s) => !s.optional && !secrets[`${s.where}.${s.name}`]?.trim())
  const blocked = flow.step !== 'review' ? '' : missing ? 'Install the missing programs first.' : unfilled ? `Fill in ${unfilled.label || unfilled.name} first.` : ''
  const next = flow.step === 'review' ? 'Install and connect' : flow.step === 'manual' ? 'Continue' : flow.step === 'confirm' ? 'Turn on' : flow.step === 'failed' ? 'Try again' : ''
  return (
    <div className="flex flex-col gap-3 rounded-pop border border-line p-3" aria-live="polite">
      <div>
        <div className="text-body text-fg-2">
          {flow.name || 'New server'}: <span className={flow.step === 'done' ? 'text-success' : flow.step === 'failed' ? 'text-danger' : ''}>{TITLE[flow.step]}</span>
          {busy && <span className="tabular-nums text-fg-faint"> {seconds} s</span>}
        </div>
        {flow.detail && <div className="break-words text-caption text-fg-muted">{flow.detail}</div>}
        {flow.log && <div className="truncate text-caption text-fg-faint">{flow.log.split('\n').at(-1)}</div>}
        {flow.step === 'done' && (
          <div className="text-caption text-fg-muted">
            {flow.assigned?.length ? `Now does: ${flow.assigned.map((r) => (r === 'image' || r === 'imageEdit' ? 'pictures' : r === 'model3d' ? '3D models' : 'text')).join(', ')}. ` : ''}
            Nothing was generated yet: Edit › Test responses tries it.
          </div>
        )}
      </div>
      {flow.step === 'review' && plan && <Review plan={plan} secrets={secrets} onSecret={(k, v) => setSecrets({ ...secrets, [k]: v })} />}
      {flow.step === 'manual' &&
        (flow.url ? (
          <a className="text-caption text-sel-fg underline" href={flow.url} target="_blank" rel="noreferrer">
            Open the sign-in page
          </a>
        ) : (
          <>
            <ByHand flow={flow} onRun={onRun} />
            <div className="t-hint">Press Continue once you are done. A window you sign in to stays open.</div>
          </>
        ))}
      {flow.step === 'confirm' && flow.config && <Jobs config={flow.config} />}
      {blocked && <div className="text-caption text-warn">{blocked}</div>}
      <div className="flex items-center gap-2">
        <button className="btn ml-auto" onClick={onCancel}>
          {flow.step === 'done' || flow.step === 'failed' || flow.step === 'cancelled' ? 'Close' : 'Cancel'}
        </button>
        {next && (
          <button className="btn-primary" disabled={!!blocked} onClick={() => onNext(flow.step === 'review' ? secrets : undefined)}>
            {next}
          </button>
        )}
      </div>
    </div>
  )
}

/** One-click set-up of a connection (server ai/signin.ts): a CLI's own sign-in from a button, or an API by pasting its
 *  key. Presentational; the AI providers dialog and the design catalogue give it its state. */
import { useState } from 'react'
import { SIGN_IN_BUSY, type AiState, type Role, type SignInFlow } from '../lib/types'

type Preset = AiState['presets'][number]

/** Which jobs a finished set-up was given. */
const JOB_NAMES: Record<Role, string> = { text: 'Text', vision: 'Vision', image: 'Image', imageEdit: 'Image editing', model3d: '3D models' }

export function SignInButtons({ presets, onSignIn, onKey }: { presets: Preset[]; onSignIn: (p: Preset) => void; onKey: (p: Preset) => void }) {
  const buttons = presets.filter((p) => p.button)
  const keys = presets.filter((p) => p.keyPage)
  if (!buttons.length && !keys.length) return null
  return (
    <div className="flex flex-col gap-2">
      {buttons.length > 0 && (
        <>
          <div className="flex flex-wrap gap-2">
            {buttons.map((p) => (
              <button key={p.id} className="btn" title={p.note} onClick={() => onSignIn(p)}>
                {p.button}
              </button>
            ))}
          </div>
          <div className="t-hint">
            Uses the provider’s own sign-in and terms. Artex then checks the connection; no model is called.
          </div>
        </>
      )}
      {keys.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-fg-faint">Or paste an API key:</span>
          {keys.map((p) => (
            <button key={p.id} className="btn-ghost btn-sm" title={p.note} onClick={() => onKey(p)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function KeyForm({ preset, keychain, onConnect, onByHand, onCancel }: { preset: Preset; keychain: boolean; onConnect: (key: string) => void; onByHand: () => void; onCancel: () => void }) {
  const [key, setKey] = useState('')
  return (
    <form
      className="flex flex-col gap-3 rounded-pop border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (key.trim()) onConnect(key)
      }}
    >
      <label className="lbl">
        {preset.name} API key
        <input type="password" className="field" value={key} autoFocus autoComplete="off" disabled={!keychain} placeholder={keychain ? 'Paste the key' : 'No keychain here: set it up by hand'} onChange={(e) => setKey(e.target.value)} />
      </label>
      <div className="t-hint">
        <a className="text-sel-fg underline" href={preset.keyPage} target="_blank" rel="noreferrer">
          Get a key
        </a>
        . {preset.note}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-ghost" onClick={onByHand}>
          Set up by hand
        </button>
        <button type="button" className="btn ml-auto" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={!keychain || !key.trim()}>
          Connect
        </button>
      </div>
    </form>
  )
}

export interface SignInActions {
  /** Start again (also after installing or signing in by hand). */
  onRetry: () => void
  onInstall: () => void
  onWay: (way: number) => void
  onCode: (code: string) => void
  /** Cancel, or close a finished one. */
  onCancel: () => void
}

const TITLE: Record<SignInFlow['step'], string> = {
  checking: 'Checking…',
  missing: 'Not installed yet',
  installing: 'Installing…',
  manual: 'One step in a terminal',
  waiting: 'Finish signing in in your browser',
  verifying: 'Checking the sign-in…',
  testing: 'Testing the connection…',
  done: 'Connected',
  failed: 'That did not work',
  cancelled: 'Cancelled',
}

/** The one set-up going on: what it waits for and what can be done about it. */
export function SignInPane({ flow, onRetry, onInstall, onWay, onCode, onCancel }: { flow: SignInFlow } & SignInActions) {
  const [code, setCode] = useState('')
  const busy = SIGN_IN_BUSY.includes(flow.step)
  const seconds = Math.max(0, Math.round((Date.now() - flow.since) / 1000))
  return (
    <div className="flex flex-col gap-3 rounded-pop border border-line p-3" aria-live="polite">
      <div>
        <div className="text-body text-fg-2">
          {flow.name}: <span className={flow.step === 'done' ? 'text-success' : flow.step === 'failed' ? 'text-danger' : ''}>{TITLE[flow.step]}</span>
          {flow.step === 'installing' && <span className="tabular-nums text-fg-faint"> {seconds} s</span>}
        </div>
        {flow.account && <div className="text-caption text-fg-muted">Signed in: {flow.account}</div>}
        {flow.detail && <div className="break-words text-caption text-fg-muted">{flow.detail}</div>}
        {flow.step === 'done' && (
          <div className="text-caption text-fg-muted">
            {flow.assigned?.length ? `Now does: ${flow.assigned.map((r) => JOB_NAMES[r]).join(', ')}.` : 'Your jobs already had a model; pick this one above if you want it.'}
          </div>
        )}
      </div>
      {flow.install && (
        <div className="t-hint">
          {flow.install.run ? 'Install downloads and runs the provider’s own installer:' : 'Install it, then press Check again.'}
          {flow.install.run && (
            <code className="mt-1 block break-all">
              {flow.install.script}
              <br />
              {flow.install.run}
            </code>
          )}
          <a className="text-sel-fg underline" href={flow.install.page} target="_blank" rel="noreferrer">
            Install instructions
          </a>
        </div>
      )}
      {flow.step === 'waiting' && (
        <>
          <div className="t-hint">
            {flow.url ? (
              <>
                {flow.opens ? 'No browser? ' : ''}
                <a className="text-sel-fg underline" href={flow.url} target="_blank" rel="noreferrer">
                  Open the sign-in page
                </a>
              </>
            ) : (
              'Waiting for the sign-in address…'
            )}
          </div>
          {flow.code && (
            <div className="flex items-center gap-2">
              <code className="text-title3 font-semibold text-fg">{flow.code}</code>
              <button className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(flow.code!)}>
                Copy
              </button>
              <span className="text-caption text-fg-faint">Type this code on the page.</span>
            </div>
          )}
          {flow.paste && (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (code.trim()) onCode(code)
                setCode('')
              }}
            >
              <label className="lbl min-w-0 flex-1">
                If the page shows a code, paste it here
                <input className="field" value={code} spellCheck={false} autoComplete="off" onChange={(e) => setCode(e.target.value)} />
              </label>
              <button type="submit" className="btn" disabled={!code.trim()}>
                Send
              </button>
            </form>
          )}
        </>
      )}
      {flow.manual && (
        <div className="t-hint">
          In a terminal: <code className="break-all">{flow.manual}</code>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {flow.ways.length > 1 &&
          (flow.step === 'waiting' || flow.step === 'failed') &&
          flow.ways.map((name, i) =>
            i === flow.way ? null : (
              <button key={name} className="btn-ghost btn-sm" onClick={() => onWay(i)}>
                {name}
              </button>
            ),
          )}
        <span className="ml-auto" />
        <button className="btn" onClick={onCancel}>
          {busy ? 'Cancel' : 'Close'}
        </button>
        {(flow.step === 'missing' || flow.step === 'manual' || flow.step === 'failed' || flow.step === 'cancelled') && (
          <button className={flow.step === 'missing' && flow.install?.run ? 'btn' : 'btn-primary'} onClick={onRetry}>
            {flow.step === 'missing' || flow.step === 'manual' ? 'Check again' : 'Try again'}
          </button>
        )}
        {flow.step === 'missing' && flow.install?.run && (
          <button className="btn-primary" onClick={onInstall}>
            Install and continue
          </button>
        )}
      </div>
    </div>
  )
}

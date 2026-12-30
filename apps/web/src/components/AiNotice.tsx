import { useEffect, useState } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { loadAi, openAiProviders, useAi } from '../studio/ai'
import { serverEvents } from '../lib/events'
import type { AiState } from '../lib/types'
import { IconButton } from './ui'

function messageOf(s: AiState) {
  const off = (['image', 'text'] as const).filter((r) => !s.status[r].ready)
  if (!off.length) return ''
  const what = off.length === 2 ? "Images and chat can't be made yet" : off[0] === 'image' ? "Images can't be made yet" : "Chat and the agent can't answer yet"
  const why = s.roles[off[0]!] ? s.status[off[0]!].reason : off.length === 2 ? 'no AI connection is set up' : `no ${off[0]} model is assigned`
  return `${what}: ${why}.`
}

/** A job the model can't do itself and the studio approximates (a mask, transparency). */
export function Approximate({ what }: { what: string }) {
  return (
    <span className="shrink-0 rounded-inner bg-warn/10 px-1 text-caption text-warn" title={`The model can't do ${what} itself: the studio does it, less exactly`}>
      Approximate
    </span>
  )
}

/** Next to an action whose job has no working model. */
export function SetUpAi() {
  return (
    <button className="btn-ghost btn-sm shrink-0 whitespace-nowrap text-warn" onClick={openAiProviders} title="No working model is set up for this">
      Set up AI…
    </button>
  )
}

/** The strip itself (the catalogue shows it too). */
export function NoticeStrip({ message, onSetUp, onHide }: { message: string; onSetUp: () => void; onHide: () => void }) {
  return (
    <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-warn/30 bg-warn/10 px-3 py-1 text-body text-fg-2">
      <AlertTriangle size={14} className="shrink-0 text-warn" />
      <span className="min-w-0 flex-1 truncate" title={message}>
        {message}
      </span>
      <button className="btn btn-sm" onClick={onSetUp}>
        Set up AI…
      </button>
      <IconButton size="sm" icon={X} label="Hide" onClick={onHide} />
    </div>
  )
}

/** A strip across the top while the image or the text job has no working model. */
export function AiNotice() {
  const state = useAi((s) => s.state)
  const [hidden, setHidden] = useState(false)
  useEffect(() => void loadAi(), [])
  // Connections added from outside the window (artex mcp add). Mounted for the whole app.
  useEffect(() => serverEvents.on((e) => e.type === 'ai' && void loadAi(false)), [])
  const message = state && messageOf(state)
  if (!message || hidden) return null
  return <NoticeStrip message={message} onSetUp={openAiProviders} onHide={() => setHidden(true)} />
}
